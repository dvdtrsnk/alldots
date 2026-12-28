// Who may change a space Event bound to a member's account calendar Event (`calendarBinding.ts`). The member whose
// calendar is the Event's source of truth (its active `sourceOfTruth` binding; observers and attendees have no say) may
// always; another owner or editor may only while that member's switch "write
// members' changes to my calendar" is on, since their change is then written through the member's account. Otherwise
// the write answers 403 `calendar_binding_read_only` before anything is stored. What the guard watches is what reaches
// the provider and the end of a repeat: the Event's content keys (`GUARDED_BOUND_EVENT_KEYS`), its trash and restore,
// and the same of its occurrence items, which only a change or a trash makes differ from the series (the copy that a
// first look at an occurrence creates is unchanged). Personal values, the project edge and every other key pass. System
// writers pass: the calendar sync and the binding bring the provider's state, and a derived write follows a change that
// was checked. Moving the Event to another calendar (its `calendar` edge) is refused to the same writers: the member's
// calendar is the Event's home. An agent's trash of the Event and delete of the edge wait for an approval, so the
// approval guards refuse them by the same decision before a request is stored.
//
// The binding is read without a lock first (most writes are to Events with no binding), and for a writer other
// than the member again under `FOR SHARE` after the member's membership row, the order the sync of a bound Event takes
// them in, so the switch and the binding cannot change between the check and the write's commit. The pre-lock hooks
// take those two locks before the write locks the Event's row, so a writer of a bound Event orders its locks like the
// sync does.
//
// An Event with a locked row in `event_calendar_facts` follows another rule, to which the switch adds nothing: only a
// member whose own calendar has the Event with the right to change it may (`getWritersBinding`), else the answer is
// 403 `calendar_event_locked` with the lock as `reason`. Their change goes out through their own calendar, so the
// pre-lock hook makes their binding the `sourceOfTruth` first. A locked Event without a source can still be trashed
// and restored by the space's owner.
//
// A meeting whose guests were invited by mail (`event_calendar_facts.invited_by`) lies in no calendar: only the member
// whose mailbox invited them changes its calendar fields, trashes and restores it, and no binding opens it.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { z } from "zod";
import { currentActingUserId, currentTenantScope } from "@alldots/shared";
import type {
  ItemDeleteApprovalRefusal,
  ItemDeleteApprovalGuard,
  ItemDeleteHook,
  ItemDeletePreLockHook,
  ItemRestoreHook,
  ItemRestorePreLockHook,
  ItemUpdateHook,
  ItemUpdatePreLockHook,
  RelationEdgeDeleteApprovalGuard,
  RelationEdgeDeleteHook,
  RelationEdgeWriteHook,
} from "../chokePoint/hooks.js";
import type { WriterKind } from "../chokePoint/writerKind.js";
import { ConflictError, ForbiddenError } from "../errors.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getActiveSpaceMembership, getCalendarWriteThrough } from "../tenancy/membershipsStore.js";
import type { DatabaseRow } from "../types.js";
import { accountCalendarEventDeleteApprovalGuard, edgeCalendarId } from "./accountCalendarWriteGuard.js";
import {
  getEventSource,
  BINDING_ROLES,
  getSourceOfTruthBinding,
  handOverToWriter,
  lockSourceRows,
  type BindingRole,
  type SpaceEventBinding,
} from "./calendarBindingStore.js";
import {
  getEventCalendarFacts,
  getMailFacts,
  listMailGuestPersonIds,
  type CalendarLock,
} from "./eventCalendarFactsStore.js";
import { ALLOWS_CHANGE_SQL } from "./calendarLockRead.js";
import { assertSpaceScope, outsideSpaceScope } from "./calendarSpaceScope.js";
import { resolveParticipantEdgeEnds } from "./eventParticipantEdgeHook.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import { EVENT_RECURRENCE_END_PROPERTY_KEY, EVENT_RECURRENCE_PROPERTY_KEY } from "./eventRecurrenceRule.js";
import { hasWaitingBoundAttendeesChange } from "./sync/boundAttendeesChangeQueue.js";
import { hasPendingBoundEventPush } from "./sync/boundEventPushStore.js";

