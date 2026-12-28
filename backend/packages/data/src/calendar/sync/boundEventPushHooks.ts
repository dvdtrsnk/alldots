// Records a change of a space Event bound to a member's account calendar Event, by any writer but the calendar sync
// and the binding, as the state the member's provider should reach, in the transaction of the change, and queues the
// push (`boundEventPushJob.ts`). The intent names the source of truth binding the change was made under, which is the only
// one the job writes through. The sync's and the binding's writes bring the provider's state here and record nothing. A
// change of an occurrence item is recorded too: the job compares one the provider has no override for with its series,
// and a restore is marked, since it is sent also when nothing differs. The trash
// of a series master or single Event is recorded also when it has no source of truth: the job ends the bindings left. Its
// restore queues the pairing job, for the settled trash gave every member their own copy back.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { currentActingUserId, currentTenantScope } from "@alldots/shared";
import type { ItemDeleteHook, ItemRestoreHook, ItemUpdateHook } from "../../chokePoint/hooks.js";
import type { SystemWriterProcess, WriterKind } from "../../chokePoint/writerKind.js";
import { isSpaceTenant } from "../../personalValues/personalContext.js";
import { getCalendarWriteThrough } from "../../tenancy/membershipsStore.js";
import type { ItemRow } from "../../types.js";
import {
  boundMasterIdOf,
  isEventsDatabase,
  PUSHED_BOUND_EVENT_KEYS,
  readActiveBinding,
  type ActiveSpaceEventBinding,
} from "../boundEventWriteGuard.js";
import { getEventCalendarFacts } from "../eventCalendarFactsStore.js";
import { isSourceRole, listEventBindings, type SpaceEventBinding } from "../calendarBindingStore.js";
import { enqueueCalendarBoundEventPush, enqueueCalendarSpaceEventPairing } from "./calendarAccountSyncEnqueue.js";
import { DAY_FIELDS, keysOf } from "./boundEventDayFields.js";
import {
  addPersonFields,
  recordBoundEventPushIntent,
  removePersonFields,
  type BoundEventPushOperation,
} from "./boundEventPushStore.js";

/** What a binding with private details never sends. */
export const PRIVATE_DETAIL_KEYS: readonly string[] = ["description", "url"];

function isProviderStateWriter(systemProcess: SystemWriterProcess | undefined): boolean {
  return systemProcess === "calendarSync" || systemProcess === "calendarBinding";
}

async function recordPush(
  client: PoolClient,
  event: ItemRow,
  operation: BoundEventPushOperation,
  sourceBindingId: string | null,
  options: { restoresDay?: boolean; detailFields?: readonly string[] } = {},
): Promise<void> {
  await recordBoundEventPushIntent(client, event.id, operation, sourceBindingId, options);
  await enqueueCalendarBoundEventPush(client, event.id);
}

/**
 * The Event's source of truth when the write is admitted under it: made by its member, let through by that member's
 * switch, or derived by the system from a checked write. The write guard checked the source it found; one handed over
 * since to a member who admits no such write gets nothing recorded for it.
 */
async function admittingBinding(
  client: PoolClient,
  event: ItemRow,
  writerKind: WriterKind,
): Promise<(ActiveSpaceEventBinding & { spaceId: string }) | null> {
  const scope = currentTenantScope();
  const binding = await readActiveBinding(client, boundMasterIdOf(event));
  if (binding === null || scope?.kind !== "tenant") return null;
  const admitted = { ...binding, spaceId: scope.tenantId };
  if (writerKind === "system" || currentActingUserId() === binding.userId) return admitted;
  return (await getCalendarWriteThrough(client, scope.tenantId, binding.userId)) ? admitted : null;
}

/** The Event's bindings, active and ended; bindings are of a series master or a single Event only. */
async function bindingsOf(client: PoolClient, eventId: string): Promise<SpaceEventBinding[]> {
  const scope = currentTenantScope();
  return scope?.kind === "tenant" ? listEventBindings(client, scope.tenantId, eventId) : [];
}

/** Queues the pairing of a restored Event that has or had a source of truth. */
async function pairAgain(client: PoolClient, eventId: string): Promise<void> {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") return;
  if (!(await bindingsOf(client, eventId)).some((binding) => isSourceRole(binding.role))) return;
  await enqueueCalendarSpaceEventPairing(client, scope.tenantId, { eventId });
}

/**
 * Records which fields of an occurrence item of a space a person wrote last, for the sync to leave them when it settles
 * the day: any writer adds those it changed, the calendar sync and the binding take theirs away.
 */
async function recordPersonFields(
  client: PoolClient,
  item: ItemRow,
  isChanged: (key: string) => boolean,
  isProviderState: boolean,
): Promise<void> {
  if (boundMasterIdOf(item) === item.id) return;
  const fields = DAY_FIELDS.filter((field) => keysOf(field).some(isChanged));
  if (fields.length === 0 || !(await isSpaceTenant(client))) return;
  await (isProviderState ? removePersonFields : addPersonFields)(client, item.id, fields);
}

export const boundEventPushItemUpdateHook: ItemUpdateHook = async ({
  client,
  database,
  item,
  propertiesPatch,
  previous,
  writer,
}) => {
  if (!isEventsDatabase(database)) return;
  const isChanged = (key: string): boolean =>
    Object.hasOwn(propertiesPatch, key) &&
    (previous === undefined || !isDeepStrictEqual(previous[key] ?? null, item.properties[key] ?? null));
  const isProviderState = isProviderStateWriter(writer.systemProcess);
  await recordPersonFields(client, item, isChanged, isProviderState);
  if (isProviderState) return;
  const changed = PUSHED_BOUND_EVENT_KEYS.filter(isChanged);
  if (changed.length === 0) return;
  const binding = await admittingBinding(client, item, writer.writerKind);
  if (binding === null) return;
  const details = binding.privateDetails ? changed.filter((key) => PRIVATE_DETAIL_KEYS.includes(key)) : [];
  const isLocked =
    details.length > 0 && (await getEventCalendarFacts(client, binding.spaceId, boundMasterIdOf(item)))?.lock != null;
  // A binding with private details sends neither of an open Event, so a change of only those goes no further.
  if (details.length === changed.length && !isLocked) return;
  await recordPush(client, item, "update", binding.id, isLocked ? { detailFields: details } : {});
};

export const boundEventPushItemDeleteHook: ItemDeleteHook = async ({
  client,
  database,
  item,
  writerKind,
  systemProcess,
}) => {
  if (!isEventsDatabase(database) || isProviderStateWriter(systemProcess)) return;
  const source = await admittingBinding(client, item, writerKind);
  if (source === null && !(await bindingsOf(client, item.id)).some((binding) => binding.state === "active")) return;
  await recordPush(client, item, "delete", source?.id ?? null);
};

export const boundEventPushItemRestoreHook: ItemRestoreHook = async ({
  client,
  database,
  item,
  writerKind,
  systemProcess,
}) => {
  if (!isEventsDatabase(database) || isProviderStateWriter(systemProcess)) return;
  const source = await admittingBinding(client, item, writerKind);
  if (source !== null) {
    const restoresDay = boundMasterIdOf(item) !== item.id;
    await recordPush(client, item, "update", source.id, { restoresDay });
  }
  await pairAgain(client, item.id);
};
