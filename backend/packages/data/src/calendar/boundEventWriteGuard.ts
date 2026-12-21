// Who may change a space Event bound to a member's account calendar Event (`calendarBinding.ts`). The member whose
// calendar is the Event's source of truth (its active `sourceOfTruth` binding; observers and attendees have no say) may
// always; another owner or editor may only while that member's switch "write
// members' changes to my calendar" is on, since their change is then written through the member's account. Otherwise
// the write answers 403 `calendar_binding_read_only` before anything is stored. What the guard watches is what reaches
// the provider: the Event's content keys (`GUARDED_BOUND_EVENT_KEYS`), its trash and restore, and the same of its
// occurrence items, which only a change or a trash makes differ from the series (the copy that a first look at an
// occurrence creates is unchanged). Personal values, the project edge and every other key pass. System writers pass:
// the calendar sync and the binding bring the provider's state, and a derived write follows a change that was checked.
// Moving the Event to another calendar (its `calendar` edge) is refused to the same writers: the member's calendar is
// the Event's home.
//
// The binding is read without a lock first (most writes are to Events with no binding), and for a writer other
// than the member again under `FOR SHARE` after the member's membership row, the order the sync of a bound Event takes
// them in, so the switch and the binding cannot change between the check and the write's commit. The pre-lock hooks
// take those two locks before the write locks the Event's row, so a writer of a bound Event orders its locks like the
// sync does.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { currentActingUserId, currentTenantScope } from "@alldots/shared";
import type {
  ItemDeleteHook,
  ItemDeletePreLockHook,
  ItemRestoreHook,
  ItemRestorePreLockHook,
  ItemUpdateHook,
  ItemUpdatePreLockHook,
  RelationEdgeDeleteHook,
  RelationEdgeWriteHook,
} from "../chokePoint/hooks.js";
import type { WriterKind } from "../chokePoint/writerKind.js";
import { ForbiddenError } from "../errors.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getCalendarWriteThrough } from "../tenancy/membershipsStore.js";
import type { DatabaseRow } from "../types.js";
import { edgeCalendarId } from "./accountCalendarWriteGuard.js";
import { getSourceOfTruthBinding, type SpaceEventBinding } from "./calendarBindingStore.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import { EVENT_RECURRENCE_PROPERTY_KEY } from "./eventRecurrenceRule.js";

const CALENDAR_BINDING_READ_ONLY_CODE = "calendar_binding_read_only";

/** The Event keys a provider stores that the member's calendar holds in the space too; `alertMinutes` is personal. */
export const GUARDED_BOUND_EVENT_KEYS = [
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

/** Throws unless `writerKind` may change the Event bound under `masterId`; see the file comment. */
async function assertBoundEventWritable(client: PoolClient, masterId: string, writerKind: WriterKind): Promise<void> {
  if (writerKind === "system") return;
  if ((await lockBoundSwitch(client, masterId)) !== false) return;
  throw new ForbiddenError(
    "The event follows its member's calendar; its changes are not written through to it",
    { eventId: masterId },
    CALENDAR_BINDING_READ_ONLY_CODE,
  );
}

/** The series an occurrence item belongs to, else the item itself, read before the item's row is locked. */
async function boundMasterIdOfStored(client: PoolClient, itemId: string): Promise<string> {
  const { rows } = await client.query<{ series_id: string | null }>(
    "SELECT properties->>$2 AS series_id FROM items WHERE id = $1",
    [itemId, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return rows[0]?.series_id ?? itemId;
}

async function lockBoundSwitchOfStored(client: PoolClient, itemId: string): Promise<void> {
  await lockBoundSwitch(client, await boundMasterIdOfStored(client, itemId));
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
  await assertBoundEventWritable(client, boundMasterIdOf(item), writerKind);
};

export const boundEventRestoreGuard: ItemRestoreHook = async ({ client, database, item, writerKind }) => {
  if (!isEventsDatabase(database)) return;
  await assertBoundEventWritable(client, boundMasterIdOf(item), writerKind);
};

// The membership and binding locks are taken before the Event's row, the order the bound Event's sync takes them in.
export const boundEventUpdatePreLockHook: ItemUpdatePreLockHook = async ({ client, database, itemId, patch }) => {
  if (!isEventsDatabase(database) || !GUARDED_BOUND_EVENT_KEYS.some((key) => Object.hasOwn(patch, key))) return;
  await lockBoundSwitchOfStored(client, itemId);
};

export const boundEventDeletePreLockHook: ItemDeletePreLockHook = async ({ client, database, itemId }) => {
  if (!isEventsDatabase(database)) return;
  await lockBoundSwitchOfStored(client, itemId);
};

export const boundEventRestorePreLockHook: ItemRestorePreLockHook = async ({ client, database, itemId }) => {
  if (!isEventsDatabase(database)) return;
  await lockBoundSwitchOfStored(client, itemId);
};

async function assertCalendarEdgeWritable(
  client: PoolClient,
  edgeContext: Parameters<typeof edgeCalendarId>[1],
  callerItemId: string,
  targetItemId: string,
  writerKind: WriterKind,
): Promise<void> {
  if (writerKind === "system") return;
  const calendarId = await edgeCalendarId(client, edgeContext, callerItemId, targetItemId);
  if (calendarId === null) return;
  const eventId = calendarId === targetItemId ? callerItemId : targetItemId;
  await assertBoundEventWritable(client, await boundMasterIdOfStored(client, eventId), writerKind);
}

export const boundEventEdgeWriteHook: RelationEdgeWriteHook = async ({
  client,
  edgeContext,
  callerItemId,
  targetItemId,
  writer,
}) => assertCalendarEdgeWritable(client, edgeContext, callerItemId, targetItemId, writer.writerKind);

export const boundEventEdgeDeleteHook: RelationEdgeDeleteHook = async ({
  client,
  edgeContext,
  callerItemId,
  targetItemId,
  writer,
}) => assertCalendarEdgeWritable(client, edgeContext, callerItemId, targetItemId, writer.writerKind);
