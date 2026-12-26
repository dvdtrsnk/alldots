// `event_days_elsewhere`: the days of a space series whose items are in another project of its owner. Each is on the
// series' `exceptionDates`, so every reader leaves it out, and its row keeps that entry from every calendar.
import type { PoolClient } from "pg";
import { z } from "zod";

const rowSchema = z.object({ day: z.string() });

export async function listDaysElsewhere(client: PoolClient, seriesId: string): Promise<Set<string>> {
  const { rows } = await client.query<Record<string, unknown>>(
    "SELECT day FROM event_days_elsewhere WHERE series_id = $1 ORDER BY day",
    [seriesId],
  );
  return new Set(rows.map((row) => rowSchema.parse(row).day));
}

export async function insertDaysElsewhere(
  client: PoolClient,
  seriesId: string,
  days: readonly string[],
): Promise<void> {
  await client.query(
    `INSERT INTO event_days_elsewhere (series_id, day) SELECT $1, day FROM unnest($2::text[]) AS day
       ON CONFLICT (tenant_id, series_id, day) DO NOTHING`,
    [seriesId, days],
  );
}

/** A split gives the marks from `fromDay` on to the new series, moved by the `delta` days its occurrences move. */
export async function moveDaysElsewhere(
  client: PoolClient,
  seriesId: string,
  newSeriesId: string,
  fromDay: string,
  delta: number,
): Promise<number> {
  const result = await client.query(
    `WITH moved AS (DELETE FROM event_days_elsewhere WHERE series_id = $1 AND day >= $3 RETURNING day)
     INSERT INTO event_days_elsewhere (series_id, day)
     SELECT $2, to_char(moved.day::date + $4::integer, 'YYYY-MM-DD') FROM moved`,
    [seriesId, newSeriesId, fromDay, delta],
  );
  return result.rowCount ?? 0;
}

/** Deletes the marks of the series and returns them by series. */
export async function takeDaysElsewhere(
  client: PoolClient,
  seriesIds: readonly string[],
): Promise<Map<string, Set<string>>> {
  const { rows } = await client.query<Record<string, unknown>>(
    "DELETE FROM event_days_elsewhere WHERE series_id = ANY($1::uuid[]) RETURNING series_id, day",
    [seriesIds],
  );
  const taken = new Map<string, Set<string>>();
  for (const row of rows) {
    const { series_id: seriesId, day } = z.object({ series_id: z.uuid(), day: z.string() }).parse(row);
    const days = taken.get(seriesId) ?? new Set<string>();
    taken.set(seriesId, days.add(day));
  }
  return taken;
}
