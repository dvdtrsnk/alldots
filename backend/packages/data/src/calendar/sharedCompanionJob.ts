// Keeps a companion of a subscribed event that moved into a space in step with its owner's side: the fields the feed
// gives it, and whether the owner's timeline leaves the feed's own entry out, which holds while the Event is live in the
// space. Its owner no longer owning the space, or leaving it, ends both. All run as jobs of the pairing task, for they
// cross between the two tenants.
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

/** The space's owner and their personal tenant; `null` when the space has none. */
async function readOwner(pool: Pool, spaceId: string): Promise<{ userId: string; tenantId: string } | null> {
  return runDetachedAsSystem("shared-companion", () =>
    withTransaction(pool, async (client) => {
      const owner = (await listSpaceMembers(client, spaceId)).find(
        (member) => member.state === "active" && member.role === "owner",
      );
      if (owner === undefined) return null;
      const binding = await getUserTenantBinding(client, owner.userId);
      return binding === null ? null : { userId: owner.userId, tenantId: binding.tenantId };
    }),
  );
}

/** `work` in the space's scope as its owner, told whether the Event is live; `false` once they own it no more. */
function inSpaceWithEvent(
  pool: Pool,
  spaceId: string,
  userId: string,
  eventId: string,
  work: (client: PoolClient, databaseId: string, isLive: boolean) => Promise<boolean>,
): Promise<boolean> {
  return runDetachedAsSystem("shared-companion", () =>
    runInSpace(spaceId, { userId, role: "owner" }, () =>
      withTransaction(pool, async (client) => {
        const membership = await getActiveSpaceMembership(client, spaceId, userId, { lock: "share" });
        if (membership?.role !== "owner") return false;
        const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
        if (events === null) return false;
        const item = await getItemById(client, events.id, eventId);
        return work(client, events.id, item !== null && item.deletedAt === null);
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
    const owner = await readOwner(pool, spaceId);
    if (owner === null || owner.tenantId !== scope.tenantId) return true;
    await inSpaceWithEvent(pool, spaceId, owner.userId, eventId, async (client, databaseId, isLive) => {
      if (isLive) await updateItemWithClient(client, { databaseId, itemId: eventId, propertiesPatch: fields });
      return isLive;
    });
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
  const owner = await readOwner(pool, spaceId);
  if (owner === null) return true;
  const isLive = await inSpaceWithEvent(pool, spaceId, owner.userId, eventId, (_client, _databaseId, live) =>
    Promise.resolve(live),
  );
  await runDetachedAsSystem("shared-companion", () =>
    runInTenant(owner.tenantId, () =>
      withTransaction(pool, (client) => setSharedCompanionShown(client, spaceId, eventId, isLive)),
    ),
  );
  return true;
}
