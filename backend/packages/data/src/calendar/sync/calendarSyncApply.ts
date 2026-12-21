// Applies what an adapter fetched for one internet account in bounded transactions: account calendars created,
// updated or untracked, Events created, updated or trashed by their remote id, then the cursors stored, the account's
// sync state set to `ok` and the provider's changes notified. Every item write goes through the choke point as
// `CALENDAR_SYNC_WRITER`.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { getItemById, lockItemById, lockItemForShare } from "../../chokePoint/itemsStore.js";
import { itemDeleteWithClient } from "../../chokePoint/itemTrash.js";
import { createItemWithClient, updateItemWithClient } from "../../chokePoint/itemWrites.js";
import { createRelationWithClient } from "../../chokePoint/relationOps.js";
import { CALENDAR_SYNC_WRITER } from "../../chokePoint/writerKind.js";
import { withSavepoint, withTransaction } from "../../db/pool.js";
import { ValidationError } from "../../errors.js";
import { areCalendarsEnabled } from "../../mail/mailboxServiceHooks.js";
import { createActionQueueAffinity } from "../../scheduler/actions.js";
import { enqueueCalendarPushChannels } from "./calendarPushChannelsEnqueue.js";
import { resolveProblem } from "../../semp/sempProblemsStore.js";
import { calendarProblemKey } from "../../semp/sourceProblemKeys.js";
import { CALENDAR_MODULE_ID } from "../calendarModuleId.js";
import { createEventInCalendar } from "../defaultCalendarCreateHook.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { logger } from "../logger.js";
import {
  clearsRecurrenceReplacedByProviderRule,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  SYNCED_EVENT_PROPERTY_KEYS,
} from "../syncedEventFields.js";
import type { ItemRow } from "../../types.js";
import { accountOwnAddresses, invitationOf, reconcileSyncedInvitations, type RestatedEvent } from "./syncedInvitations.js";
import { getTenantUserId } from "../../auth/usersStore.js";
import { getActiveSpaceMembership } from "../../tenancy/membershipsStore.js";
import { eventKeepsDetailsPrivate, insertActiveSpaceEventBinding } from "../calendarBindingStore.js";
import { findSpaceEventsByUid, type SpaceEventMatch, type UidLookup } from "./boundEventPairing.js";
import {
  CalendarSyncProviderError,
  type CalendarChanges,
  type CalendarSyncWindow,
  type RemoteCalendar,
  type RemoteEvent,
} from "./adapter.js";
import {
  applyBoundChangeInSpace,
  classifyBoundEvents,
  endBoundEventBindings,
  seriesRemoteIdOf,
  type BoundChange,
  type LiveBoundEvent,
} from "./boundEventSync.js";
import { lockCalendarAccountSync } from "./calendarAccountSyncGuard.js";
import {
  NOTIFIED_EVENT_FIELD_KEYS,
  notifyCalendarChanges,
  type CalendarChangeNotice,
  type NotifiedCalendar,
} from "./calendarChangeNotifications.js";
import { enqueueCalendarAccountCleanup, enqueueCalendarEventPush } from "./calendarAccountSyncEnqueue.js";
import { createProperties, providerChanges, snapshotFields } from "./remoteEventPatch.js";
import {
  claimCalendarSyncPass,
  deleteCalendarRemoteStates,
  deleteBoundEventRemoteStates,
  deleteBoundEventRemoteStatesOfSeries,
  deleteEventRemoteStates,
  getCalendarAccountSyncState,
  getCalendarSyncPassClaim,
  getEventPushState,
  insertBoundEventRemoteState,
  listBoundEventRemoteStates,
  listEventRemoteStates,
  listEventRemoteStatesByRemoteIds,
  listAccountWaitingEventPushes,
  listSyncedAccountCalendars,
  recordCalendarSyncSuccess,
  updateBoundEventRemoteState,
  upsertCalendarRemoteState,
  upsertEventRemoteState,
  type BoundRemoteEvent,
  type CalendarSyncIds,
  type StoredAccountCalendar,
  type StoredRemoteEvent,
} from "./calendarSyncStore.js";

/** Bounds of what one pass accepts from an adapter; more is refused as `invalidResponse`. */
const MAX_CALENDARS = 200;
const MAX_EVENT_CHANGES_PER_CALENDAR = 25_000;
const MAX_ID_LENGTH = 2048;
const MAX_TEXT_LENGTH = 100_000;
const MAX_PARTICIPANTS = 500;

