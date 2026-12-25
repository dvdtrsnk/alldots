import type { BoundChange, BoundSpaceOutcome } from "../calendar/sync/boundEventSync.js";

// A run of the calendar sync, a pass or a push, that ends at a border of its transactions. A test file mocks
// `applyBoundChangeInSpace` with `throughStop`, so that the next change of `STOP.kind` ends its run before or after the
// transaction of the space. Nothing here imports the sync at run time.

interface Stop {
  at: "before" | "after" | null;
  kind: BoundChange["kind"];
}
export const STOP: Stop = { at: null, kind: "update" };

export async function throughStop(change: BoundChange, apply: () => Promise<BoundSpaceOutcome>) {
  const { at, kind } = STOP;
  if (at === null || change.kind !== kind) return apply();
  // A transaction that fails, to be tried again with more, has written nothing: the run goes on.
  if (at === "after") await apply();
  STOP.at = null;
  throw new Error("The run stopped");
}
