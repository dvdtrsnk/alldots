import type { PoolClient } from "pg";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";

/**
 * The live occurrence item of a series for the day of `recurrenceId`: the one that names exactly this start, else one
 * whose `occurrenceDate` or start is that day. A series has one occurrence a day, so its item is found by the day also
 * after the series' start time changed.
 */
export async function findOccurrenceItemId(
  client: PoolClient,
  eventsDatabaseId: string,
  seriesId: string,
  recurrenceId: string,
): Promise<string | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>'seriesId' = $2
        AND (properties->>'occurrenceDate' = $3 OR left(properties->>'recurrenceId', 10) = $3)
      ORDER BY properties->>'recurrenceId' IS NOT DISTINCT FROM $4 DESC, id
      LIMIT 1`,
    [eventsDatabaseId, seriesId, recurrenceId.slice(0, 10), recurrenceId],
  );
  return rows[0]?.id ?? null;
}

/** The trashed items that stand for the day of the series, with `byStart` also those that name it by their start alone. */
export async function trashedOccurrenceIds(
  client: PoolClient,
  eventsDatabaseId: string,
  seriesId: string,
  { day, byStart }: { day: string; byStart: boolean },
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE database_id = $1 AND deleted_at IS NOT NULL AND properties->>'seriesId' = $2
        AND (properties->>'occurrenceDate' = $3 OR ($4 AND left(properties->>'recurrenceId', 10) = $3))
      ORDER BY id`,
    [eventsDatabaseId, seriesId, day, byStart],
  );
  return rows.map((row) => row.id);
}

/** The live occurrence items of the series. */
export async function seriesItemIds(client: PoolClient, eventsDatabaseId: string, masterId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>$3 = $2
      ORDER BY id`,
    [eventsDatabaseId, masterId, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return rows.map((row) => row.id);
}
