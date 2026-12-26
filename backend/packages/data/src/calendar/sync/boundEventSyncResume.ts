// How a sync's write into the space takes up what an earlier run of it left there: one that stopped before the member's
// tenant stored the version (`boundEventSyncRecord.ts`). Runs in the space's transaction, under the locks of the change.
import { listDaysElsewhere } from "../eventDaysElsewhereStore.js";
import type { PoolClient } from "pg";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { getSystemTimezone } from "../../systemSettings.js";
import type { DatabaseRow } from "../../types.js";
import type { SpaceEventBinding } from "../calendarBindingStore.js";
import { dayBaseOf, fieldsOfDayBase } from "./boundEventDay.js";
import {
  baseOfUnjoined,
  stateOf,
  type BoundBinding,
  type BoundChange,
  type BoundChangeOptions,
  type BoundSpaceOutcome,
} from "./boundEventSync.js";
import { pendingPushTo } from "./boundEventDayItems.js";
import { fingerprintOf, resumedState, syncTagOf, type RecordScope, type SyncRecord } from "./boundEventSyncRecord.js";
import { getSyncRecordByTag, writeSyncRecord } from "./boundEventSyncRecordStore.js";
import type { ReplacedNotice } from "./boundEventOverwritten.js";
import { lastFieldsOf } from "./boundEventPatch.js";
import type { BoundRemoteEvent } from "./calendarSyncStore.js";
import { baseFieldsOf, comparedFields } from "./remoteEventPatch.js";

/** The Event's active source of truth, and the binding a change is written for as the transaction holds it. */
export interface BoundWriter {
  events: DatabaseRow;
  source: SpaceEventBinding | null;
  current: SpaceEventBinding;
  isSource: boolean;
  mayWrite: boolean;
  /** Whether the version has nothing that a push which ended has not met, so it wakes none. */
  wakesNoPush: boolean;
}

/** A change whose earlier run wrote the space and stopped, by the record it left. */
interface ResumedChange {
  /** The change as the next one after that run: with the state it would have stored. */
  change: BoundChange;
  record: SyncRecord;
  /** The provider has what that run wrote, so there is nothing left to write. */
  isSame: boolean;
}

/**
 * The change as it follows on the version that a stopped run wrote into the space, `null` when there is no open record. An
 * exception that this run created or joined is a change of its item, and one that it found gone and that is there again
 * is a new one.
 */
export async function resumeChange(
  client: PoolClient,
  change: BoundChange,
  { events, current, isSource }: BoundWriter,
  { ownDay = null, ownSeries = null }: BoundChangeOptions,
): Promise<ResumedChange | null> {
  const { binding, row } = change.live;
  const state = stateOf(change);
  if (state === undefined) return null;
  const record = await getSyncRecordByTag(client, current.id, syncTagOf(state));
  if (record === null) return null;
  const version = change.kind === "cancel" ? null : change.event;
  const series = change.kind === "create" ? row : ownSeries;
  if (record.isGone) {
    if (change.kind === "cancel") return { change, record, isSame: true };
    // The states of a series and its exceptions go together: with both gone since the pass read them, it has no record.
    if (series === null) return null;
    const live = { row: series, binding };
    return { change: { kind: "create", live, event: change.event }, record, isSame: false };
  }
  const scope = await recordScopeOf(client, events.id, binding);
  const item = await getItemById(client, events.id, record.eventItemId);
  const { spaceId } = binding;
  const resumed = resumedState(record, state, { version, item, scope, spaceId, ownDay, series });
  const live = { row: resumed.state, binding };
  // A day that the copy brought while it followed is still to be settled once it is the source.
  const isSame = resumed.isSame && !(isSource && dayBaseOf(resumed.state) !== null);
  if (change.kind === "cancel") return { change: { ...change, live }, record, isSame };
  const isPairedSeries =
    change.kind === "create" ? row.baseSnapshot.pairedCopy !== undefined : (change.isPairedSeries ?? false);
  return { change: { kind: "update", live, event: change.event, isPairedSeries }, record, isSame };
}

/**
 * What the values of a record are compared in, as the space is now. A master is its own series here: without a zone at the
 * provider it keeps the one its item has.
 */
export async function recordScopeOf(
  client: PoolClient,
  eventsDatabaseId: string,
  { masterEventId, privateDetails }: Pick<BoundBinding, "masterEventId" | "privateDetails">,
): Promise<RecordScope> {
  const master = await getItemById(client, eventsDatabaseId, masterEventId);
  return {
    series: master?.properties ?? {},
    spaceZone: await getSystemTimezone(client),
    privateDetails,
    daysElsewhere: await listDaysElsewhere(client, masterEventId),
  };
}

/** The values that the run which wrote `record` replaced and still has to tell. */
export function replacedByRecord({ eventItemId, replaced }: SyncRecord, change: BoundChange): ReplacedNotice[] {
  if (replaced === null) return [];
  const name = change.kind === "cancel" ? lastFieldsOf(change.live.row).name : change.event.fields.name;
  return [{ eventItemId, name, values: replaced }];
}

