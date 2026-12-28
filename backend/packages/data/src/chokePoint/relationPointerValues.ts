// The rules of a relation over the values a person keeps as pointers into shared projects, beside its edges.
import { AsyncLocalStorage } from "node:async_hooks";
import type { PoolClient } from "pg";
import { PERSON_READER } from "../agentGrants/agentDatabaseAccess.js";
import { CardinalityViolationError } from "../errors.js";
import { deletePointersOfEnd, listPointerTargets } from "../projectTransfer/personalSpaceLinksStore.js";
import type { ItemRow } from "../types.js";
import type { RelationEdgeContext, SetRelationInput } from "./relationEdgeContext.js";
import { assertExpectedRelationTarget } from "./expectedRelationTarget.js";
import { versionConflictOf } from "./writeAnswer.js";
import type { WriterIdentity } from "./writerKind.js";

/** The edge a request adds, and the items whose pointers were found to be gone before it. */
export interface AddedEdge {
  subjectId: string;
  targetId: string;
  gone: ReadonlySet<string>;
}

export const addedEdge = new AsyncLocalStorage<AddedEdge>();

/** Whether an item on that side of a relation of the cardinality has one other end at most. */
export function isSingleValuedSide(cardinality: string, sideA: boolean): boolean {
  return cardinality === "one_to_one" || (cardinality === "one_to_many" && !sideA);
}

/**
 * Holds the relation's values still until the transaction ends. It is the lock the cardinality trigger takes for an
 * edge, so a pointer and an edge of one relation cannot both pass the check of a side with one value.
 */
export async function lockRelationCardinality(client: PoolClient, definitionId: string): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [definitionId]);
}

/** A side with one value may have it in a shared project, as a pointer; a second value is refused like a second edge. */
export async function assertNoPointerHoldsValue(
  client: PoolClient,
  context: RelationEdgeContext,
  itemA: string,
  itemB: string,
): Promise<void> {
  const { reldef } = context;
  if (!isSingleValuedSide(reldef.cardinality, true) && !isSingleValuedSide(reldef.cardinality, false)) return;
  await lockRelationCardinality(client, reldef.id);
  for (const [sideA, itemId, other] of [
    [true, itemA, itemB],
    [false, itemB, itemA],
  ] as const) {
    if (!isSingleValuedSide(reldef.cardinality, sideA)) continue;
    const end = { definitionId: reldef.id, sideA, itemId };
    const targets = await listPointerTargets(client, end);
    const gone = addedEdge.getStore()?.gone;
    if (targets.some((target) => target !== other && !gone?.has(target))) {
      throw new CardinalityViolationError("The relation already has a value in a shared project", {
        field: context.property.key,
      });
    }
    // What a lost membership hides is replaced, so that it does not come back as a second value.
    await deletePointersOfEnd(client, end, [other]);
  }
}

/**
 * The precondition of a set against the value the caller's item has, in a shared project or as an edge to `oldTarget`.
 */
export async function assertExpectedCurrentValue(
  client: PoolClient,
  context: RelationEdgeContext,
  caller: ItemRow,
  oldTarget: string | null,
  input: SetRelationInput,
  writer: WriterIdentity,
): Promise<void> {
  const sideA = context.reldef.propertyIdA === input.relationPropertyId;
  const end = { definitionId: context.reldef.id, sideA, itemId: input.callerItemId };
  if (await releasePointerValues(client, end, input, caller, writer)) return;
  await assertExpectedRelationTarget(client, context, caller, oldTarget, input, writer);
}

/**
 * Drops the values a single-valued side has in shared projects, which go with the value that replaces or clears them.
 * Answers whether there was one a read shows: it is the current value then, and `expectedTargetItemId` is compared with
 * it. An agent does not read such a value, so it cannot replace one.
 */
async function releasePointerValues(
  client: PoolClient,
  end: { definitionId: string; sideA: boolean; itemId: string },
  input: SetRelationInput,
  caller: ItemRow,
  writer: WriterIdentity,
): Promise<boolean> {
  const pointed = await listPointerTargets(client, end);
  if (pointed.length > 0) {
    if (writer.writerKind === "agent") {
      throw new CardinalityViolationError("The relation already has a value in a shared project");
    }
    const { expectedTargetItemId: expected, targetItemId } = input;
    const stale =
      expected !== undefined &&
      (expected === null || !pointed.includes(expected)) &&
      (targetItemId === null || !pointed.includes(targetItemId));
    if (stale) {
      const reader = writer.writerKind === "user" ? PERSON_READER : undefined;
      throw await versionConflictOf(client, reader, "Relation target is not the expected one", caller);
    }
  }
  await deletePointersOfEnd(client, end);
  return pointed.length > 0;
}
