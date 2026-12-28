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
    `INSERT INTO event_days_elsewhere (series_id, day, item_series_id, item_day)
     SELECT $1, day, $1, day FROM unnest($2::text[]) AS day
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
): Promise<void> {
  await client.query(
    `WITH moved AS (
       DELETE FROM event_days_elsewhere WHERE series_id = $1 AND day >= $3 RETURNING day, item_series_id, item_day
     )
     INSERT INTO event_days_elsewhere (series_id, day, item_series_id, item_day)
     SELECT $2, to_char(moved.day::date + $4::integer, 'YYYY-MM-DD'), item_series_id, item_day FROM moved`,
    [seriesId, newSeriesId, fromDay, delta],
  );
}

/** A day of another project: the series and day that leave it out, and those its item names. */
export interface DayElsewhere {
  seriesId: string;
  day: string;
  itemSeriesId: string;
  itemDay: string;
}

/** Writes marks taken from another space as they were, what their items name included. */
export async function restoreDaysElsewhere(client: PoolClient, marks: readonly DayElsewhere[]): Promise<void> {
  await client.query(
    `INSERT INTO event_days_elsewhere (series_id, day, item_series_id, item_day)
     SELECT * FROM unnest($1::uuid[], $2::text[], $3::uuid[], $4::text[])`,
    [
      marks.map((mark) => mark.seriesId),
      marks.map((mark) => mark.day),
      marks.map((mark) => mark.itemSeriesId),
      marks.map((mark) => mark.itemDay),
    ],
  );
}

const markSchema = z.object({ series_id: z.uuid(), day: z.string(), item_series_id: z.uuid(), item_day: z.string() });

/** Deletes the marks of the series and returns them. */
export async function takeDaysElsewhere(client: PoolClient, seriesIds: readonly string[]): Promise<DayElsewhere[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `DELETE FROM event_days_elsewhere WHERE series_id = ANY($1::uuid[])
     RETURNING series_id, day, item_series_id, item_day`,
    [seriesIds],
  );
  return rows.map((row) => {
    const mark = markSchema.parse(row);
    return { seriesId: mark.series_id, day: mark.day, itemSeriesId: mark.item_series_id, itemDay: mark.item_day };
  });
}
