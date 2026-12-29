import { z } from "zod";
import { ConflictError } from "../errors.js";
import type { ItemRow } from "../types.js";

// What a card holds of its confirmation into a space.

export const SPACE_CONFIRM_PROPERTY_KEY = "spaceConfirm";

const spaceConfirmMarkSchema = z.strictObject({
  attemptId: z.uuid(),
  spaceId: z.uuid(),
  projectId: z.uuid(),
  /** `writing` until the card holds the results of what the attempt created in the space. */
  state: z.enum(["writing", "done"]),
});

export type SpaceConfirmMark = z.infer<typeof spaceConfirmMarkSchema>;

/** `null` for a card that is not confirmed into a space. */
export function readSpaceConfirmMark(card: ItemRow): SpaceConfirmMark | null {
  const stored = card.properties[SPACE_CONFIRM_PROPERTY_KEY];
  return stored === undefined || stored === null ? null : spaceConfirmMarkSchema.parse(stored);
}

/**
 * Raised under the lock of a card whose confirmation into a space has to be finished or undone: that enters the space,
 * so the caller does it after its own transaction, which this rolls back.
 */
export class CardInSpaceSignal extends Error {
  constructor(cardId: string) {
    super(`Proposal ${cardId} is confirmed into a space`);
    this.name = "CardInSpaceSignal";
  }
}

export function inboxCardInSpaceError(): ConflictError {
  return new ConflictError(
    "The card of this Inbox item is confirmed into a shared project, so it has to be reopened first",
    { field: "status" },
    "inbox_card_in_space",
  );
}
