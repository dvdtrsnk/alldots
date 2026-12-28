// A member's write of personal values: `PUT /api/items/:id/personal`. Unlike every other item write it changes no
// shared content, so a viewer may make it; in a space it writes the member's own `member_property_values` rows and in a
// personal tenant, where a personal property is an ordinary value, it updates the item.
import { createActionQueueAffinity } from "../scheduler/actions.js";
import type { PoolClient } from "pg";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { runAfterCommit, withTransaction } from "../db/pool.js";
import { notifyInvalidation } from "../realtimeHook.js";
import type { ItemRow, PropertyRow } from "../types.js";
import { personalDefault, scopeMemberUserId } from "../personalValues/personalContext.js";
import { deleteMemberValue, listMemberValues, upsertMemberValue } from "../personalValues/memberPropertyValuesStore.js";
import { assertPersonalValueType } from "./personalValueChecks.js";
import type { ChokePointDeps } from "./chokePointDeps.js";
import { assertDatabaseAppModuleOpen, assertDatabaseNotArchived, assertItemAppModuleOpen } from "./databaseGuards.js";
import * as itemsStore from "./itemsStore.js";
import * as propertiesStore from "./propertiesStore.js";
import { projectItemsForRead } from "./itemReadProjection.js";
import { hideClosedRollupValuesForWriter } from "../agentGrants/closedSensitiveAggregationAccess.js";
import { runPersonalValueWriteHooks } from "./hooks.js";
import { updateItemWithClient } from "./itemWrites.js";
import { SYSTEM_WRITER, type WriterIdentity } from "./writerKind.js";
import { assertWriterDatabaseAccess } from "../agentGrants/agentDatabaseAccess.js";
import type { ActionQueueAffinity } from "../scheduler/actions.js";

export interface SetPersonalValuesInput {
  itemId: string;
  /** Keys of personal properties of the item's database; `null` clears the member's own value. */
  values: Record<string, unknown>;
  /** A member's write is refused when the item is at another version, as a shared write with it is. */
  ifVersion?: string;
}

export interface SetPersonalValuesOptions {
  queueAffinity?: ActionQueueAffinity;
  actingUserId?: string;
  humanWriterUserId?: string;
  writer?: WriterIdentity;
  /** By key, the personal Event a pairing took the member's value from. */
  copiedFrom?: Readonly<Record<string, string>>;
}

function personalPropertiesNamed(properties: PropertyRow[], keys: readonly string[]): Map<string, PropertyRow> {
  const byKey = new Map(properties.map((property) => [property.key, property]));
  const named = new Map<string, PropertyRow>();
  for (const key of keys) {
    const property = byKey.get(key);
    if (!property?.personal) {
      throw new ValidationError(`Property '${key}' is not a personal property of the item's database`, {
        field: key,
      });
    }
    named.set(key, property);
  }
  return named;
}

async function readLiveItem(client: PoolClient, itemId: string): Promise<ItemRow> {
  const [found] = await itemsStore.getItemsByIds(client, [itemId]);
  if (!found || !(await itemsStore.lockItemForShare(client, found.databaseId, found.id))) {
    throw new NotFoundError(`Item ${itemId} not found`, { resource: "item", itemId });
  }
  // The share lock holds a trash or restore off, so this reads the state the write goes on with.
  const item = await itemsStore.getItemById(client, found.databaseId, found.id);
  if (!item || item.deletedAt !== null) {
    throw new NotFoundError(`Item ${itemId} not found`, { resource: "item", itemId });
  }
  return item;
}

/**
 * Sets the writer's own values of personal properties of one item. Every key must name a personal property of the
 * item's database and every value must pass its property's type check. The caller runs it in a transaction.
 */