const writersBindingRow = z.object({ id: z.uuid(), role: z.enum(BINDING_ROLES), calendar_item_id: z.uuid() });

const CALENDAR_BINDING_READ_ONLY_CODE = "calendar_binding_read_only";
const CALENDAR_EVENT_LOCKED_CODE = "calendar_event_locked";

/** The Event keys a provider stores that the member's calendar holds in the space too; `alertMinutes` is personal. */
export const PUSHED_BOUND_EVENT_KEYS = [
  "name",
  "date",
  "endDate",
  "timeFrom",
  "timeTo",
  "place",
  "description",
  "url",
  EVENT_RECURRENCE_PROPERTY_KEY,
] as const;

/** What the guard watches: also the end of a repeat, which ends the series for every member and reaches no provider. */
const GUARDED_BOUND_EVENT_KEYS = [...PUSHED_BOUND_EVENT_KEYS, EVENT_RECURRENCE_END_PROPERTY_KEY] as const;

export function isEventsDatabase(database: DatabaseRow): boolean {
  return database.system && database.ownerModuleId === EVENTS_MODULE_ID;
}

/** The series master an Event's binding is keyed by: the series of an occurrence item, else the Event itself. */
export function boundMasterIdOf(item: { id: string; properties: Record<string, unknown> }): string {
  const seriesId = item.properties[EVENT_SERIES_ID_PROPERTY_KEY];
  return typeof seriesId === "string" ? seriesId : item.id;
}

export type ActiveSpaceEventBinding = SpaceEventBinding & { userId: string };

/** The active `sourceOfTruth` binding of the Event in the current space, `null` for any other Event and in a personal tenant. */
export async function readActiveBinding(client: PoolClient, masterId: string): Promise<ActiveSpaceEventBinding | null> {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") return null;
  const binding = await getSourceOfTruthBinding(client, scope.tenantId, masterId);
  return binding?.userId != null ? { ...binding, userId: binding.userId } : null;
}

/**
 * For a writer other than the binding's member, locks the member's membership row and then the binding `FOR SHARE`
 * and answers whether the member's switch is on; `null` when no such lock is needed (no active binding, or the
 * member writes).
 */
async function lockBoundSwitch(client: PoolClient, masterId: string): Promise<boolean | null> {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") return null;
  const binding = await readActiveBinding(client, masterId);
  if (binding === null || currentActingUserId() === binding.userId) return null;
  const writeThrough = await getCalendarWriteThrough(client, scope.tenantId, binding.userId, { lock: "share" });
  const locked = await getSourceOfTruthBinding(client, scope.tenantId, masterId, { lock: "share" });
  return locked?.id === binding.id ? writeThrough : null;
}

interface EventLock {
  lock: CalendarLock;
  /** The user whose mailbox invited the guests, `null` for a meeting a calendar decides about. */
  invitedBy: string | null;
}

async function readCalendarLock(client: PoolClient, masterId: string): Promise<EventLock | null> {
  const scope = currentTenantScope();
  // Only work outside the strict scope mode has no scope. A personal tenant holds no facts, so its Events read as open,
  // and a system scope sees the rows of no space to decide on.
  if (scope === undefined) return null;
  if (scope.kind !== "tenant") throw outsideSpaceScope();
  const lock = (await getEventCalendarFacts(client, scope.tenantId, masterId))?.lock ?? null;
  return lock === null ? null : { lock, invitedBy: (await getMailFacts(client, masterId)).invitedBy };
}

/**
 * The member's oldest binding through which they may change the Event, their `sourceOfTruth` first (`ALLOWS_CHANGE_SQL`);
 * `null` when they have none, and for a viewer or nobody of the space. With `lock`, their membership is held
 * `FOR SHARE`, then the Event's source rows `FOR UPDATE`.
 */
