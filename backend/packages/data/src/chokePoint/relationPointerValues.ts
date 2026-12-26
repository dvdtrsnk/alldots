// The rules of a relation over the values a person keeps as pointers into shared projects, beside its edges.
import type { PoolClient } from "pg";
import { CardinalityViolationError } from "../errors.js";
import { deletePointersOfEnd, listPointerTargets } from "../projectTransfer/personalSpaceLinksStore.js";
import type { RelationEdgeContext } from "./relationEdgeContext.js";
import type { WriterIdentity } from "./writerKind.js";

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
    const targets = await listPointerTargets(client, { definitionId: reldef.id, sideA, itemId });
    if (targets.some((target) => target !== other)) {
      throw new CardinalityViolationError("The relation already has a value in a shared project", {
        field: context.property.key,
      });
    }
  }
}

/**
 * Drops the values a single-valued side has in shared projects, which go with the value that replaces or clears them.
 * Answers whether `expectedTargetId` was one of them: a read shows it as the current one, so a writer may expect it.
 * An agent does not read such a value, so it cannot replace one.
 */
export async function releasePointerValues(
  client: PoolClient,
  end: { definitionId: string; sideA: boolean; itemId: string },
  expectedTargetId: unknown,
  writer: WriterIdentity,
): Promise<boolean> {
  const pointed = await listPointerTargets(client, end);
  if (pointed.length > 0 && writer.writerKind === "agent") {
    throw new CardinalityViolationError("The relation already has a value in a shared project");
  }
  if (pointed.length > 0) await deletePointersOfEnd(client, end);
  return typeof expectedTargetId === "string" && pointed.includes(expectedTargetId);
}
