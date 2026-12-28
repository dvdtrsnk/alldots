// Keeps a companion of a subscribed event that moved into a space in step with the side of the member who moved it: the
// fields the feed gives it, and whether their timeline leaves the feed's own entry out, which holds while the Event is
// live in the space. That member losing the space, becoming its viewer or handing it over ends both. All run as jobs of the pairing task,
// for they cross between the two tenants.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { currentTenantScope, runDetachedAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { getUserTenantBinding } from "../tenancy/tenantsStore.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import type { ItemDeleteHook, ItemRestoreHook } from "../chokePoint/hooks.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getActiveSpaceMembership, listSpaceMembers } from "../tenancy/membershipsStore.js";
import { getEventCalendarFacts } from "./eventCalendarFactsStore.js";
import { setSharedCompanionShown, takeSharedCompanions, type SharedCompanion } from "./sharedCompanionEvents.js";

interface Writer {
  userId: string;
  role: "owner" | "editor";
  tenantId: string;
}

const payloadSchema = z.union([
  z.strictObject({
    companion: z.strictObject({
      spaceId: z.uuid(),
      eventId: z.uuid(),
      fields: z.record(z.string(), z.string().nullable()),
    }),
  }),
  z.strictObject({ companionShown: z.strictObject({ eventId: z.uuid() }) }),
  z.strictObject({ companionsLeft: z.strictObject({ spaceId: z.uuid() }) }),
]);

/** In the transaction of the feed's import, in the owner's tenant. */
export async function enqueueSharedCompanionRefresh(
  client: PoolClient,
  { spaceId, eventId }: SharedCompanion,
  fields: Record<string, unknown>,
): Promise<void> {
  await enqueueJob(
    client,
    CORE_TASK_NAMES.CALENDAR_SPACE_EVENT_PAIRING,
    { companion: { spaceId, eventId, fields } },
    { jobKey: `shared-companion:${spaceId}:${eventId}`, maxAttempts: 5 },
  );
}

/** A trash or restore of a read-only Event in a space changes whether the owner's feed entry is left out. */
const queueShown = async (client: PoolClient, eventId: string): Promise<void> => {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") return;
  if ((await getEventCalendarFacts(client, scope.tenantId, eventId))?.lock !== "readOnlyCalendar") return;
  await enqueueJob(
    client,
    CORE_TASK_NAMES.CALENDAR_SPACE_EVENT_PAIRING,
    { companionShown: { eventId } },
    { jobKey: `shared-companion-shown:${scope.tenantId}:${eventId}`, maxAttempts: 5 },
  );
};

export const sharedCompanionDeleteHook: ItemDeleteHook = async ({ client, database, item }) => {
  if (database.system && database.ownerModuleId === EVENTS_MODULE_ID) await queueShown(client, item.id);
};

export const sharedCompanionRestoreHook: ItemRestoreHook = async ({ client, database, item }) => {
  if (database.system && database.ownerModuleId === EVENTS_MODULE_ID) await queueShown(client, item.id);
};

/** Those who may write in the space, with their personal tenants; only they can hold a companion of its Events. */
async function readWriters(pool: Pool, spaceId: string): Promise<Writer[]> {
  return runDetachedAsSystem("shared-companion", () =>
    withTransaction(pool, async (client) => {
      const writers: Writer[] = [];
      for (const { userId, state, role } of await listSpaceMembers(client, spaceId)) {
        if (state !== "active" || role === "viewer") continue;
        const binding = await getUserTenantBinding(client, userId);
        if (binding !== null) writers.push({ userId, role, tenantId: binding.tenantId });
      }
      return writers;
    }),
  );
}

/** The Events database of the tenant the transaction is in, and whether the Event is live there. */
async function readEvent(client: PoolClient, eventId: string): Promise<{ databaseId: string; isLive: boolean } | null> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) return null;
  const item = await getItemById(client, events.id, eventId);
  return { databaseId: events.id, isLive: item !== null && item.deletedAt === null };
}

/** Writes the fields of the feed to the live Event, as that writer while they still write in the space. */
function refreshInSpace(
  pool: Pool,
  spaceId: string,
  { userId, role }: Writer,
  eventId: string,
  fields: Record<string, unknown>,
): Promise<void> {
  return runDetachedAsSystem("shared-companion", () =>
    runInSpace(spaceId, { userId, role }, () =>
      withTransaction(pool, async (client) => {
        const membership = await getActiveSpaceMembership(client, spaceId, userId, { lock: "share" });
        if (membership === null || membership.role === "viewer") return;
        const event = await readEvent(client, eventId);
        if (event?.isLive !== true) return;
        const { databaseId } = event;
        await updateItemWithClient(client, { databaseId, itemId: eventId, propertiesPatch: fields });
      }),
    ),
  );
}

/** Whether `payload` was one of this module's, which it then handled. */
export async function handleSharedCompanionPayload(pool: Pool, payload: unknown): Promise<boolean> {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) return false;
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("A shared companion job runs in the scope of a tenant");
  if ("companion" in parsed.data) {
    const { spaceId, eventId, fields } = parsed.data.companion;
    const holder = (await readWriters(pool, spaceId)).find((writer) => writer.tenantId === scope.tenantId);
    if (holder === undefined) return true;
    await refreshInSpace(pool, spaceId, holder, eventId, fields);
    return true;
  }
  if ("companionsLeft" in parsed.data) {
    const { spaceId } = parsed.data.companionsLeft;
    // Without its row a feed's own entry is shown again.
    await withTransaction(pool, (client) => takeSharedCompanions(client, spaceId, null));
    return true;
  }
  const spaceId = scope.tenantId;
  const { eventId } = parsed.data.companionShown;
  // The job runs in the space's scope, so the Event is read without anybody's membership.
  const isLive = (await withTransaction(pool, (client) => readEvent(client, eventId)))?.isLive ?? false;
  // Only the one who moved the companion in has a row; for everybody else this writes nothing.
  for (const { tenantId } of await readWriters(pool, spaceId)) {
    await runDetachedAsSystem("shared-companion", () =>
      runInTenant(tenantId, () =>
        withTransaction(pool, (client) => setSharedCompanionShown(client, spaceId, eventId, isLive)),
      ),
    );
  }
  return true;
}
