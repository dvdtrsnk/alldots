// What a space refuses while its project is on the way back or has a transfer under way. The caller holds the space's
// tenant row, which the start of a return locks too.
import type { PoolClient } from "pg";
import { ConflictError } from "../errors.js";
import { hasUnfinishedTransfer } from "./transferStore.js";

async function refuseIfUnfinished(
  client: PoolClient,
  spaceId: string,
  returnInPreparationOnly: boolean,
): Promise<void> {
  if (await hasUnfinishedTransfer(client, spaceId, { returnInPreparationOnly })) {
    throw new ConflictError("The shared project is moving right now", undefined, "project_transfer_running");
  }
}

/** For what changes who is in the space: refused from the start of a return to its end. */
export function assertNoReturnRunning(client: PoolClient, spaceId: string): Promise<void> {
  return refuseIfUnfinished(client, spaceId, true);
}

/** For a handover, which a share that has not finished refuses too. */
export function assertNoTransferRunning(client: PoolClient, spaceId: string): Promise<void> {
  return refuseIfUnfinished(client, spaceId, false);
}
