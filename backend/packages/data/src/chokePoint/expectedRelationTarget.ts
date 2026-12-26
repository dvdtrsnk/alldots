import type { PoolClient } from "pg";
import { PERSON_READER, readerOfWriter } from "../agentGrants/agentDatabaseAccess.js";
import { isAppModuleSatellite } from "../appModules/closedAppModuleDatabases.js";
import type { ItemRow } from "../types.js";
import * as itemsStore from "./itemsStore.js";
import type { RelationEdgeContext, SetRelationInput } from "./relationEdgeContext.js";
import { versionConflictOf } from "./writeAnswer.js";
import type { WriterIdentity } from "./writerKind.js";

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