const shortText = z.string().max(MAX_ID_LENGTH);
const nullableShortText = shortText.nullable();
const nullableText = z.string().max(MAX_TEXT_LENGTH).nullable();
const color = z
  .string()
  .regex(/^#[0-9A-Fa-f]{6}$/)
  .nullable();

const remoteCalendarSchema = z.strictObject({
  remoteId: shortText.min(1),
  url: nullableShortText,
  name: nullableText,
  color,
  readOnly: z.boolean(),
  ctag: nullableShortText,
});

const participantSchema = z.strictObject({
  email: nullableShortText,
  name: nullableShortText,
  role: nullableShortText,
  status: nullableShortText,
});

/** The contract of `RemoteEventFields`, which a stored `base_snapshot` holds as well. */
export const remoteEventFieldsSchema = z.strictObject({
  name: nullableText,
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  timeFrom: nullableShortText,
  timeTo: nullableShortText,
  timeZone: nullableShortText,
  recurrenceRule: nullableText,
  exceptionDates: z.array(shortText).max(1000).nullable(),
  recurrenceId: nullableShortText,
  place: nullableText,
  description: nullableText,
  url: nullableText,
  alertMinutes: z.number().int().nullable(),
});

const remoteEventSchema = z.strictObject({
  remoteId: shortText.min(1),
  href: nullableShortText,
  etag: nullableShortText,
  seriesRemoteId: nullableShortText,
  fields: remoteEventFieldsSchema,
  organizer: participantSchema.nullable(),
  attendees: z.array(participantSchema).max(MAX_PARTICIPANTS),
  icalUid: nullableShortText.optional(),
  sequence: z.number().int().nonnegative().nullable().optional(),
  selfStatus: nullableShortText.optional(),
  guestsCanInviteOthers: z.boolean().nullable().optional(),
});

/** What `snapshotOf` stores in `base_snapshot`: a `RemoteEvent` without its address. */
export const baseSnapshotSchema = remoteEventSchema.omit({ remoteId: true, href: true, etag: true });

const changesSchema = z.strictObject({
  full: z.boolean(),
  upserts: z.array(remoteEventSchema).max(MAX_EVENT_CHANGES_PER_CALENDAR),
  deletions: z.array(shortText).max(MAX_EVENT_CHANGES_PER_CALENDAR),
  nextSyncState: z.strictObject({ syncToken: nullableShortText, ctag: nullableShortText }),
});

function invalidResponse(): CalendarSyncProviderError {
  return new CalendarSyncProviderError("invalidResponse", "The calendar adapter's answer is invalid");
}

/** Refuses an answer outside the contract or its bounds, or with a calendar listed twice. */
export function parseRemoteCalendars(value: unknown): RemoteCalendar[] {
  const parsed = z.array(remoteCalendarSchema).max(MAX_CALENDARS).safeParse(value);
  if (!parsed.success) throw invalidResponse();
  if (new Set(parsed.data.map((calendar) => calendar.remoteId)).size !== parsed.data.length) throw invalidResponse();
  return parsed.data;
}

/** Refuses an answer outside the contract or its bounds, or with an Event listed twice. */
export function parseCalendarChanges(value: unknown): CalendarChanges {
  const parsed = changesSchema.safeParse(value);
  if (!parsed.success) throw invalidResponse();
  if (new Set(parsed.data.upserts.map((event) => event.remoteId)).size !== parsed.data.upserts.length) {
    throw invalidResponse();
  }
  return parsed.data;
}

export interface FetchedCalendar {
  calendar: RemoteCalendar;
  changes: CalendarChanges;
  /** The remote ids of the calendar's stored Events the fetch was made against; a full fetch cannot have listed others. */
  knownRemoteIds: ReadonlySet<string>;
}

/** What the pass read before fetching; the apply goes ahead only while the tracked calendars still match it. */
export type TrackedCalendarsSnapshot = ReadonlyArray<
  Pick<StoredAccountCalendar, "calendarItemId" | "remoteId" | "syncToken" | "ctag">
>;

export function trackedCalendarsSnapshot(calendars: readonly StoredAccountCalendar[]): TrackedCalendarsSnapshot {
  return calendars.map(({ calendarItemId, remoteId, syncToken, ctag }) => ({
    calendarItemId,
    remoteId,
    syncToken,
    ctag,
  }));
}

export interface SyncedEventChange {
  eventItemId: string;
  calendarItemId: string;
  remoteId: string;
}

/**
 * The outcome of an apply. `applied` lists the Events the pass created (`added`), changed (`changed`) and trashed
 * because the provider deleted them (`cancelled`); `initialSync` is `true` for the account's first completed pass,
 * whose Events are not news. `skipped`: the account is gone or has Calendars off. `superseded`: another pass or a
 * switch changed the tracked calendars since the fetch, or a newer pass claimed the account, and the rest of this
 * pass's fetch is discarded.
 */
export type CalendarSyncApplyResult =
  | {
      kind: "applied";
      initialSync: boolean;
      added: SyncedEventChange[];
      changed: SyncedEventChange[];
      cancelled: SyncedEventChange[];
      /** Fetched Events not stored: refused by an Event rule, an override of an unknown series, or trashed here. */
      skippedEvents: number;
    }
  | { kind: "skipped" }
  | { kind: "superseded" };

export interface CalendarSyncApplyInput {
  accountItemId: string;
  ids: CalendarSyncIds;
  tracked: TrackedCalendarsSnapshot;
  fetched: readonly FetchedCalendar[];
  /** The window the fetches covered; a full fetch deletes only stored Events it could have listed. */
  window: CalendarSyncWindow;
  /** How long each step waits for the account's guard before the pass is skipped. */
  guardWaitMs: number;
  /** Event operations per batch, `CALENDAR_SYNC_BATCH_EVENTS` by default. */
  batchEvents?: number;
  /** Called after each committed batch with its number from 1; tests end a pass between batches through it. */
  afterBatch?: (batch: number) => Promise<void> | void;
}

const REMOTE_CALENDAR_KEYS = ["remoteName", "remoteColor", "readOnly"] as const;
const SYNC_EVENT_SYSTEM_KEYS = [...SYNCED_EVENT_PROPERTY_KEYS, EVENT_SERIES_ID_PROPERTY_KEY] as const;

/**
 * What `base_snapshot` stores: the provider's fields and participants as last applied, with the invitation identity
 * (`icalUid`, `sequence`, `selfStatus`) and whether guests may invite others (`guestsCanInviteOthers`) the provider
 * reported, so a change of the account's own answer alone is a change too.
 */
export function snapshotOf(
  event: Pick<
    RemoteEvent,
    | "fields"
    | "seriesRemoteId"
    | "organizer"
    | "attendees"
    | "icalUid"
    | "sequence"
    | "selfStatus"
    | "guestsCanInviteOthers"
  >,
) {
  return {
    fields: event.fields,
    seriesRemoteId: event.seriesRemoteId,
    organizer: event.organizer,
    attendees: event.attendees,
    ...(event.icalUid === undefined ? {} : { icalUid: event.icalUid }),
    ...(event.sequence === undefined ? {} : { sequence: event.sequence }),
    ...(event.selfStatus === undefined ? {} : { selfStatus: event.selfStatus }),
    ...(event.guestsCanInviteOthers === undefined ? {} : { guestsCanInviteOthers: event.guestsCanInviteOthers }),
  };
}

/**
 * Whether a full fetch of `window` would have listed the stored Event: a series always (it may recur into the
 * window), any other Event when its days overlap the window.
 */
function withinWindow(event: { baseSnapshot: Record<string, unknown> }, window: CalendarSyncWindow): boolean {
  const fields = snapshotFields(event.baseSnapshot);
  if (typeof fields.recurrenceRule === "string") return true;
  const start = typeof fields.date === "string" ? fields.date : null;
  if (start === null) return true;
  const end = typeof fields.endDate === "string" ? fields.endDate : start;
  return start <= window.end && end >= window.start;
}

function sameTracked(stored: readonly StoredAccountCalendar[], tracked: TrackedCalendarsSnapshot): boolean {
  return isDeepStrictEqual(trackedCalendarsSnapshot(stored), tracked);
}

function textProperty(properties: Record<string, unknown>, key: string): string | null {
  const value = properties[key];
  return typeof value === "string" && value !== "" ? value : null;
}

function refusedField(error: ValidationError): string | null {
  const details: unknown = error.details;
  if (typeof details !== "object" || details === null || !("field" in details)) return null;
  return typeof details.field === "string" ? details.field : null;
}

/**
 * The Event operations a pass applies in one batch transaction at most, which bounds how long a batch holds the
 * account's guard, its calendars' share locks and a pooled connection: an Event created through the choke point costs
 * about 30 ms on a developer machine, several times that on a small host.
 */
export const CALENDAR_SYNC_BATCH_EVENTS = 25;

interface PassTarget extends FetchedCalendar {
  calendarItemId: string;
  notify: boolean;
}

type EventOperation =
  { kind: "delete"; target: PassTarget; remoteId: string } | { kind: "upsert"; target: PassTarget; event: RemoteEvent };

/** A change of a space Event bound to a remote event of `target`'s calendar. */
interface BoundOperation {
  target: PassTarget;
  change: BoundChange;
}

/** A remote event the member's calendar has that no state holds: it may be a copy of a space Event. */
interface PairableEvent {
  target: PassTarget;
  /** A series master or a single Event that carries a UID. */
  event: RemoteEvent;
  /** The overrides of `event` the pass fetched. */
  overrides: RemoteEvent[];
}

type PassEnd = { kind: "skipped" } | { kind: "superseded" };

interface PreparedPass {
  initialSync: boolean;
  targets: PassTarget[];
  notifiedCalendars: NotifiedCalendar[];
  /** Per calendar: deletions, then masters, then overrides, so an override finds the item of its series. */
  operations: EventOperation[];
  /** Per calendar, the item of each remote id the pass may resolve a series by. */
  itemIds: Map<string, Map<string, string>>;
  /** The changes of bound space Events, applied before the Event operations: cancellations, then the rest. */
  boundOperations: BoundOperation[];
  /** The remote events the pass may pair with a space Event instead of creating a personal Event of them. */
  pairable: PairableEvent[];
  /** The account's addresses and the tenant's user; set when `pairable` is not empty. */
  pairing: { ownAddresses: ReadonlySet<string>; userId: string } | null;
}

interface BatchOutcome {
  added: SyncedEventChange[];
  changed: SyncedEventChange[];
  cancelled: SyncedEventChange[];
  notices: CalendarChangeNotice[];
  /** Events whose invitation was notified, which get no added or changed notice of their own. */
  invited: Set<string>;
  skippedEvents: number;
  created: Array<{ calendarItemId: string; remoteId: string; eventItemId: string }>;
}

/**
 * Applies what the adapters fetched in bounded transactions, each under the account's calendar sync guard (at most
 * `guardWaitMs`, else `CalendarAccountSyncBusyError`), so a Calendars switch or removal of the account, its cleanup,
 * an Event push and another pass's steps wait at most one step. Call it with no transaction open.
 *
 * The prepare step re-reads the account and its tracked calendars, writes the calendars, computes the deletions and
 * claims the account for this pass (`apply_pass_id`). Each batch and the final step first check that the account is
 * still live with Calendars on (else `skipped`) and still claimed by this pass (else `superseded`: a newer pass
 * claimed it and applies its own fetch). Committed batches stay when a pass ends early; the cursors are stored only by
 * the final step, so the next pass fetches the same changes again and re-applies them by remote id and snapshot.
 *
 * Calendars: a new remote calendar becomes an account calendar with its `account` edge and a remote state without
 * cursor, so a pass that ends early leaves it tracked; a known one gets changed remote fields; one no longer listed
 * loses its remote state, the bindings of its Events attached to a space end and the cleanup is queued. A full fetch
 * deletes the stored Events of the window it did not list that it was made against (`knownRemoteIds`), so an Event
 * stored since, by a push, stays; Events outside the window stay.
 *
 * A remote event bound to a space Event (`bound_event_remote_state`) never becomes a personal Event: the prepare step
 * sets its changes, new exceptions and deletions apart (`boundEventSync.ts`), and each is applied to the space Event
 * and then stored in the member's tenant, in two transactions, before the Event batches. A state whose binding ended
 * is deleted and its remote event is applied as one the pass does not know.
 *
 * A batch takes the share locks of its calendars before any Event row, the order Event writes take them in, and
 * re-reads the remote state of its Events. An Event whose snapshot equals the fetched one writes nothing; one whose
 * address alone changed updates only its remote state. Each Event is written in a savepoint: an Event rule refusing
 * a value (`ValidationError`) skips that Event, which keeps no remote state and is offered again by a later full
 * fetch. An Event with a pending push is left to its push, which is re-queued. After its Event writes, the Events
 * that invite the account (`syncedInvitations.ts`) get or update their Invitations row, and an Event the provider
 * deleted cancels its invitation.
 *
 * The final step stores the cursors, re-queues the pushes that waited for the account to work again, writes the
 * change notifications collected over the batches, records `ok` and resolves the account's problem. Except in the
 * account's initial sync, the Events added, cancelled, or changed in title, time or place in a calendar that was
 * tracked before this pass and has `notify` on are notified; a change that leaves those fields as the Event already
 * had them locally (the echo of a local edit) is not news, and an Event whose invitation was notified gets no notice
 * of its own. A pass that ends early writes none of these notices; an invitation's own notification commits with its
 * batch.
 */
export async function applyCalendarSync(pool: Pool, input: CalendarSyncApplyInput): Promise<CalendarSyncApplyResult> {
  const passId = randomUUID();
  const prepared = await withTransaction(pool, (client) => preparePass(client, input, passId));
  if ("kind" in prepared) return prepared;
  const unpaired = await pairRemoteEvents(pool, input, passId, prepared);
  if (unpaired !== null) return unpaired;
  for (const operation of prepared.boundOperations) {
    const ended = await applyBoundOperation(pool, input, passId, prepared, operation);
    if (ended !== null) return ended;
  }
  const collected: BatchOutcome = {
    added: [],
    changed: [],
    cancelled: [],
    notices: [],
    invited: new Set(),
    skippedEvents: 0,
    created: [],
  };
  const batchEvents = input.batchEvents ?? CALENDAR_SYNC_BATCH_EVENTS;
  for (let start = 0, batch = 1; start < prepared.operations.length; start += batchEvents, batch += 1) {
    const operations = prepared.operations.slice(start, start + batchEvents);
    const outcome = await withTransaction(pool, (client) => applyBatch(client, input, passId, prepared, operations));
    if ("kind" in outcome) return outcome;
    collected.added.push(...outcome.added);
    collected.changed.push(...outcome.changed);
    collected.cancelled.push(...outcome.cancelled);
    collected.notices.push(...outcome.notices);
    for (const eventItemId of outcome.invited) collected.invited.add(eventItemId);
    collected.skippedEvents += outcome.skippedEvents;
    for (const { calendarItemId, remoteId, eventItemId } of outcome.created) {
      prepared.itemIds.get(calendarItemId)?.set(remoteId, eventItemId);
    }
    await input.afterBatch?.(batch);
  }
  return withTransaction(pool, (client) => finishPass(client, input, passId, prepared, collected));
}

/** The guard, then the account and this pass's claim; the account when the step may go ahead. */
async function enterClaimedStep(
  client: PoolClient,
  input: CalendarSyncApplyInput,
  passId: string,
): Promise<{ account: ItemRow } | PassEnd> {
  await lockCalendarAccountSync(client, input.accountItemId, { maxWaitMs: input.guardWaitMs });
  const account = await getItemById(client, input.ids.mailboxesDatabaseId, input.accountItemId);
  if (!account || account.deletedAt || !areCalendarsEnabled(account.properties)) return { kind: "skipped" };
  if ((await getCalendarSyncPassClaim(client, input.accountItemId)) !== passId) return { kind: "superseded" };
  return { account };
}

async function preparePass(
  client: PoolClient,
  input: CalendarSyncApplyInput,
  passId: string,
): Promise<PreparedPass | PassEnd> {
  const { accountItemId, ids } = input;
  await lockCalendarAccountSync(client, accountItemId, { maxWaitMs: input.guardWaitMs });
  const account = await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
  if (!account || account.deletedAt || !areCalendarsEnabled(account.properties)) return { kind: "skipped" };
  const stored = await listSyncedAccountCalendars(client, ids, accountItemId);
  if (!sameTracked(stored, input.tracked)) return { kind: "superseded" };
  const state = await getCalendarAccountSyncState(client, accountItemId, { forUpdate: true });
  const initialSync = state?.initialSyncCompletedAt == null;

  const storedByRemoteId = new Map(stored.map((calendar) => [calendar.remoteId, calendar]));
  const queueAffinity = createActionQueueAffinity();
  const targets: PassTarget[] = [];
  const notifiedCalendars: NotifiedCalendar[] = [];
  const accountName = textProperty(account.properties, "name") ?? "";
  for (const { calendar, changes, knownRemoteIds } of input.fetched) {
    const existing = storedByRemoteId.get(calendar.remoteId);
    const remote = { remoteName: calendar.name, remoteColor: calendar.color, readOnly: calendar.readOnly };
    if (existing) {
      const patch = Object.fromEntries(
        REMOTE_CALENDAR_KEYS.filter((key) => !isDeepStrictEqual(existing.properties[key] ?? null, remote[key])).map(
          (key) => [key, remote[key]],
        ),
      );
      if (Object.keys(patch).length > 0) {
        await updateItemWithClient(
          client,
          { databaseId: ids.calendarsDatabaseId, itemId: existing.calendarItemId, propertiesPatch: patch },
          {
            writer: CALENDAR_SYNC_WRITER,
            allowedSystemKeys: REMOTE_CALENDAR_KEYS,
            systemOwnerProcess: CALENDAR_MODULE_ID,
            queueAffinity,
          },
        );
      }
      const notify = !initialSync && existing.properties.notify === true;
      if (notify) {
        notifiedCalendars.push({
          calendarItemId: existing.calendarItemId,
          name: textProperty(existing.properties, "name") ?? calendar.name ?? accountName,
        });
      }
      targets.push({ calendar, changes, knownRemoteIds, calendarItemId: existing.calendarItemId, notify });
      continue;
    }
    const created = await createItemWithClient(
      client,
      {
        databaseId: ids.calendarsDatabaseId,
        properties: {
          kind: "account",
          name: null,
          color: null,
          notify: true,
          hidden: false,
          isDefault: false,
          ...remote,
        },
      },
      {
        writer: CALENDAR_SYNC_WRITER,
        allowedSystemKeys: ["kind", ...REMOTE_CALENDAR_KEYS],
        systemOwnerProcess: CALENDAR_MODULE_ID,
        queueAffinity,
      },
    );
    await createRelationWithClient(
      client,
      { relationPropertyId: ids.accountPropertyId, callerItemId: created.id, targetItemId: accountItemId },
      { ownerProcess: CALENDAR_MODULE_ID },
      CALENDAR_SYNC_WRITER,
    );
    // Tracked from now on, with no cursor until the pass completes, so a pass that ends early creates no second one.
    await upsertCalendarRemoteState(client, {
      calendarItemId: created.id,
      remoteId: calendar.remoteId,
      remoteUrl: calendar.url,
      syncToken: null,
      ctag: null,
    });
    // A calendar new to this pass is in its own first sync: its Events are not news.
    targets.push({ calendar, changes, knownRemoteIds, calendarItemId: created.id, notify: false });
  }
  const listed = new Set(input.fetched.map(({ calendar }) => calendar.remoteId));
  const vanished = stored
    .filter((calendar) => !listed.has(calendar.remoteId))
    .map((calendar) => calendar.calendarItemId);
  if (vanished.length > 0) {
    await endBoundEventBindings(client, await listBoundEventRemoteStates(client, vanished));
    await deleteCalendarRemoteStates(client, vanished);
    await enqueueCalendarAccountCleanup(client, accountItemId);
  }

  const operations: EventOperation[] = [];
  const boundOperations: BoundOperation[] = [];
  const pairable: PairableEvent[] = [];
  const itemIds = new Map<string, Map<string, string>>();
  for (const target of targets) {
    const storedEvents = await listEventRemoteStates(client, target.calendarItemId);
    const { live, ended } = await classifyBoundEvents(
      client,
      await listBoundEventRemoteStates(client, [target.calendarItemId]),
    );
    // A binding that ended elsewhere (the member left, was removed or became a viewer) leaves the remote event to the
    // personal sync, which treats it as one it does not know.
    await deleteBoundEventRemoteStates(
      client,
      target.calendarItemId,
      ended.map((row) => row.remoteId),
    );
    const fetchedUpserts = target.changes.upserts;
    const fetched = new Set(fetchedUpserts.map((event) => event.remoteId));
    const bound = [...live.map((entry) => entry.row), ...ended];
    const deletions = target.changes.full
      ? [...storedEvents, ...bound]
          .filter(
            (event) =>
              target.knownRemoteIds.has(event.remoteId) &&
              !fetched.has(event.remoteId) &&
              withinWindow(event, input.window),
          )
          .map((event) => event.remoteId)
      : target.changes.deletions.filter((remoteId) => !fetched.has(remoteId));
    const deleted = new Set(deletions);
    const upserts = [
      ...fetchedUpserts,
      ...ended.flatMap((row) => (fetched.has(row.remoteId) || deleted.has(row.remoteId) ? [] : restoredEvent(row))),
    ];
    const liveById = new Map(live.map((entry) => [entry.row.remoteId, entry]));
    const storedIds = new Set(storedEvents.map((event) => event.remoteId));
    const personalUpserts: RemoteEvent[] = [];
    const changes: BoundChange[] = [];
    for (const event of upserts) {
      const own = liveById.get(event.remoteId);
      const series = event.seriesRemoteId === null ? undefined : liveById.get(event.seriesRemoteId);
      // The series is cancelled in this pass, with its exceptions.
      if (series !== undefined && deleted.has(series.row.remoteId)) continue;
      if (own !== undefined) {
        if (!isOlderSequence(event, own.row.baseSnapshot)) changes.push({ kind: "update", live: own, event });
      } else if (series !== undefined && seriesRemoteIdOf(series.row) === null && !storedIds.has(event.remoteId)) {
        changes.push({ kind: "create", live: series, event });
      } else {
        personalUpserts.push(event);
      }
    }
    for (const remoteId of deletions) {
      const own = liveById.get(remoteId);
      if (own !== undefined) changes.push({ kind: "cancel", live: own });
    }
    boundOperations.push(...changes.map((change) => ({ target, change })));
    pairable.push(...pairableEvents(target, personalUpserts, storedIds));
    const personalDeletions = deletions.filter((remoteId) => !liveById.has(remoteId));
    // An override of a series this pass deletes is skipped.
    itemIds.set(
      target.calendarItemId,
      new Map(
        storedEvents
          .filter((event) => !deleted.has(event.remoteId))
          .map((event) => [event.remoteId, event.eventItemId]),
      ),
    );
    for (const remoteId of personalDeletions) operations.push({ kind: "delete", target, remoteId });
    for (const event of personalUpserts) {
      if (event.seriesRemoteId === null) operations.push({ kind: "upsert", target, event });
    }
    for (const event of personalUpserts) {
      if (event.seriesRemoteId !== null) operations.push({ kind: "upsert", target, event });
    }
  }
  boundOperations.sort((a, b) => boundOrder(a.change) - boundOrder(b.change));
  await claimCalendarSyncPass(client, accountItemId, passId);
  const userId = pairable.length === 0 ? null : await getTenantUserId(client);
  const pairing =
    userId === null
      ? null
      : { userId, ownAddresses: new Set(await accountOwnAddresses(client, accountItemId, account.properties)) };
  return { initialSync, targets, notifiedCalendars, operations, itemIds, boundOperations, pairable, pairing };
}

function isOlderSequence(event: RemoteEvent, snapshot: Record<string, unknown>): boolean {
  const stored = snapshot.sequence;
  return typeof event.sequence === "number" && typeof stored === "number" && event.sequence < stored;
}

function uidOf(event: RemoteEvent): string | null {
  return typeof event.icalUid === "string" && event.icalUid.trim() !== "" ? event.icalUid : null;
}

/** The masters and single Events among `upserts` that no state holds and that carry a UID, with their overrides. */
function pairableEvents(
  target: PassTarget,
  upserts: readonly RemoteEvent[],
  storedIds: ReadonlySet<string>,
): PairableEvent[] {
  return upserts
    .filter((event) => event.seriesRemoteId === null && uidOf(event) !== null && !storedIds.has(event.remoteId))
    .map((event) => ({
      target,
      event,
      overrides: upserts.filter(
        (override) => override.seriesRemoteId === event.remoteId && !storedIds.has(override.remoteId),
      ),
    }));
}

/**
 * Pairs the pass's remote events that are copies of a space Event of the member's: the UID is looked up in the member's
 * spaces with no transaction open, then each match is written in one transaction of the member's tenant, which reads
 * the membership `FOR SHARE` and writes nothing for one that is no longer active. A paired event has a binding of the
 * member for the calendar (`attendee` when the account is an attendee of an event someone else organizes, `observer`
 * otherwise) and its remote state, and is no personal Event; an override of it is a state of the series' occurrence
 * item of the same `recurrenceId`, or a new exception when there is none.
 */
async function pairRemoteEvents(
  pool: Pool,
  input: CalendarSyncApplyInput,
  passId: string,
  pass: PreparedPass,
): Promise<PassEnd | null> {
  const { pairing } = pass;
  if (pairing === null) return null;
  const lookups = new Map<string, Set<string>>();
  for (const { event, overrides } of pass.pairable) {
    const uid = uidOf(event);
    if (uid === null) continue;
    const recurrenceIds = lookups.get(uid) ?? new Set<string>();
    for (const override of overrides) {
      if (override.fields.recurrenceId !== null) recurrenceIds.add(override.fields.recurrenceId);
    }
    lookups.set(uid, recurrenceIds);
  }
  const requested: UidLookup[] = [...lookups].map(([uid, recurrenceIds]) => ({ uid, recurrenceIds: [...recurrenceIds] }));
  const matches = await findSpaceEventsByUid(pool, pairing.userId, requested);
  const paired = new Set<RemoteEvent>();
  for (const candidate of pass.pairable) {
    const match = matches.get(uidOf(candidate.event) ?? "");
    if (match === undefined) continue;
    const outcome = await pairOne(pool, input, passId, pairing, candidate, match);
    if ("kind" in outcome) return outcome;
    if (outcome.paired === null) continue;
    paired.add(candidate.event);
    for (const override of candidate.overrides) paired.add(override);
    for (const override of candidate.overrides) {
      const recurrenceId = override.fields.recurrenceId;
      if (recurrenceId !== null && match.occurrences.has(recurrenceId)) continue;
      pass.boundOperations.push({
        target: candidate.target,
        change: { kind: "create", live: outcome.paired, event: override },
      });
    }
  }
  pass.operations = pass.operations.filter((operation) => operation.kind !== "upsert" || !paired.has(operation.event));
  pass.boundOperations.sort((a, b) => boundOrder(a.change) - boundOrder(b.change));
  return null;
}

async function pairOne(
  pool: Pool,
  input: CalendarSyncApplyInput,
  passId: string,
  pairing: { ownAddresses: ReadonlySet<string>; userId: string },
  { target, event, overrides }: PairableEvent,
  match: SpaceEventMatch,
): Promise<PassEnd | { paired: LiveBoundEvent | null }> {
  return withTransaction(pool, async (client) => {
    const entered = await enterClaimedStep(client, input, passId);
    if ("kind" in entered) return entered;
    await lockItemForShare(client, input.ids.calendarsDatabaseId, target.calendarItemId);
    const { userId } = pairing;
    if ((await getActiveSpaceMembership(client, match.spaceId, userId, { lock: "share" })) === null) {
      return { paired: null };
    }
    const binding = await insertActiveSpaceEventBinding(client, {
      spaceId: match.spaceId,
      eventId: match.eventId,
      userId,
      role: invitationOf(event, pairing.ownAddresses) === null ? "observer" : "attendee",
      calendarItemId: target.calendarItemId,
      writable: !target.calendar.readOnly,
      privateDetails: await eventKeepsDetailsPrivate(client, match.spaceId, match.eventId),
    });
    const stateOf = (remote: RemoteEvent, spaceEventId: string): BoundRemoteEvent => ({
      calendarItemId: target.calendarItemId,
      remoteId: remote.remoteId,
      href: remote.href,
      etag: remote.etag,
      baseSnapshot: snapshotOf(remote),
      spaceTenantId: match.spaceId,
      spaceEventId,
    });
    const master = stateOf(event, match.eventId);
    await insertBoundEventRemoteState(client, master);
    for (const override of overrides) {
      const occurrenceId = match.occurrences.get(override.fields.recurrenceId ?? "");
      if (occurrenceId !== undefined) await insertBoundEventRemoteState(client, stateOf(override, occurrenceId));
    }
    return {
      paired: {
        row: master,
        binding: {
          bindingId: binding.id,
          role: binding.role,
          spaceId: match.spaceId,
          userId,
          privateDetails: binding.privateDetails,
          masterEventId: match.eventId,
        },
      },
    };
  });
}

/** A bound remote event whose binding ended comes back from its stored snapshot when the provider sent nothing newer. */
function restoredEvent(row: BoundRemoteEvent): RemoteEvent[] {
  const snapshot = baseSnapshotSchema.safeParse(row.baseSnapshot);
  return snapshot.success ? [{ ...snapshot.data, remoteId: row.remoteId, href: row.href, etag: row.etag }] : [];
}

/** Exceptions are cancelled before their series and created or changed after it. */
function boundOrder(change: BoundChange): number {
  const exception = seriesRemoteIdOf(change.live.row) !== null;
  if (change.kind === "cancel") return exception ? 0 : 1;
  return exception || change.kind === "create" ? 3 : 2;
}

/**
 * One change of a bound space Event: the space transaction first, then, in the member's tenant under the account's
 * guard, the provider's answer stored with the remote state. A pass repeated after a failure in between writes the
 * same values to the space Event once, because the space step writes only what differs. A change whose binding ended
 * since the pass was prepared, or whose state is gone by the time the answer is stored, leaves no state, and a changed
 * remote event is applied as the personal Event it now is.
 */
async function applyBoundOperation(
  pool: Pool,
  input: CalendarSyncApplyInput,
  passId: string,
  pass: PreparedPass,
  { target, change }: BoundOperation,
): Promise<PassEnd | null> {
  const { row } = change.live;
  const sameSnapshot = change.kind === "update" && isDeepStrictEqual(row.baseSnapshot, snapshotOf(change.event));
  if (sameSnapshot && row.href === change.event.href && row.etag === change.event.etag) return null;
  const outcome = sameSnapshot
    ? { kind: "applied" as const, spaceEventId: row.spaceEventId }
    : await applyBoundChangeInSpace(pool, change);
  return withTransaction(pool, async (client) => {
    const entered = await enterClaimedStep(client, input, passId);
    if ("kind" in entered) return entered;
    await lockItemForShare(client, input.ids.calendarsDatabaseId, target.calendarItemId);
    const { calendarItemId } = target;
    if (outcome.kind === "ended") {
      await deleteBoundEventRemoteStates(client, calendarItemId, [row.remoteId]);
      if (change.kind === "update") pass.operations.push({ kind: "upsert", target, event: change.event });
      return null;
    }
    if (change.kind === "cancel") {
      await deleteBoundEventRemoteStatesOfSeries(client, calendarItemId, row.remoteId);
      return null;
    }
    const { event } = change;
    const answer = { calendarItemId, remoteId: event.remoteId, href: event.href, etag: event.etag };
    if (change.kind === "update") {
      const stored = await updateBoundEventRemoteState(client, { ...answer, baseSnapshot: snapshotOf(event) });
      if (stored === 0) pass.operations.push({ kind: "upsert", target, event });
    } else if (outcome.spaceEventId !== null) {
      await insertBoundEventRemoteState(client, {
        ...answer,
        baseSnapshot: snapshotOf(event),
        spaceTenantId: change.live.binding.spaceId,
        spaceEventId: outcome.spaceEventId,
      });
    }
    return null;
  });
}

async function applyBatch(
  client: PoolClient,
  input: CalendarSyncApplyInput,
  passId: string,
  pass: PreparedPass,
  operations: readonly EventOperation[],
): Promise<BatchOutcome | PassEnd> {
  const { accountItemId, ids } = input;
  const entered = await enterClaimedStep(client, input, passId);
  if ("kind" in entered) return entered;
  const remoteIdsByCalendar = new Map<string, string[]>();
  for (const operation of operations) {
    const remoteId = operation.kind === "delete" ? operation.remoteId : operation.event.remoteId;
    const remoteIds = remoteIdsByCalendar.get(operation.target.calendarItemId) ?? [];
    remoteIds.push(remoteId);
    remoteIdsByCalendar.set(operation.target.calendarItemId, remoteIds);
  }
  const statesByCalendar = new Map<string, Map<string, StoredRemoteEvent>>();
  for (const [calendarItemId, remoteIds] of remoteIdsByCalendar) {
    // Lock order: the calendar before its Events' rows, as an Event write takes them.
    await lockItemForShare(client, ids.calendarsDatabaseId, calendarItemId);
    statesByCalendar.set(calendarItemId, await listEventRemoteStatesByRemoteIds(client, calendarItemId, remoteIds));
  }

  const outcome: BatchOutcome = {
    added: [],
    changed: [],
    cancelled: [],
    notices: [],
    invited: new Set(),
    skippedEvents: 0,
    created: [],
  };
  const createdHere = new Map<string, string>();
  const queueAffinity = createActionQueueAffinity();
  const released: string[] = [];
  const pushesToRequeue = new Set<string>();
  /** The Events this batch wrote or whose snapshot changed, which may stand for an invitation. */
  const restated: RestatedEvent[] = [];
  for (const operation of operations) {
    const { calendarItemId, notify } = operation.target;
    if (operation.kind === "delete") {
      const event = statesByCalendar.get(calendarItemId)?.get(operation.remoteId);
      if (!event) continue;
      if (await hasPendingPush(client, ids, event.eventItemId)) {
        pushesToRequeue.add(event.eventItemId);
        continue;
      }
      if (!event.deleted) {
        await itemDeleteWithClient(client, ids.eventsDatabaseId, event.eventItemId, {
          queueAffinity,
          writer: CALENDAR_SYNC_WRITER,
        });
        outcome.cancelled.push({ eventItemId: event.eventItemId, calendarItemId, remoteId: operation.remoteId });
        if (notify) {
          outcome.notices.push({
            kind: "cancelled",
            eventItemId: event.eventItemId,
            calendarItemId,
            snapshot: event.baseSnapshot,
            etag: event.etag,
          });
        }
      }
      released.push(event.eventItemId);
      continue;
    }
    const { event } = operation;
    const series = event.seriesRemoteId;
    const outcomeOfEvent = await applyEvent(client, {
      ids,
      calendarItemId,
      event,
      existing: statesByCalendar.get(calendarItemId)?.get(event.remoteId),
      seriesItemId:
        series === null
          ? null
          : (createdHere.get(`${calendarItemId}\n${series}`) ?? pass.itemIds.get(calendarItemId)?.get(series)),
      queueAffinity,
      notify,
    });
    if (outcomeOfEvent.kind === "pendingPush") {
      pushesToRequeue.add(outcomeOfEvent.eventItemId);
      continue;
    }
    if (outcomeOfEvent.kind === "skipped") {
      outcome.skippedEvents += 1;
      continue;
    }
    if (outcomeOfEvent.kind !== "unchanged" || outcomeOfEvent.restated) {
      restated.push({ eventItemId: outcomeOfEvent.eventItemId, calendarItemId, event });
    }
    const change = { eventItemId: outcomeOfEvent.eventItemId, calendarItemId, remoteId: event.remoteId };
    if (outcomeOfEvent.kind === "created") {
      outcome.added.push(change);
      createdHere.set(`${calendarItemId}\n${event.remoteId}`, outcomeOfEvent.eventItemId);
      outcome.created.push(change);
    }
    if (outcomeOfEvent.kind === "updated") outcome.changed.push(change);
    if (notify && (outcomeOfEvent.kind === "created" || (outcomeOfEvent.kind === "updated" && outcomeOfEvent.news))) {
      outcome.notices.push({
        kind: outcomeOfEvent.kind === "created" ? "added" : "changed",
        eventItemId: outcomeOfEvent.eventItemId,
        calendarItemId,
        snapshot: snapshotOf(event),
        etag: event.etag,
      });
    }
  }
  await deleteEventRemoteStates(client, released);
  for (const eventItemId of [...pushesToRequeue].sort()) await enqueueCalendarEventPush(client, eventItemId);
  outcome.invited = await reconcileSyncedInvitations(client, {
    accountItemId,
    ownAddresses: await accountOwnAddresses(client, accountItemId, entered.account.properties),
    initialSync: pass.initialSync,
    events: restated,
    cancelledEventItemIds: outcome.cancelled.map((change) => change.eventItemId),
  });
  return outcome;
}

async function finishPass(
  client: PoolClient,
  input: CalendarSyncApplyInput,
  passId: string,
  pass: PreparedPass,
  collected: BatchOutcome,
): Promise<CalendarSyncApplyResult> {
  const { accountItemId, ids } = input;
  const entered = await enterClaimedStep(client, input, passId);
  if ("kind" in entered) return entered;
  for (const { calendar, changes, calendarItemId } of pass.targets) {
    await upsertCalendarRemoteState(client, {
      calendarItemId,
      remoteId: calendar.remoteId,
      remoteUrl: calendar.url,
      syncToken: changes.nextSyncState.syncToken,
      ctag: changes.nextSyncState.ctag ?? calendar.ctag,
    });
  }
  // The pushes that waited for the account to work again.
  for (const eventItemId of await listAccountWaitingEventPushes(
    client,
    ids,
    pass.targets.map((target) => target.calendarItemId),
  )) {
    await enqueueCalendarEventPush(client, eventItemId);
  }
  await notifyCalendarChanges(client, {
    accountItemId,
    calendars: pass.notifiedCalendars,
    ownAddresses: await accountOwnAddresses(client, accountItemId, entered.account.properties),
    notices: collected.notices.filter(
      (notice) => notice.kind === "cancelled" || !collected.invited.has(notice.eventItemId),
    ),
  });
  await recordCalendarSyncSuccess(client, accountItemId);
  await resolveProblem(client, { dedupeKey: calendarProblemKey(accountItemId), resolutionKind: "recovered" });
  // The account's calendars are known from its first completed pass on, so its push channels need not wait for the
  // hourly maintenance sweep.
  if (pass.initialSync) await enqueueCalendarPushChannels(client, accountItemId);
  return {
    kind: "applied",
    initialSync: pass.initialSync,
    added: collected.added,
    changed: collected.changed,
    cancelled: collected.cancelled,
    skippedEvents: collected.skippedEvents,
  };
}

type EventOutcome =
  | { kind: "created"; eventItemId: string }
  /** `restated`: the provider's snapshot changed (participants, an answer) without a field to write. */
  | { kind: "unchanged"; eventItemId: string; restated: boolean }
  /** A local change of the Event waits for its push, which merges the provider's change in. */
  | { kind: "pendingPush"; eventItemId: string }
  /** `news`: the provider changed a notified field to a value the Event did not already have. */
  | { kind: "updated"; eventItemId: string; news: boolean }
  | { kind: "skipped" };

async function applyEvent(
  client: PoolClient,
  input: {
    ids: CalendarSyncIds;
    calendarItemId: string;
    event: RemoteEvent;
    existing: StoredRemoteEvent | undefined;
    /** `null` for a master; `undefined` for an override whose series is not stored. */
    seriesItemId: string | null | undefined;
    queueAffinity: ReturnType<typeof createActionQueueAffinity>;
    /** Whether a change of this Event may be notified, which needs the Event's values before the write. */
    notify: boolean;
  },
): Promise<EventOutcome> {
  const { ids, calendarItemId, event, existing, seriesItemId, queueAffinity, notify } = input;
  const log = { calendarItemId, eventItemId: existing?.eventItemId };
  if (seriesItemId === undefined) {
    logger.warn(log, "Calendar sync skipped an override whose series is not stored");
    return { kind: "skipped" };
  }
  // A synced Event the user trashed here stays in the trash; pushing that to the provider is the write-back's.
  if (existing?.deleted === true) return { kind: "skipped" };
  const snapshot = snapshotOf(event);
  const remoteState = {
    calendarItemId,
    remoteId: event.remoteId,
    href: event.href,
    etag: event.etag,
    baseSnapshot: snapshot,
  };
  if (existing && isDeepStrictEqual(existing.baseSnapshot, snapshot)) {
    if (existing.href !== event.href || existing.etag !== event.etag) {
      await upsertEventRemoteState(client, { ...remoteState, eventItemId: existing.eventItemId });
    }
    return { kind: "unchanged", eventItemId: existing.eventItemId, restated: false };
  }
  if (existing && (await hasPendingPush(client, ids, existing.eventItemId))) {
    return { kind: "pendingPush", eventItemId: existing.eventItemId };
  }
  const options = { writer: CALENDAR_SYNC_WRITER, allowedSystemKeys: SYNC_EVENT_SYSTEM_KEYS, queueAffinity };
  try {
    return await withSavepoint(client, async (): Promise<EventOutcome> => {
      if (existing) {
        const patch = providerChanges(event.fields, snapshotFields(existing.baseSnapshot), seriesItemId !== null);
        const notified = notify ? NOTIFIED_EVENT_FIELD_KEYS.filter((key) => Object.hasOwn(patch, key)) : [];
        const replacesRule = Object.hasOwn(patch, EVENT_RECURRENCE_RULE_PROPERTY_KEY);
        const before =
          notified.length > 0 || replacesRule
            ? await getItemById(client, ids.eventsDatabaseId, existing.eventItemId)
            : null;
        const news = notified.some((key) => !isDeepStrictEqual(before?.properties[key] ?? null, patch[key]));
        if (replacesRule) Object.assign(patch, clearsRecurrenceReplacedByProviderRule(before?.properties));
        if (Object.keys(patch).length > 0) {
          await updateItemWithClient(
            client,
            { databaseId: ids.eventsDatabaseId, itemId: existing.eventItemId, propertiesPatch: patch },
            options,
          );
        }
        await upsertEventRemoteState(client, { ...remoteState, eventItemId: existing.eventItemId });
        return Object.keys(patch).length > 0
          ? { kind: "updated", eventItemId: existing.eventItemId, news }
          : { kind: "unchanged", eventItemId: existing.eventItemId, restated: true };
      }
      if (seriesItemId !== null) {
        const adopted = await adoptLocalOccurrence(client, { ids, seriesItemId, event, remoteState, options, notify });
        if (adopted !== null) return adopted;
      }
      const created = await createEventInCalendar(
        client,
        { properties: createProperties(event.fields, seriesItemId) },
        calendarItemId,
        options,
      );
      await upsertEventRemoteState(client, { ...remoteState, eventItemId: created.id });
      return { kind: "created", eventItemId: created.id };
    });
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    logger.warn({ ...log, field: refusedField(error) }, "Calendar sync skipped an Event an Event rule refused");
    return { kind: "skipped" };
  }
}

/**
 * A provider override of an occurrence that has an item here the provider never had (made for the occurrence's page
 * and sent nowhere while it equals its series) becomes that item's, instead of a second item of the same day: the
 * provider's fields are written onto it and its remote state stored. An item whose push is pending keeps its fields
 * for the push, which merges the provider's in against the stored snapshot. `null` when there is no such item.
 */
async function adoptLocalOccurrence(
  client: PoolClient,
  input: {
    ids: CalendarSyncIds;
    seriesItemId: string;
    event: RemoteEvent;
    remoteState: Omit<Parameters<typeof upsertEventRemoteState>[1], "eventItemId">;
    options: Parameters<typeof updateItemWithClient>[2];
    notify: boolean;
  },
): Promise<EventOutcome | null> {
  const { ids, seriesItemId, event, remoteState, options, notify } = input;
  const recurrenceId = event.fields.recurrenceId;
  if (typeof recurrenceId !== "string") return null;
  const { rows } = await client.query<{ id: string }>(
    `SELECT i.id FROM items i
      WHERE i.database_id = $1 AND i.deleted_at IS NULL AND i.properties->>'${EVENT_SERIES_ID_PROPERTY_KEY}' = $2
        AND (i.properties->>'occurrenceDate' = $3 OR left(i.properties->>'recurrenceId', 10) = $3)
        AND NOT EXISTS (SELECT 1 FROM event_remote_state s WHERE s.event_item_id = i.id)
      ORDER BY i.id
      LIMIT 1`,
    [ids.eventsDatabaseId, seriesItemId, recurrenceId.slice(0, 10)],
  );
  const local = rows[0];
  if (local === undefined) return null;
  if (await hasPendingPush(client, ids, local.id)) {
    await upsertEventRemoteState(client, { ...remoteState, eventItemId: local.id });
    return { kind: "pendingPush", eventItemId: local.id };
  }
  const before = await getItemById(client, ids.eventsDatabaseId, local.id);
  if (before === null) return null;
  const patch = providerChanges(event.fields, before.properties, true);
  const news =
    notify &&
    NOTIFIED_EVENT_FIELD_KEYS.some(
      (key) => Object.hasOwn(patch, key) && !isDeepStrictEqual(before.properties[key] ?? null, patch[key]),
    );
  if (Object.keys(patch).length > 0) {
    await updateItemWithClient(
      client,
      { databaseId: ids.eventsDatabaseId, itemId: local.id, propertiesPatch: patch },
      options,
    );
  }
  await upsertEventRemoteState(client, { ...remoteState, eventItemId: local.id });
  return Object.keys(patch).length > 0
    ? { kind: "updated", eventItemId: local.id, news }
    : { kind: "unchanged", eventItemId: local.id, restated: true };
}

/**
 * Read under the Event's row lock, which every writer of its push state holds, so a local change recorded after this
 * check waits for the pass to commit and is pushed against what it wrote.
 */
async function hasPendingPush(client: PoolClient, ids: CalendarSyncIds, eventItemId: string): Promise<boolean> {
  await lockItemById(client, ids.eventsDatabaseId, eventItemId);
  return (await getEventPushState(client, eventItemId))?.status === "pending";
}
