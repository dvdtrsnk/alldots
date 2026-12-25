// Loads a relation edge's context (caller-side property and its definition) and the guards every
// edge mutation runs against it: side normalization, system-owner writability and the
// archived-database and disabled-app-module checks on both sides; also the expected target of a
// single-valued side. Nothing here writes.
import type { PoolClient } from "pg";
import { ForbiddenError, ValidationError } from "../errors.js";
import type { ItemRow, PropertyRow, RelationDefinitionRow } from "../types.js";
import { isAppModuleSatellite } from "../appModules/closedAppModuleDatabases.js";
import * as itemsStore from "./itemsStore.js";
import * as propertiesStore from "./propertiesStore.js";
import * as relationsStore from "./relationsStore.js";
import { assertDatabaseAppModuleOpen, assertDatabaseNotArchived, assertItemAppModuleOpen } from "./databaseGuards.js";
import { assertValueLinkHandoff, VALUE_LINKS_OWNER_PROCESS } from "./valueLinkWrites.js";
import { assertWriterDatabaseAccess, PERSON_READER, readerOfWriter } from "../agentGrants/agentDatabaseAccess.js";
import { versionConflictOf } from "./writeAnswer.js";
import type { WriterIdentity } from "./writerKind.js";

/** An edge write touches an item on each side, so both databases must be unarchived. */
export async function assertRelationDatabasesNotArchived(
  client: PoolClient,
  context: RelationEdgeContext,
): Promise<void> {
  await assertDatabaseNotArchived(client, context.property.databaseId);
  await assertDatabaseNotArchived(client, context.targetDatabaseId);
}

/**
 * An edge write the actor requested touches an item on each side, so neither database may belong to a disabled app
 * module, and neither named item may be a satellite of one.
 */
export async function assertRelationDatabasesAppModuleOpen(
  client: PoolClient,
  context: RelationEdgeContext,
  endpoints: RelationEndpointItems = {},
): Promise<void> {
  await assertDatabaseAppModuleOpen(client, context.property.databaseId);
  await assertDatabaseAppModuleOpen(client, context.targetDatabaseId);
  if (endpoints.callerItemId !== undefined) await assertItemAppModuleOpen(client, endpoints.callerItemId);
  if (endpoints.targetItemId !== undefined) await assertItemAppModuleOpen(client, endpoints.targetItemId);
}

/** The items an edge write names; an endpoint left out is not item-checked (a cleared single-valued relation has no target). */
export interface RelationEndpointItems {
  callerItemId?: string;
  targetItemId?: string;
}

/**
 * An edge joins two databases, so an agent's project needs `write` on both, and on every sensitive database an
 * endpoint item inherits sensitivity from. Both database checks run first, so an item refusal never precedes a
 * database refusal and does not reveal that the item inherits.
 */
export async function assertWriterRelationAccess(
  client: PoolClient,
  writer: Pick<WriterIdentity, "agentProjectItemId" | "externalClient"> | undefined,
  edgeContext: RelationEdgeContext,
  endpoints: RelationEndpointItems = {},
): Promise<void> {
  await assertWriterDatabaseAccess(client, writer, edgeContext.property.databaseId, "write");
  await assertWriterDatabaseAccess(client, writer, edgeContext.targetDatabaseId, "write");
  if (endpoints.callerItemId !== undefined) {
    await assertWriterDatabaseAccess(client, writer, edgeContext.property.databaseId, "write", endpoints.callerItemId);
  }
  if (endpoints.targetItemId !== undefined) {
    await assertWriterDatabaseAccess(client, writer, edgeContext.targetDatabaseId, "write", endpoints.targetItemId);
  }
}

/** Proves the caller's process identity for a protected system relation write. Never accepted on the public facade. */
export interface SystemRelationWriteContext {
  ownerProcess: string;
}

export interface RelationEdgeContext {
  reldef: RelationDefinitionRow;
  property: PropertyRow;
  targetDatabaseId: string;
}

/**
 * `relationPropertyId` is always the caller's own side; its `config.relationDefinitionId` and
 * `config.targetDatabaseId` are the only source of truth, and a property lacking either is a data
 * inconsistency, not a case to infer around.
 */
