// Who may change a space Event bound to a member's account calendar Event (`calendarBinding.ts`). The member whose
// calendar is the source of truth may always; another owner or editor may only while that member's switch "write
// members' changes to my calendar" is on, since their change is then written through the member's account. Otherwise
// the write answers 403 `calendar_binding_read_only` before anything is stored. What the guard watches is what reaches
// the provider: the Event's content keys (`GUARDED_BOUND_EVENT_KEYS`), its trash and restore, and the same of its
// occurrence items, which only a change or a trash makes differ from the series (the copy that a first look at an
// occurrence creates is unchanged). Personal values, the project edge and every other key pass. System writers pass:
// the calendar sync and the binding bring the provider's state, and a derived write follows a change that was checked.
//
// The binding is read without a lock first (most writes are to Events with no binding), and for a writer other
// than the member again under `FOR SHARE` after the member's membership row, the order the sync of a bound Event takes
// them in, so the switch and the binding cannot change between the check and the write's commit.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { currentActingUserId, currentTenantScope } from "@alldots/shared";
import type { ItemDeleteHook, ItemRestoreHook, ItemUpdateHook } from "../chokePoint/hooks.js";
import type { WriterKind } from "../chokePoint/writerKind.js";
import { ForbiddenError } from "../errors.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getCalendarWriteThrough } from "../tenancy/membershipsStore.js";
import type { DatabaseRow } from "../types.js";
import { getSpaceEventBinding, type SpaceEventBinding } from "./calendarBindingStore.js";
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

/** The active binding of the Event in the current space, `null` for any other Event and in a personal tenant. */
export async function readActiveBinding(client: PoolClient, masterId: string): Promise<ActiveSpaceEventBinding | null> {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") return null;
  const binding = await getSpaceEventBinding(client, scope.tenantId, masterId);
  return binding?.state === "active" && binding.userId !== null ? { ...binding, userId: binding.userId } : null;
}

/** Throws unless `writerKind` may change the Event bound under `masterId`; see the file comment. */
async function assertBoundEventWritable(client: PoolClient, masterId: string, writerKind: WriterKind): Promise<void> {
  const scope = currentTenantScope();
  if (writerKind === "system" || scope?.kind !== "tenant") return;
  const binding = await readActiveBinding(client, masterId);
  if (binding === null || currentActingUserId() === binding.userId) return;
  const writeThrough = await getCalendarWriteThrough(client, scope.tenantId, binding.userId, { lock: "share" });
  const locked = await getSpaceEventBinding(client, scope.tenantId, masterId, { lock: "share" });
  if (locked?.state !== "active" || writeThrough) return;
  throw new ForbiddenError(
    "The event follows its member's calendar; its changes are not written through to it",
    { eventId: masterId },
    CALENDAR_BINDING_READ_ONLY_CODE,
  );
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
