// The deletion of a member's copy that is a space Event's source of truth, which is held until it is known that the
// member cancelled the event: they may have moved it to a calendar that no pass has read yet, or the provider may have
// answered wrongly once. The state of the copy is marked (`markBoundEventGone`) and every account of the member is read
// again. A pass that finds the event still gone decides (`decideDeletion`). Everything here runs in the member's tenant.
import type { PoolClient } from "pg";
import { getItemById } from "../../chokePoint/itemsStore.js";
import {
  defaultSyncModeForProvider,
  getMailAccountGrant,
  type SyncMode,
} from "../../mail/mailAccountSyncStateStore.js";
import { hasCalendarConsent } from "../../mail/oauthServiceScopes.js";
import type { RemoteEvent } from "./adapter.js";
import { restoredEvent } from "./boundEventCopy.js";
import { seriesRemoteIdOf } from "./boundEventSync.js";
import { enqueueCalendarAccountSync } from "./calendarAccountSyncEnqueue.js";
import type { PreparedPass } from "./calendarSyncPass.js";
import { baseSnapshotSchema } from "./calendarSyncSchemas.js";
import {
  getAccountOfCalendar,
  getCalendarRemoteState,
  listBoundEventRemoteStates,
  listBoundEventRemoteStatesByIcalUids,
  listEventRemoteStatesByIcalUid,
  type BoundRemoteEvent,
  type CalendarSyncIds,
} from "./calendarSyncStore.js";
import {
  listCalendarsWithDeletionHeldBetween,
  listReadableCalendarAccounts,
  markBoundEventGone,
  recordCalendarPassRead,
  type ReadableCalendarAccount,
} from "./heldDeletionStore.js";
import { copyRoleOf } from "./syncedInvitations.js";

/** How the account's calendars are read; `null` when its OAuth grant lacks the calendar scope. */
export async function readCalendarSyncMode(
  client: PoolClient,
  accountItemId: string,
  provider: string | null,
): Promise<SyncMode | null> {
  const grant = await getMailAccountGrant(client, accountItemId);
  const syncMode = grant?.syncMode ?? defaultSyncModeForProvider(provider ?? "");
  return hasCalendarConsent({ syncMode, grantedScopes: grant?.grantedScopes ?? null }) ? syncMode : null;
}

/** The accounts a held deletion waits for: Calendars are on, with the consent, and no sign-in is asked for. */
async function listAwaitedAccounts(client: PoolClient, since: string | null): Promise<ReadableCalendarAccount[]> {
  const awaited: ReadableCalendarAccount[] = [];
  for (const account of await listReadableCalendarAccounts(client, since)) {
    if ((await readCalendarSyncMode(client, account.accountItemId, account.provider)) !== null) awaited.push(account);
  }
  return awaited;
}

/**
 * Holds the deletion of the remote event: marks its state and, for a new mark, queues a pass of every account of the
 * member. One that is marked already stays as it is. `false` when there is no such state any more.
 */
export async function holdDeletion(
  client: PoolClient,
  { calendarItemId, remoteId }: Pick<BoundRemoteEvent, "calendarItemId" | "remoteId">,
): Promise<boolean> {
  if ((await markBoundEventGone(client, calendarItemId, remoteId)) === 0) {
    return (await listBoundEventRemoteStates(client, [calendarItemId], [remoteId])).length > 0;
  }
  for (const { accountItemId } of await listAwaitedAccounts(client, null)) {
    await enqueueCalendarAccountSync(client, accountItemId);
  }
  return true;
}

/**
 * Stores from when on the pass of the account that ends or fails here read its calendars. Each account with a deletion
 * that is held since before that, and that no earlier pass of this account was made after, is queued: its next pass may
 * decide the deletion.
 */
export async function recordPassRead(
  client: PoolClient,
  ids: CalendarSyncIds,
  accountItemId: string,
  readSince: string,
): Promise<void> {
  const former = await recordCalendarPassRead(client, accountItemId, readSince);
  const accounts = new Set<string>();
  for (const calendarItemId of await listCalendarsWithDeletionHeldBetween(client, former, readSince)) {
    const holding = await getAccountOfCalendar(client, ids, calendarItemId);
    if (holding !== null) accounts.add(holding);
  }
  // In the order in which `holdDeletion` takes the accounts' jobs.
  for (const holding of [...accounts].sort()) await enqueueCalendarAccountSync(client, holding);
}