export async function loadRelationEdgeContext(
  client: PoolClient,
  relationPropertyId: string,
): Promise<RelationEdgeContext> {
  const property = await propertiesStore.getProperty(client, relationPropertyId);
  if (!property || property.type !== "relation") {
    throw new ValidationError(`${relationPropertyId} is not a relation property`, { field: "relationPropertyId" });
  }
  const config = property.config as { relationDefinitionId?: unknown; targetDatabaseId?: unknown };
  if (typeof config.relationDefinitionId !== "string" || typeof config.targetDatabaseId !== "string") {
    throw new ValidationError(
      `Relation property ${relationPropertyId} is missing a valid relationDefinitionId/targetDatabaseId`,
      {
        field: "relationPropertyId",
      },
    );
  }
  const reldef = await relationsStore.getRelationDefinition(client, config.relationDefinitionId);
  if (!reldef || (reldef.propertyIdA !== relationPropertyId && reldef.propertyIdB !== relationPropertyId)) {
    throw new ValidationError(`Relation property ${relationPropertyId} has no matching relation definition`, {
      field: "relationPropertyId",
    });
  }
  return { reldef, property, targetDatabaseId: config.targetDatabaseId };
}

/** Normalizes a caller/target pair to the stored item A / item B tuple for the definition's own side. */
export function normalizeRelationSides(
  reldef: RelationDefinitionRow,
  relationPropertyId: string,
  callerItemId: string,
  targetItemId: string,
): { itemA: string; itemB: string } {
  const isSideA = reldef.propertyIdA === relationPropertyId;
  return isSideA ? { itemA: callerItemId, itemB: targetItemId } : { itemA: targetItemId, itemB: callerItemId };
}

/**
 * Authorizes against the exact property named, since the two sides may have different owners. A
 * public caller is rejected for an `owner: 'system'` side; a system caller unless
 * `context.ownerProcess` matches the property's `owner_process` exactly.
 */
export function assertRelationPropertyWritable(
  property: PropertyRow,
  context: SystemRelationWriteContext | undefined,
): void {
  if (property.owner !== "system") return;
  if (!context || context.ownerProcess !== property.ownerProcess) {
    throw new ForbiddenError(
      `Relation property ${property.id} is owned by 'system' and cannot be written by this caller`,
      { field: "relationPropertyId" },
      "owner_violation",
    );
  }
}

/**
 * The `valueLinks` process may write a user-owned relation property only while an `on` link exists
 * for the caller item and that key. Other properties and callers are unaffected.
 */
export async function assertRelationValueLinkHandoff(
  client: PoolClient,
  property: PropertyRow,
  context: SystemRelationWriteContext | undefined,
  callerItemId: string,
): Promise<void> {
  if (property.owner !== "user" || context?.ownerProcess !== VALUE_LINKS_OWNER_PROCESS) return;
  await assertValueLinkHandoff(client, { itemId: callerItemId, propertyKey: property.key, lockMode: "none" });
}

export interface SetRelationInput {
  relationPropertyId: string;
  callerItemId: string;
  targetItemId: string | null;
  /** The target the caller last saw, `null` for none; another one is a conflict, unless it is `targetItemId` already. */
  expectedTargetItemId?: string | null;
}

/**
 * The target of a stored edge as a read shows it: `null` for one in the trash and for a satellite of a disabled app
 * module, which `expandItemRelations` leaves out.
 */
async function visibleTargetId(
  client: PoolClient,
  targetDatabaseId: string,
  targetItemId: string | null,
): Promise<string | null> {
  if (targetItemId === null) return null;
  const target = await itemsStore.getItemById(client, targetDatabaseId, targetItemId);
  if (target?.deletedAt !== null || (await isAppModuleSatellite(client, targetItemId))) return null;
  return targetItemId;
}

/**
 * Refuses to replace the target of a single-valued side when a read shows another one than `expectedTargetItemId`
 * (`null` for none; absent asks nothing), unless that one is already what the write sets. An archived or closed target
 * database, where a read shows no target either, has refused the write before. The caller holds the lock of the
 * `caller` row and read `storedTargetId` behind it.
 */
export async function assertExpectedRelationTarget(
  client: PoolClient,
  context: RelationEdgeContext,
  caller: ItemRow,
  storedTargetId: string | null,
  input: SetRelationInput,
  writer: WriterIdentity,
): Promise<void> {
  if (input.expectedTargetItemId === undefined) return;
  const current = await visibleTargetId(client, context.targetDatabaseId, storedTargetId);
  if (current === input.expectedTargetItemId || current === input.targetItemId) return;
  const reader = readerOfWriter(writer) ?? (writer.writerKind === "user" ? PERSON_READER : undefined);
  throw await versionConflictOf(client, reader, "Relation target is not the expected one", caller);
}
