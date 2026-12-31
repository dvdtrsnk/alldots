import type { Pool, PoolClient } from "pg";
import { listSempTurnEvents } from "../agentRuns/agentRunEventsStore.js";
import { withTransaction } from "../db/pool.js";
import { ForbiddenError, NotFoundError } from "../errors.js";
import { inProjectTenant, listProjectTenants } from "./chatReach.js";
import { findSpaceHandoffCaller } from "./sempSpaceHandoffsStore.js";
import { listDatabaseLabelsByIds } from "../chokePoint/databasesStore.js";
import { getItemsByIdsIncludingDeleted } from "../chokePoint/itemsStore.js";
import { listPropertiesByIds } from "../chokePoint/propertiesStore.js";
import {
  pairSempToolCalls,
  sempToolCallCreatedItemId,
  sempToolCallResultItem,
  sempUuid,
  type SempToolCall,
} from "./sempReplyToolCalls.js";

/**
 * What a turn's tool calls point at, read once when the turn ends. Summaries take names and database facts only
 * from here, never from a call's text.
 */
export interface SempReplyTargets {
  /**
   * The items by id, trashed ones included; `name` is the item's title (else `name`) property, `null` when neither is
   * text. `spaceId` is the shared project that holds the item, absent for one of the person's own tenant.
   */
  items: ReadonlyMap<string, { databaseId: string; name: string | null; spaceId?: string }>;
  /** The databases by id: the module that owns it (`null` for none) and whether its content is marked sensitive. */
  databases: ReadonlyMap<string, { moduleId: string | null; sensitive: boolean }>;
  properties: ReadonlyMap<string, { key: string }>;
}

/**
 * The model wrote the arguments, so only uuids are kept and the tenant-scoped lookup decides whether they name
 * anything. MCP tools and tools without identity name nothing.
 */
export function sempToolCallTargetIds(call: SempToolCall): {
  itemIds: string[];
  databaseIds: string[];
  propertyIds: string[];
} {
  if (call.operation === undefined) return { itemIds: [], databaseIds: [], propertyIds: [] };
  const answered = sempToolCallResultItem(call);
  const pick = (values: unknown[]): string[] => values.flatMap((value) => sempUuid(value) ?? []);
  return {
    itemIds: pick([
      call.targetItemId,
      call.args.itemId,
      call.args.callerItemId,
      answered?.id,
      sempToolCallCreatedItemId(call),
      ...(call.result?.details?.edits ?? []).map((edit) => edit.itemId),
    ]),
    databaseIds: pick([call.targetDatabaseId, call.args.databaseId, answered?.databaseId]),
    propertyIds: pick([call.args.relationPropertyId]),
  };
}

/** Three queries however many calls, all under the caller's tenant scope, so foreign ids are simply not found. */
export async function loadSempReplyTargets(
  client: PoolClient,
  calls: readonly SempToolCall[],
): Promise<SempReplyTargets> {
  const ids = calls.map(sempToolCallTargetIds);
  const itemRows = await getItemsByIdsIncludingDeleted(client, [...new Set(ids.flatMap((id) => id.itemIds))]);
  const labels = await listDatabaseLabelsByIds(client, [
    ...new Set([...ids.flatMap((id) => id.databaseIds), ...itemRows.map((item) => item.databaseId)]),
  ]);
  const properties = await listPropertiesByIds(client, [...new Set(ids.flatMap((id) => id.propertyIds))]);
  const labelOf = new Map(labels.map((label) => [label.id, label]));
  return {
    items: new Map(
      itemRows.map((item) => {
        const titleKey = labelOf.get(item.databaseId)?.titlePropertyKey;
        const title = titleKey ? item.properties[titleKey] : undefined;
        const fallback = item.properties.name;
        const name = typeof title === "string" ? title : typeof fallback === "string" ? fallback : null;
        return [item.id, { databaseId: item.databaseId, name }] as const;
      }),
    ),
    databases: new Map(
      labels.map((label) => [label.id, { moduleId: label.ownerModuleId, sensitive: label.sensitive }] as const),
    ),
    properties: new Map(properties.map((property) => [property.id, { key: property.key }] as const)),
  };
}

/**
 * What a chat's turn points at in the person's shared projects: each read in its own tenant, for the ids the person's
 * own does not hold. Empty for a run that is on no chat.
 */
export async function loadSharedSempReplyTargets(
  pool: Pool,
  turn: { agentRunId: string; firstEventId: string; lastEventId: string | null },
): Promise<SempReplyTargets> {
  const items = new Map<string, { databaseId: string; name: string | null; spaceId: string }>();
  const databases = new Map<string, { moduleId: string | null; sensitive: boolean }>();
  const properties = new Map<string, { key: string }>();
  const { caller, calls, missing } = await withTransaction(pool, async (client) => {
    const events = await listSempTurnEvents(client, turn.agentRunId, turn.firstEventId, turn.lastEventId);
    const calls = pairSempToolCalls(events);
    const own = await loadSempReplyTargets(client, calls);
    return {
      caller: await findSpaceHandoffCaller(client, turn.agentRunId),
      calls,
      missing: new Set(calls.flatMap((call) => sempToolCallTargetIds(call).itemIds).filter((id) => !own.items.has(id))),
    };
  });
  if (caller === null) return { items, databases, properties };
  for (const project of missing.size === 0 ? [] : await listProjectTenants(pool, caller.userId)) {
    try {
      const found = await inProjectTenant(caller.userId, project, () =>
        withTransaction(pool, (client) => loadSempReplyTargets(client, calls)),
      );
      for (const [id, item] of found.items) items.set(id, { ...item, spaceId: project.spaceId });
      for (const [id, database] of found.databases) databases.set(id, database);
      for (const [id, property] of found.properties) properties.set(id, property);
    } catch (error) {
      // The membership ended after the list was read: the project answers nothing.
      if (!(error instanceof NotFoundError) && !(error instanceof ForbiddenError)) throw error;
    }
  }
  return { items, databases, properties };
}
