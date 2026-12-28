import type { PoolClient } from "pg";
import { assertKnownValue } from "../dbRowValidation.js";
import { requireAffectedRows, requireSingleRow, type Queryable } from "../db/pool.js";

export const APP_COLOR_SCHEMES = ["system", "light", "dark"] as const;
export type AppColorScheme = (typeof APP_COLOR_SCHEMES)[number];

export const SEMP_BUBBLE_SIDES = ["left", "right"] as const;
export type SempBubbleSide = (typeof SEMP_BUBBLE_SIDES)[number];

/** Upper bounds of the stored sizes and positions, in points; the columns' checks hold the same limits. */
export const MAX_CALENDAR_HEIGHT = 2000;
export const MAX_SEMP_BUBBLE_Y = 10000;

/**
 * How one person likes the app to look and lay itself out, on every device they sign in on. A null size or position
 * means the person never changed it, so a device uses its own default. `updatedAt` is null while the user has no row.
 */
export interface AppPreferences {
  colorScheme: AppColorScheme;
  calendarHourHeight: number | null;
  calendarMonthRowHeight: number | null;
  sempBubbleSide: SempBubbleSide;
  sempBubbleY: number | null;
  updatedAt: string | null;
}

export type AppPreferencesPatch = Partial<Omit<AppPreferences, "updatedAt">>;

/** Must match the column defaults. */
const DEFAULT_VALUES: Omit<AppPreferences, "updatedAt"> = {
  colorScheme: "system",
  calendarHourHeight: null,
  calendarMonthRowHeight: null,
  sempBubbleSide: "right",
  sempBubbleY: null,
};

interface AppPreferencesDbRow {
  color_scheme: string;
  calendar_hour_height: number | null;
  calendar_month_row_height: number | null;
  semp_bubble_side: string;
  semp_bubble_y: number | null;
  updated_at: Date;
}

const PREFERENCE_COLUMNS = `color_scheme, calendar_hour_height, calendar_month_row_height, semp_bubble_side,
  semp_bubble_y, updated_at`;

function mapRow(row: AppPreferencesDbRow): AppPreferences {
  return {
    colorScheme: assertKnownValue(APP_COLOR_SCHEMES, row.color_scheme, "color_scheme"),
    calendarHourHeight: row.calendar_hour_height,
    calendarMonthRowHeight: row.calendar_month_row_height,
    sempBubbleSide: assertKnownValue(SEMP_BUBBLE_SIDES, row.semp_bubble_side, "semp_bubble_side"),
    sempBubbleY: row.semp_bubble_y,
    updatedAt: row.updated_at.toISOString(),
  };
}

/** Never writes a row. */
export async function getAppPreferences(client: Queryable, userId: string): Promise<AppPreferences> {
  const { rows } = await client.query<AppPreferencesDbRow>(
    `SELECT ${PREFERENCE_COLUMNS} FROM app_preferences WHERE user_id = $1`,
    [userId],
  );
  const row = rows[0];
  return row ? mapRow(row) : { ...DEFAULT_VALUES, updatedAt: null };
}

/**
 * Insert-then-update in the caller's transaction. A field the patch omits keeps its value; a size or position the
 * patch sets to null goes back to the device's default. An empty patch writes nothing.
 */
export async function patchAppPreferences(
  client: PoolClient,
  userId: string,
  patch: AppPreferencesPatch,
): Promise<AppPreferences> {
  const hasChange = Object.values(patch).some((value) => value !== undefined);
  if (!hasChange) return getAppPreferences(client, userId);

  await client.query("INSERT INTO app_preferences (user_id) VALUES ($1) ON CONFLICT (tenant_id, user_id) DO NOTHING", [
    userId,
  ]);
  const result = await client.query<AppPreferencesDbRow>(
    `UPDATE app_preferences SET
       color_scheme = COALESCE($2::text, color_scheme),
       calendar_hour_height = CASE WHEN $3::boolean THEN $4::double precision ELSE calendar_hour_height END,
       calendar_month_row_height = CASE WHEN $5::boolean THEN $6::double precision ELSE calendar_month_row_height END,
       semp_bubble_side = COALESCE($7::text, semp_bubble_side),
       semp_bubble_y = CASE WHEN $8::boolean THEN $9::double precision ELSE semp_bubble_y END,
       updated_at = now()
     WHERE user_id = $1
     RETURNING ${PREFERENCE_COLUMNS}`,
    [
      userId,
      patch.colorScheme ?? null,
      patch.calendarHourHeight !== undefined,
      patch.calendarHourHeight ?? null,
      patch.calendarMonthRowHeight !== undefined,
      patch.calendarMonthRowHeight ?? null,
      patch.sempBubbleSide ?? null,
      patch.sempBubbleY !== undefined,
      patch.sempBubbleY ?? null,
    ],
  );
  requireAffectedRows(result, "app preferences update");
  return mapRow(requireSingleRow(result.rows, "app preferences update"));
}
