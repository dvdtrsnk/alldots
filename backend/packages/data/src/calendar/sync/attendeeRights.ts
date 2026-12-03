// Who may change the attendees of a synced Event. The account organizes an Event whose organizer is one of its
// addresses, or that has no organizer yet (the account's own Event, which its first attendee makes a meeting). An
// organizer adds and removes; a guest only adds, where the provider lets one: Google unless the organizer turned
// `guestsCanInviteOthers` off, Microsoft through `forward`, CalDAV never.
import type { SyncMode } from "../../mail/mailAccountSyncStateStore.js";
import { normalizeEmailAddress } from "../../mail/personEmailIndexStore.js";
import type { RemoteParticipant } from "./adapter.js";

export interface AttendeeRights {
  asGuest: boolean;
  canInvite: boolean;
  canRemove: boolean;
}

export function attendeeRights(input: {
  organizer: RemoteParticipant | null;
  attendees: readonly RemoteParticipant[];
  guestsCanInviteOthers?: boolean | null | undefined;
  ownAddresses: readonly string[];
  syncMode: SyncMode;
  readOnly: boolean;
}): AttendeeRights {
  const own = new Set(input.ownAddresses);
  const isOwn = (participant: RemoteParticipant) =>
    participant.email !== null && own.has(normalizeEmailAddress(participant.email));
  const organizes = input.organizer === null || isOwn(input.organizer);
  if (input.readOnly) return { asGuest: !organizes, canInvite: false, canRemove: false };
  if (organizes) return { asGuest: false, canInvite: input.ownAddresses.length > 0, canRemove: true };
  const attends = input.attendees.some(isOwn);
  const guestMayInvite =
    input.syncMode === "gmail_api"
      ? input.guestsCanInviteOthers !== false
      : input.syncMode === "graph_api";
  return { asGuest: true, canInvite: attends && guestMayInvite, canRemove: false };
}
