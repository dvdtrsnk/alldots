// Records a change of a space Event bound to a member's account calendar Event, by any writer but the calendar sync
// and the binding, as the state the member's provider should reach, in the transaction of the change, and queues the
// push (`boundEventPushJob.ts`). The sync's and the binding's writes bring the provider's state here and record
// nothing. A change of an occurrence item is recorded too: the job finds out whether the provider has an override for it.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import type { ItemDeleteHook, ItemRestoreHook, ItemUpdateHook } from "../../chokePoint/hooks.js";
import type { SystemWriterProcess } from "../../chokePoint/writerKind.js";
import type { ItemRow } from "../../types.js";
import {
  boundMasterIdOf,
  GUARDED_BOUND_EVENT_KEYS,
  isEventsDatabase,
  readActiveBinding,
} from "../boundEventWriteGuard.js";
import { enqueueCalendarBoundEventPush } from "./calendarAccountSyncEnqueue.js";
import { recordBoundEventPushIntent, type BoundEventPushOperation } from "./boundEventPushStore.js";

/** What a binding with private details never sends. */
export const PRIVATE_DETAIL_KEYS: readonly string[] = ["description", "url"];

function isProviderStateWriter(systemProcess: SystemWriterProcess | undefined): boolean {
  return systemProcess === "calendarSync" || systemProcess === "calendarBinding";
}

async function recordBoundPush(client: PoolClient, event: ItemRow, operation: BoundEventPushOperation): Promise<void> {
  if ((await readActiveBinding(client, boundMasterIdOf(event))) === null) return;
  await recordBoundEventPushIntent(client, event.id, operation);
  await enqueueCalendarBoundEventPush(client, event.id);
}

export const boundEventPushItemUpdateHook: ItemUpdateHook = async ({
  client,
  database,
  item,
  propertiesPatch,
  previous,
  writer,
}) => {
  if (!isEventsDatabase(database) || isProviderStateWriter(writer.systemProcess)) return;
  const changed = GUARDED_BOUND_EVENT_KEYS.filter(
    (key) =>
      Object.hasOwn(propertiesPatch, key) &&
      (previous === undefined || !isDeepStrictEqual(previous[key] ?? null, item.properties[key] ?? null)),
  );
  if (changed.length === 0) return;
  const binding = await readActiveBinding(client, boundMasterIdOf(item));
  if (binding === null) return;
  // A binding with private details sends neither, so a change of only those is stored and goes no further.
  if (binding.privateDetails && changed.every((key) => PRIVATE_DETAIL_KEYS.includes(key))) return;
  await recordBoundEventPushIntent(client, item.id, "update");
  await enqueueCalendarBoundEventPush(client, item.id);
};

export const boundEventPushItemDeleteHook: ItemDeleteHook = async ({ client, database, item, systemProcess }) => {
  if (!isEventsDatabase(database) || isProviderStateWriter(systemProcess)) return;
  await recordBoundPush(client, item, "delete");
};

export const boundEventPushItemRestoreHook: ItemRestoreHook = async ({ client, database, item, systemProcess }) => {
  if (!isEventsDatabase(database) || isProviderStateWriter(systemProcess)) return;
  await recordBoundPush(client, item, "update");
};
