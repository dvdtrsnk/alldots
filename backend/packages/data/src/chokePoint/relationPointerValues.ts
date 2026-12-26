// The rules of a relation over the values a person keeps as pointers into shared projects, beside its edges.
import type { PoolClient } from "pg";
import { CardinalityViolationError } from "../errors.js";
import { deletePointersOfEnd, listPointerTargets } from "../projectTransfer/personalSpaceLinksStore.js";
import type { RelationEdgeContext } from "./relationEdgeContext.js";

/** Whether an item on that side of a relation of the cardinality has one other end at most. */
export function isSingleValuedSide(cardinality: string, sideA: boolean): boolean {
  return cardinality === "one_to_one" || (cardinality === "one_to_many" && !sideA);
}

/** A side with one value may have it in a shared project, as a pointer; a second value is refused like a second edge. */
export async function assertNoPointerHoldsValue(
  client: PoolClient,
  context: RelationEdgeContext,
  itemA: string,
  itemB: string,
): Promise<void> {
  const { reldef } = context;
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
 */
export async function releasePointerValues(
  client: PoolClient,
  end: { definitionId: string; sideA: boolean; itemId: string },
  expectedTargetId: unknown,
): Promise<boolean> {
  const pointed = await listPointerTargets(client, end);
  if (pointed.length > 0) await deletePointersOfEnd(client, end);
  return typeof expectedTargetId === "string" && pointed.includes(expectedTargetId);
}
