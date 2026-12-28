// `shared_companion_events`: the companions of subscribed events that moved into a space, in their owner's tenant. This
// module is its only writer.
import type { PoolClient } from "pg";
import { z } from "zod";

export interface SharedCompanion {
  key: string;
  spaceId: string;
  eventId: string;
}

const companionRow = z.object({ companion_key: z.string(), space_tenant_id: z.uuid(), space_event_id: z.uuid() });

const companionOf = (row: z.infer<typeof companionRow>): SharedCompanion => ({
  key: row.companion_key,
  spaceId: row.space_tenant_id,
  eventId: row.space_event_id,
});

export async function insertSharedCompanions(
  client: PoolClient,
  spaceId: string,
  companions: readonly { key: string; eventId: string }[],
): Promise<void> {
  if (companions.length === 0) return;
  await client.query(
    `INSERT INTO shared_companion_events (companion_key, space_tenant_id, space_event_id)
     SELECT c.key, $1, c.event_id FROM unnest($2::text[], $3::uuid[]) AS c(key, event_id)`,
    [spaceId, companions.map(({ key }) => key), companions.map(({ eventId }) => eventId)],
  );
}

/** Deletes the rows of the space's companions in the tenant in scope and returns them. */
export async function takeSharedCompanions(
  client: PoolClient,
  spaceId: string,
  eventIds: readonly string[] | null,
): Promise<SharedCompanion[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `DELETE FROM shared_companion_events WHERE space_tenant_id = $1
        AND ($2::uuid[] IS NULL OR space_event_id = ANY($2))
      RETURNING companion_key, space_tenant_id, space_event_id`,
    [spaceId, eventIds],
  );
  return rows.map((row) => companionOf(companionRow.parse(row)));
}

/** The keys of the companions whose Event is shown in a space, for the timeline of the tenant in scope. */
export async function listShownCompanionKeys(client: PoolClient): Promise<Set<string>> {
  const { rows } = await client.query<Record<string, unknown>>(
    "SELECT companion_key FROM shared_companion_events WHERE shown",
  );
  return new Set(rows.map((row) => z.object({ companion_key: z.string() }).parse(row).companion_key));
}

/** The companions in spaces whose key starts with `prefix`, which the feed import's change is for. */
export async function listSharedCompanionsByPrefix(client: PoolClient, prefix: string): Promise<SharedCompanion[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT companion_key, space_tenant_id, space_event_id FROM shared_companion_events
      WHERE starts_with(companion_key, $1) ORDER BY space_tenant_id, space_event_id`,
    [prefix],
  );
  return rows.map((row) => companionOf(companionRow.parse(row)));
}

export async function setSharedCompanionShown(
  client: PoolClient,
  spaceId: string,
  eventId: string,
  shown: boolean,
): Promise<void> {
  // No row once the sharing ended.
  await client.query(
    "UPDATE shared_companion_events SET shown = $3 WHERE space_tenant_id = $1 AND space_event_id = $2",
    [spaceId, eventId, shown],
  );
}