/** What the push of the change takes from the item, as a notice of the outcome. */
export function replacedByPush(
  { replaces = [] }: BoundChangeOptions,
  outcome: BoundSpaceOutcome,
  change: BoundChange,
): ReplacedNotice[] {
  if (replaces.length === 0 || outcome.kind !== "applied" || outcome.spaceEventId === null) return [];
  const name = change.kind === "cancel" ? null : change.event.fields.name;
  return [{ eventItemId: outcome.spaceEventId, name, values: replaces }];
}

export function withReplaced(outcome: BoundSpaceOutcome, more: ReplacedNotice[]): BoundSpaceOutcome {
  if (outcome.kind !== "applied" || more.length === 0) return outcome;
  return { ...outcome, replaced: [...(outcome.replaced ?? []), ...more] };
}

/** What a run answers that finds the space as the one before it left it. */
export async function repeatedOutcome(
  client: PoolClient,
  change: BoundChange,
  { change: resumed, record }: ResumedChange,
  { source, isSource }: BoundWriter,
): Promise<BoundSpaceOutcome> {
  const { eventItemId, isGone, isNoticeDue } = record;
  const applied = {
    kind: "applied",
    spaceEventId: eventItemId,
    resumed: { change: resumed, isNoticeDue },
    replaced: replacedByRecord(record, resumed),
  } as const satisfies BoundSpaceOutcome;
  if (!isSource) return { ...applied, follows: "stored" };
  // A push of the item waits for the state that names it, or for the end of that.
  const isWaiting = change.kind !== "update" && (await pendingPushTo(client, source, eventItemId)) !== null;
  return {
    ...applied,
    ...(isWaiting ? { resumePush: true } : {}),
    ...(isGone && change.kind === "cancel" && change.isReset ? { reset: "earlier" } : {}),
  };
}

/** The values the outcome has to tell of the item, `null` for none. */
function replacedOf({ replaced = [] }: Extract<BoundSpaceOutcome, { kind: "applied" }>, eventItemId: string) {
  const values = replaced.filter((notice) => notice.eventItemId === eventItemId).flatMap((notice) => notice.values);
  // A repeated push takes what its earlier run recorded already.
  const unique = [...new Map(values.map((value) => [JSON.stringify(value), value])).values()];
  return unique.length === 0 ? null : unique;
}

/** What the version is compared with to tell what a copy that follows brought; `null` for the source, which settles all. */
function broughtSince(
  change: Exclude<BoundChange, { kind: "cancel" }>,
  { follows }: Pick<Extract<BoundSpaceOutcome, { kind: "applied" }>, "follows">,
  { ownDay = null }: BoundChangeOptions,
  open: SyncRecord | null,
): Parameters<typeof fingerprintOf>[3] {
  if (follows === undefined) return null;
  const earlier = open?.wasSource === false ? open.fingerprint : {};
  const former =
    change.kind === "create"
      ? fieldsOfDayBase(baseOfUnjoined(change, ownDay))
      : baseFieldsOf(comparedFields(change.live.row.baseSnapshot, change.event, {}, true));
  return { former, earlier };
}

/**
 * Writes the record of an applied change, for a run that stops before the member's tenant stores the version: that of the
 * source also when it took nothing, for the day is settled, and of a copy that follows only what it brought. None of an
 * exception that is held back or left to a merge, or of a version whose item is in the trash: the space has nothing of it.
 * `state` is the one the version is stored with, and `open` the record of an earlier run that this one goes on from.
 */
export async function recordChange(
  client: PoolClient,
  change: BoundChange,
  outcome: BoundSpaceOutcome,
  { events, current, isSource, mayWrite }: BoundWriter,
  { state, open, ...options }: BoundChangeOptions & { state: BoundRemoteEvent | undefined; open: SyncRecord | null },
): Promise<void> {
  if (outcome.kind !== "applied" || outcome.spaceEventId === null || !mayWrite || state === undefined) return;
  if (outcome.heldBack === true || outcome.mergeBase !== undefined || outcome.left !== undefined) return;
  const { binding, row } = change.live;
  const isJoined = change.kind === "create" || row.spaceTenantId === binding.spaceId;
  if (!isJoined || (outcome.follows !== undefined && outcome.follows !== "brought")) return;
  const isGone = change.kind === "cancel";
  if (!isGone && (await getItemById(client, events.id, outcome.spaceEventId))?.deletedAt !== null) return;
  const scope = await recordScopeOf(client, events.id, binding);
  await writeSyncRecord(client, {
    eventItemId: outcome.spaceEventId,
    bindingId: current.id,
    tag: syncTagOf(state),
    fingerprint: isGone ? {} : fingerprintOf(state, change.event, scope, broughtSince(change, outcome, options, open)),
    isGone,
    wasSource: isSource,
    isNoticeDue:
      (options.takesWaiting === true && outcome.reset !== "earlier") ||
      outcome.keptInSpace === true ||
      open?.isNoticeDue === true,
    replaced: replacedOf(outcome, outcome.spaceEventId),
  });
}