/**
 * What becomes of the Event whose source's copy the provider has no more, when no copy of the member's is bound to it to
 * take over. `hold`: the deletion is not marked yet, or an account was not read since. `endSource`: the member has the
 * event in another calendar they can write to, so they did not cancel it. `cancel`: they did.
 */
export type DeletionDecision = "hold" | "endSource" | "cancel";

/** The decision about `copy`, which `pass` found deleted; `eventUid` is the UID of the space Event. */
export async function decideDeletion(
  client: PoolClient,
  ids: CalendarSyncIds,
  pass: Pick<PreparedPass, "operations" | "targets">,
  copy: BoundRemoteEvent,
  eventUid: string | null,
): Promise<DeletionDecision> {
  const [current] = await listBoundEventRemoteStates(client, [copy.calendarItemId], [copy.remoteId]);
  if (current?.goneSince === undefined) return "hold";
  const accounts = await listAwaitedAccounts(client, current.goneSince);
  if (accounts.some((account) => !account.wasReadSince)) return "hold";
  const uids = new Set([eventUid, copy.baseSnapshot.icalUid].filter((uid) => typeof uid === "string"));
  for (const { calendarItemId, event } of await listCopies(client, pass, copy, uids)) {
    if (await isWritableCopy(client, ids, calendarItemId, event)) return "endSource";
  }
  return "cancel";
}

/**
 * The events with one of `uids` in the member's calendars besides `copy`, as far as they are known to be there: personal
 * Events, those `pass` is about to store as personal, and copies of space Events whose deletion is not held. None that
 * `pass` deletes.
 */
async function listCopies(
  client: PoolClient,
  { operations, targets }: Pick<PreparedPass, "operations" | "targets">,
  copy: BoundRemoteEvent,
  uids: ReadonlySet<string>,
): Promise<{ calendarItemId: string; event: RemoteEvent }[]> {
  const isDeletedHere = (calendarItemId: string, remoteId: string): boolean =>
    targets.some(
      ({ calendarItemId: id, changes: { upserts, deletions } }) =>
        id === calendarItemId && deletions.includes(remoteId) && !upserts.some((event) => event.remoteId === remoteId),
    );
  const copies = operations.flatMap((operation) =>
    operation.kind === "upsert" &&
    operation.event.seriesRemoteId === null &&
    typeof operation.event.icalUid === "string" &&
    uids.has(operation.event.icalUid)
      ? [{ calendarItemId: operation.target.calendarItemId, event: operation.event }]
      : [],
  );
  for (const uid of uids) {
    for (const { calendarItemId, remoteId, href, etag, baseSnapshot } of await listEventRemoteStatesByIcalUid(
      client,
      uid,
    )) {
      const snapshot = baseSnapshotSchema.safeParse(baseSnapshot);
      if (snapshot.success) copies.push({ calendarItemId, event: { ...snapshot.data, remoteId, href, etag } });
    }
  }
  for (const state of await listBoundEventRemoteStatesByIcalUids(client, [...uids])) {
    const isCopy = state.calendarItemId === copy.calendarItemId && state.remoteId === copy.remoteId;
    if (isCopy || seriesRemoteIdOf(state) !== null || state.goneSince !== undefined) continue;
    copies.push(...restoredEvent(state).map((event) => ({ calendarItemId: state.calendarItemId, event })));
  }
  return copies.filter(({ calendarItemId, event }) => !isDeletedHere(calendarItemId, event.remoteId));
}

/** Whether the event is in a synced calendar the member can write to and no invitation. */
async function isWritableCopy(
  client: PoolClient,
  ids: CalendarSyncIds,
  calendarItemId: string,
  event: RemoteEvent,
): Promise<boolean> {
  const calendar = await getItemById(client, ids.calendarsDatabaseId, calendarItemId);
  if (calendar === null || calendar.deletedAt !== null || calendar.properties.readOnly === true) return false;
  if ((await getCalendarRemoteState(client, calendarItemId)) === null) return false;
  return (await copyRoleOf(client, ids, calendarItemId, event)) === "observer";
}
