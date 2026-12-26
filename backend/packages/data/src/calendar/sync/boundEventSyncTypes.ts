// What a change of a bound event that a sync or a push brings is given and answers (`boundEventSync.ts`).
import type { EventCalendarFacts } from "../eventCalendarFactsStore.js";
import type { PoolClient } from "pg";
import type { DatabaseRow, ItemRow } from "../../types.js";
import type { SpaceEventBinding } from "../calendarBindingStore.js";
import type { RemoteEventFields } from "./adapter.js";
import type { DayBase, ReplacedValue } from "./boundEventDay.js";
import type { OverwrittenChange, PushedSpaceEvent, ReplacedNotice } from "./boundEventOverwritten.js";
import type { BoundBinding, BoundChange } from "./boundEventSync.js";
import type { BoundRemoteEvent } from "./calendarSyncStore.js";
import type { DeletionDecision } from "./heldDeletions.js";
import type { LeftVersion } from "./remoteEventPatch.js";

/**
 * `ended`: the binding is not active any more, or its member is no member of the space, so nothing was written.
 * `held`: the source's copy of a series master or single Event is gone and it is not known yet whether the member
 * cancelled the event (`decideDeletion`), so nothing was written.
 * `pendingPush`: a member's change of the Event waits for its push to the calendar the provider's change came from, so
 * nothing was written; the stored state must stay, for the push to meet the provider's version and merge. With `stopped`
 * an earlier run made an item of the new exception, which `state` names: that takes the place of the stored one.
 * `storedAnew`: a push stored a version of its own since the change was read, which may be the newer one, so nothing was
 * written.
 * `applied`: the provider's answer may be stored; `spaceEventId` is the space Event the state of an exception names,
 * `null` when it names the member's own tenant: the series is gone from the space or, with `heldBack`, the exception is
 * held back. With `resumePush` the exception met an occurrence
 * that has a push waiting: `resumeExceptionPush` follows once the exception's state is stored. `mergeBase` is what the
 * occurrence was before the member's change that push carries; the state is stored with it instead of the exception's
 * fields and without an ETag, so that the push reads the exception and merges it with the change. `reset`: the
 * exception's item is a plain occurrence of the series again, by this change with no push state (`done`), or since an
 * `earlier` one, with what a member changed after that. `lost` are the cancelled Events whose change was waiting for its
 * push: the caller tells the member before it deletes their states, and the push queued for each does when it does not
 * get there. After a move to the member's other copy they are the Events that lost their change with it, and
 * `overwritten` those that got that copy's value instead of theirs or kept one that the member had changed there, which
 * the caller tells too; `movedTo` is the calendar of that copy. `follows` is set for a change of a copy that is not the Event's source: whether it was
 * `brought` into the space or only `stored`; `isSecondCopy` when that copy was paired beside the member's own source.
 * `namedBeside` says, of an exception whose state comes to name an item, whether that has only its series' content or
 * content of its own (`DayBase`). `comparedDays` are the exceptions of the member's other copy, by remote id, whose days a
 * move compared, so that their states keep no base (`withDayBase`), and `recordedIds` the events of that copy of which it
 * wrote a record (`SyncRecord`), whose states get another nonce. `resumed` is set when an earlier run had written the
 * space and stopped: the change with the state as that run would have stored it, and whether the member is still to be
 * told of a value it took.
 */