export async function setPersonalValuesWithClient(
  client: PoolClient,
  input: SetPersonalValuesInput,
  options: SetPersonalValuesOptions = {},
): Promise<ItemRow> {
  const writer = options.writer ?? SYSTEM_WRITER;
  const keys = Object.keys(input.values);
  if (keys.length === 0) {
    throw new ValidationError("A personal write names at least one property", { field: "values" });
  }
  const [located] = await itemsStore.getItemsByIds(client, [input.itemId]);
  if (!located) throw new NotFoundError(`Item ${input.itemId} not found`, { resource: "item", itemId: input.itemId });
  const { databaseId } = located;
  if (writer.writerKind !== "system") {
    await assertDatabaseAppModuleOpen(client, databaseId);
    await assertItemAppModuleOpen(client, input.itemId);
  }
  await assertWriterDatabaseAccess(client, writer, databaseId, "write", input.itemId);
  const database = await assertDatabaseNotArchived(client, databaseId);
  if (writer.writerKind !== "system") await propertiesStore.lockChoicePropertiesForShare(client, databaseId, keys);
  const properties = await propertiesStore.listPropertiesByDatabase(client, databaseId);
  const named = personalPropertiesNamed(properties, keys);
  for (const [key, property] of named) assertPersonalValueType(property, input.values[key], writer, properties);

  const userId = scopeMemberUserId();
  if (userId === null) {
    const updated = await updateItemWithClient(
      client,
      { databaseId, itemId: input.itemId, propertiesPatch: input.values },
      {
        queueAffinity: options.queueAffinity,
        actingUserId: options.actingUserId,
        humanWriterUserId: options.humanWriterUserId,
        writer,
      },
    );
    return (await hideClosedRollupValuesForWriter(client, writer, await projectItemsForRead(client, [updated])))[0]!;
  }

  const item = await readLiveItem(client, input.itemId);
  if (input.ifVersion !== undefined && input.ifVersion !== item.version) {
    const [current] = await hideClosedRollupValuesForWriter(client, writer, await projectItemsForRead(client, [item]));
    throw new ConflictError("Item was modified since ifVersion was read", { current });
  }
  const propertyIds = [...named.values()].map((property) => property.id);
  const stored = new Map(
    (await listMemberValues(client, userId, [item.id], propertyIds)).map((row) => [row.propertyId, row.value]),
  );
  const previous: Record<string, unknown> = {};
  for (const [key, property] of named) {
    previous[key] = stored.has(property.id) ? stored.get(property.id) : (personalDefault(property)?.value ?? null);
  }
  for (const [key, property] of named) {
    const value = input.values[key];
    if (value === null) await deleteMemberValue(client, { userId, itemId: item.id, propertyId: property.id });
    else {
      const copiedFrom = options.copiedFrom?.[key];
      await upsertMemberValue(client, { userId, itemId: item.id, propertyId: property.id, value, copiedFrom });
    }
  }
  await runPersonalValueWriteHooks({ client, database, item, userId, writer, values: input.values, previous });
  runAfterCommit(client, () =>
    notifyInvalidation({
      scope: "item",
      databaseId: item.databaseId,
      itemId: item.id,
      op: "update",
      updatedAt: new Date().toISOString(),
      userId,
      memberOnly: true,
    }),
  );
  return (await hideClosedRollupValuesForWriter(client, writer, await projectItemsForRead(client, [item])))[0]!;
}

/** A person's own values of an item of the tenant in scope, for a late request that names them beside shared ones. */
export function writeOwnPersonalValues(
  pool: ChokePointDeps["pool"],
  itemId: string,
  values: Record<string, unknown>,
  userId: string,
  ifVersion?: string,
): Promise<ItemRow> {
  const ops = createPersonalValueOps({ pool, queueAffinity: createActionQueueAffinity() });
  return ops.setPersonalValues({ itemId, values, ifVersion }, userId, userId, { writerKind: "user" });
}

export function createPersonalValueOps(deps: Pick<ChokePointDeps, "pool" | "queueAffinity">) {
  const { pool, queueAffinity } = deps;
  return {
    /**
     * A member's own values of personal properties. Refused for no role: a viewer changes no shared content with it.
     * Without a member in scope it writes the item itself, which only a personal tenant allows.
     */
    async setPersonalValues(
      input: SetPersonalValuesInput,
      actingUserId?: string,
      humanWriterUserId?: string,
      writer?: WriterIdentity,
    ): Promise<ItemRow> {
      return withTransaction(pool, (client) =>
        setPersonalValuesWithClient(client, input, { queueAffinity, actingUserId, humanWriterUserId, writer }),
      );
    },
  };
}