export async function getWritersBinding(
  client: PoolClient,
  spaceId: string,
  eventId: string,
  userId: string,
  options: { lock?: boolean } = {},
): Promise<{ id: string; role: BindingRole; calendarItemId: string } | null> {
  assertSpaceScope(spaceId);
  const membership = await getActiveSpaceMembership(client, spaceId, userId, options.lock ? { lock: "share" } : {});
  if (membership === null || membership.role === "viewer") return null;
  if (options.lock) await lockSourceRows(client, spaceId, [eventId]);
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT b.id, b.role, b.calendar_item_id FROM space_event_bindings b
       LEFT JOIN event_calendar_facts f ON f.tenant_id = b.tenant_id AND f.event_id = b.event_id
      WHERE b.tenant_id = $1 AND b.event_id = $2 AND b.user_id = $3 AND ${ALLOWS_CHANGE_SQL}
      ORDER BY (b.role <> 'sourceOfTruth'), b.created_at, b.id
      LIMIT 1`,
    [spaceId, eventId, userId],
  );
  if (rows[0] === undefined) return null;
  const row = writersBindingRow.parse(rows[0]);
  return { id: row.id, role: row.role, calendarItemId: row.calendar_item_id };
}

/** `getWritersBinding` of the acting member under its locks; `null` without one. */
async function lockWritersBinding(client: PoolClient, spaceId: string, masterId: string): Promise<string | null> {
  const userId = currentActingUserId();
  if (userId == null) return null;
  return (await getWritersBinding(client, spaceId, masterId, userId, { lock: true }))?.id ?? null;
}

/**
 * Makes `bindingId`, a binding of the acting member that `getWritersBinding` answered under its locks, the source of the
 * Event, so that a change goes out through their calendar. Refused while a push or a change of guests waits, which the
 * former source still has to send.
 */
export async function takeSourceForWriter(
  client: PoolClient,
  spaceId: string,
  masterId: string,
  bindingId: string,
): Promise<void> {
  const source = await getEventSource(client, spaceId, masterId);
  if (source?.id === bindingId) return;
  if ((await hasPendingBoundEventPush(client, masterId)) || (await hasWaitingBoundAttendeesChange(client, masterId))) {
    throw new ConflictError(
      "A change of the event is still on its way to its calendar",
      { eventId: masterId },
      "conflict",
    );
  }
  await handOverToWriter(client, spaceId, masterId, bindingId);
}

/** Whether the acting user is the one who invited the guests and may still write; their membership is held. */
async function isActingInviter(client: PoolClient, spaceId: string, invitedBy: string): Promise<boolean> {
  if (currentActingUserId() !== invitedBy) return false;
  const membership = await getActiveSpaceMembership(client, spaceId, invitedBy, { lock: "share" });
  return membership !== null && membership.role !== "viewer";
}

/** Why the acting member may not change the locked Event, or `null`; `trashes` for a trash or restore of the Event. */
async function readLockRefusal(
  client: PoolClient,
  masterId: string,
  { lock, invitedBy }: EventLock,
  trashes: boolean,
): Promise<ItemDeleteApprovalRefusal | null> {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") return null;
  if (invitedBy !== null) {
    if (await isActingInviter(client, scope.tenantId, invitedBy)) return null;
  } else {
    if ((await lockWritersBinding(client, scope.tenantId, masterId)) !== null) return null;
    if (
      trashes &&
      scope.member?.role === "owner" &&
      (await getEventSource(client, scope.tenantId, masterId)) === null
    ) {
      return null;
    }
  }
  return {
    message: "The event's calendar decides about this; only someone who may change it there can",
    code: CALENDAR_EVENT_LOCKED_CODE,
    details: { reason: lock },
  };
}

/** Why `writerKind` may not change the Event bound under `masterId`, or `null` when it may; see the file comment. */
async function readBindingRefusal(
  client: PoolClient,
  masterId: string,
  writerKind: WriterKind,
  { trashes = false }: { trashes?: boolean } = {},
): Promise<ItemDeleteApprovalRefusal | null> {
  if (writerKind === "system") return null;
  const lock = await readCalendarLock(client, masterId);
  if (lock !== null) return readLockRefusal(client, masterId, lock, trashes);
  if ((await lockBoundSwitch(client, masterId)) !== false) return null;
  return {
    message: "The event follows its member's calendar; its changes are not written through to it",
    code: CALENDAR_BINDING_READ_ONLY_CODE,
  };
}

/** Throws the refusal of `readBindingRefusal`. */
export async function assertBoundEventWritable(
  client: PoolClient,
  masterId: string,
  writerKind: WriterKind,
  options: { trashes?: boolean } = {},
): Promise<void> {
  const refusal = await readBindingRefusal(client, masterId, writerKind, options);
  if (refusal !== null) {
    throw new ForbiddenError(refusal.message, { ...refusal.details, eventId: masterId }, refusal.code);
  }
}

/** The series an occurrence item belongs to, else the item itself, read before the item's row is locked. */
async function boundMasterIdOfStored(client: PoolClient, itemId: string): Promise<string> {
  const { rows } = await client.query<{ series_id: string | null }>(
    "SELECT properties->>$2 AS series_id FROM items WHERE id = $1",
    [itemId, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return rows[0]?.series_id ?? itemId;
}

/**
 * Before a write locks the Event's row: takes the locks the guard reads under, and for a locked Event makes the
 * writer's own binding the source (`takeSourceForWriter`).
 */
async function prepareBoundWrite(
  client: PoolClient,
  itemId: string,
  writerKind: WriterKind | undefined,
): Promise<void> {
  const masterId = await boundMasterIdOfStored(client, itemId);
  const scope = currentTenantScope();
  // A caller with no write of its own, the sync among them, takes over no source.
  const locked =
    scope?.kind !== "tenant" || writerKind === undefined || writerKind === "system"
      ? null
      : await readCalendarLock(client, masterId);
  if (scope?.kind !== "tenant" || locked === null) {
    await lockBoundSwitch(client, masterId);
    return;
  }
  if (locked.invitedBy !== null) {
    await isActingInviter(client, scope.tenantId, locked.invitedBy);
    return;
  }
  const bindingId = await lockWritersBinding(client, scope.tenantId, masterId);
  if (bindingId !== null) await takeSourceForWriter(client, scope.tenantId, masterId, bindingId);
}

function changesGuardedKey(
  patch: Record<string, unknown>,
  previous: Readonly<Record<string, unknown>> | undefined,
  next: Record<string, unknown>,
): boolean {
  return GUARDED_BOUND_EVENT_KEYS.some(
    (key) =>
      Object.hasOwn(patch, key) &&
      (previous === undefined || !isDeepStrictEqual(previous[key] ?? null, next[key] ?? null)),
  );
}

export const boundEventUpdateGuard: ItemUpdateHook = async ({
  client,
  database,
  item,
  propertiesPatch,
  previous,
  writer,
}) => {
  if (!isEventsDatabase(database) || !changesGuardedKey(propertiesPatch, previous, item.properties)) return;
  await assertBoundEventWritable(client, boundMasterIdOf(item), writer.writerKind);
};

export const boundEventDeleteGuard: ItemDeleteHook = async ({ client, database, item, writerKind }) => {
  if (!isEventsDatabase(database)) return;
  await assertBoundEventWritable(client, boundMasterIdOf(item), writerKind, {
    trashes: boundMasterIdOf(item) === item.id,
  });
};

export const boundEventRestoreGuard: ItemRestoreHook = async ({ client, database, item, writerKind }) => {
  if (!isEventsDatabase(database)) return;
  await assertBoundEventWritable(client, boundMasterIdOf(item), writerKind, {
    trashes: boundMasterIdOf(item) === item.id,
  });
};

/** The guarded keys the patch gives the item another value of than it holds; a missing value and `""` are the same. */
async function listChangedGuardedKeys(
  client: PoolClient,
  itemId: string,
  patch: Record<string, unknown>,
): Promise<string[]> {
  const keys = GUARDED_BOUND_EVENT_KEYS.filter((key) => Object.hasOwn(patch, key));
  if (keys.length === 0) return [];
  const { rows } = await client.query<{ properties: Record<string, unknown> }>(
    "SELECT properties FROM items WHERE id = $1",
    [itemId],
  );
  const valueOf = (value: unknown) => (value === "" ? null : (value ?? null));
  return keys.filter((key) => !isDeepStrictEqual(valueOf(patch[key]), valueOf(rows[0]?.properties[key])));
}

// The membership and binding locks are taken before the Event's row, the order the bound Event's sync takes them in.
export const boundEventUpdatePreLockHook: ItemUpdatePreLockHook = async ({
  client,
  database,
  itemId,
  patch,
  writerKind,
}) => {
  if (!isEventsDatabase(database)) return;
  // A save that repeats what the Event holds moves no source.
  if (!GUARDED_BOUND_EVENT_KEYS.some((key) => key in patch)) return;
  const ownWrite = writerKind !== undefined && writerKind !== "system";
  if (ownWrite && (await listChangedGuardedKeys(client, itemId, patch)).length === 0) return;
  await prepareBoundWrite(client, itemId, writerKind);
};

export const boundEventDeletePreLockHook: ItemDeletePreLockHook = async ({ client, database, itemId, writerKind }) => {
  if (!isEventsDatabase(database)) return;
  await prepareBoundWrite(client, itemId, writerKind);
};

export const boundEventRestorePreLockHook: ItemRestorePreLockHook = async ({
  client,
  database,
  itemId,
  writerKind,
}) => {
  if (!isEventsDatabase(database)) return;
  await prepareBoundWrite(client, itemId, writerKind);
};

/**
 * The one `item.delete` approval guard of the Events: the read-only account calendar's refusal, then the binding's, the
 * order of their delete hooks.
 */
export const eventDeleteApprovalGuard: ItemDeleteApprovalGuard = async (context) =>
  (await accountCalendarEventDeleteApprovalGuard(context)) ??
  (await readBindingRefusal(context.client, boundMasterIdOf(context.item), "agent", {
    trashes: boundMasterIdOf(context.item) === context.item.id,
  }));

/** The series master or single Event at the Event's end of an `Events.calendar` edge; `null` for any other relation. */
async function boundMasterIdOfEdge(
  client: PoolClient,
  edgeContext: Parameters<typeof edgeCalendarId>[1],
  callerItemId: string,
  targetItemId: string,
): Promise<string | null> {
  const calendarId = await edgeCalendarId(client, edgeContext, callerItemId, targetItemId);
  if (calendarId === null) return null;
  return boundMasterIdOfStored(client, calendarId === targetItemId ? callerItemId : targetItemId);
}

async function assertCalendarEdgeWritable(
  client: PoolClient,
  edgeContext: Parameters<typeof edgeCalendarId>[1],
  callerItemId: string,
  targetItemId: string,
  writerKind: WriterKind,
): Promise<void> {
  if (writerKind === "system") return;
  const masterId = await boundMasterIdOfEdge(client, edgeContext, callerItemId, targetItemId);
  if (masterId !== null) await assertBoundEventWritable(client, masterId, writerKind);
}

export const boundEventEdgeWriteHook: RelationEdgeWriteHook = async ({
  client,
  edgeContext,
  callerItemId,
  targetItemId,
  writer,
}) => assertCalendarEdgeWritable(client, edgeContext, callerItemId, targetItemId, writer.writerKind);

/** A guest of a meeting invited by mail is unlinked only by somebody who may change the meeting. */
async function assertGuestEdgeRemovable(
  client: PoolClient,
  edgeContext: Parameters<typeof edgeCalendarId>[1],
  callerItemId: string,
  targetItemId: string,
  writerKind: WriterKind,
): Promise<void> {
  if (writerKind === "system" || currentTenantScope()?.kind !== "tenant") return;
  const ends = await resolveParticipantEdgeEnds(client, edgeContext, callerItemId, targetItemId);
  if (ends === null) return;
  const masterId = await boundMasterIdOfStored(client, ends.eventId);
  if ((await listMailGuestPersonIds(client, masterId)).has(ends.personId)) {
    await assertBoundEventWritable(client, masterId, writerKind);
  }
}

export const boundEventEdgeDeleteHook: RelationEdgeDeleteHook = async ({
  client,
  edgeContext,
  callerItemId,
  targetItemId,
  writer,
}) => {
  await assertCalendarEdgeWritable(client, edgeContext, callerItemId, targetItemId, writer.writerKind);
  await assertGuestEdgeRemovable(client, edgeContext, callerItemId, targetItemId, writer.writerKind);
};

export const boundEventEdgeDeleteApprovalGuard: RelationEdgeDeleteApprovalGuard = async ({
  client,
  edgeContext,
  callerItemId,
  targetItemId,
}) => {
  const masterId = await boundMasterIdOfEdge(client, edgeContext, callerItemId, targetItemId);
  return masterId === null ? null : readBindingRefusal(client, masterId, "agent");
};