export type BoundSpaceOutcome =
  | { kind: "ended" }
  | { kind: "held" }
  /** `readsFirst`: that push had ended, so it reads the provider before it writes. */
  | {
      kind: "pendingPush";
      readsFirst?: true;
      stopped?: { state: BoundRemoteEvent; isNoticeDue: boolean; replaced: ReplacedNotice[] };
    }
  | { kind: "storedAnew" }
  | {
      kind: "applied";
      spaceEventId: string | null;
      heldBack?: true;
      resumePush?: true;
      /** The push that `resumePush` queues had ended, so it reads the provider before it writes. */
      readsFirst?: true;
      mergeBase?: RemoteEventFields;
      /** The space cannot take the version now: the state keeps it beside its merge base. */
      left?: LeftVersion;
      /** A version that was left changes a value the space chose since, which stays. */
      keptInSpace?: true;
      reset?: "done" | "earlier";
      lost?: PushedSpaceEvent[];
      overwritten?: OverwrittenChange[];
      /** The values of the space that the version replaced, which the caller tells once the state is stored. */
      replaced?: ReplacedNotice[];
      movedTo?: string;
      follows?: "brought" | "stored";
      isSecondCopy?: boolean;
      namedBeside?: "series" | "content";
      comparedDays?: string[];
      recordedIds?: string[];
      resumed?: { change: BoundChange; isNoticeDue: boolean };
    };

type AppliedChange = Extract<BoundSpaceOutcome, { kind: "applied" }>;

/** A move of the Event's source from one of the member's calendars to another. */
export interface CopyMove {
  events: DatabaseRow;
  /** The sync's view of `source`, as it was. */
  binding: BoundBinding;
  /** The binding that ended, as it was read. */
  source: SpaceEventBinding;
  successor: SpaceEventBinding;
}

/** A day of the source's copy that the space does not have as the member does, and what the provider has of it now. */
export interface NamedDay {
  events: DatabaseRow;
  change: Exclude<BoundChange, { kind: "create" }>;
  base: DayBase;
  source: SpaceEventBinding;
}

export type SourceVersionRead = (source: SpaceEventBinding, item: ItemRow) => Promise<RemoteEventFields | null>;

export interface BoundChangeOptions {
  /**
   * The provider's version the push of this revision merged: it is written although that change is still pending,
   * unless a newer one is.
   */
  mergeOfRevision?: number;
  /**
   * Whether a push stored another version of the event since the change was read. Asked while the space transaction holds
   * the Event's row with no change of it pending; it must read in a transaction of its own that waits for no lock.
   */
  isStoredAnew?: () => Promise<boolean>;
  /** The stored version of the source's copy of the item, `null` when it cannot be told (`readSourceVersion`). */
  sourceVersionOf?: SourceVersionRead | undefined;
  /**
   * What becomes of the Event whose source's copy is deleted while no other copy of the member's is bound to it, by the
   * Event's UID; without it the deletion is held. It must read in a transaction of its own that waits for no lock.
   */
  decideDeletion?: (eventUid: string | null) => Promise<DeletionDecision>;
  /**
   * Runs in the space's transaction after a deletion made the member's other copy the Event's source, before any item is
   * locked: writes what the member changed with the move and leaves the waiting changes to that copy's calendar.
   */
  carryMove?: (
    client: PoolClient,
    move: CopyMove,
  ) => Promise<Pick<AppliedChange, "lost" | "overwritten" | "comparedDays" | "recordedIds">>;
  /**
   * Runs instead of the change when it is of a day marked with its base (`withDayBase`) and the copy is the Event's source
   * by now, under the locks of the change and before any item is locked.
   */
  settleNamedDay?: (client: PoolClient, day: NamedDay) => Promise<BoundSpaceOutcome>;
  /** What the copy says of the meeting, a series with its days, for an Event it is the source of. */
  calendarFacts?: EventCalendarFacts | null;
  /** For a series: the days the calendar has an exception of, those the same pass brings included. */
  exceptionDays?: ReadonlySet<string>;
  /** For an exception: what the member's own series gives its day by now, `null` when that is not known. */
  ownDay?: RemoteEventFields | null;
  /** For an exception that has a state of its own: that of the member's series. */
  ownSeries?: BoundRemoteEvent | null;
  /** The values of the item that the push of this revision takes, which its member is told. */
  replaces?: ReplacedValue[];
  /** The change takes a value that waited for its push, which the caller tells the member once the state is stored. */
  takesWaiting?: boolean;
}
