import type { Pool } from "pg";
import { withTransaction } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import type { CustomRouteResult, RouteBody, RouteUser } from "../customRoute.js";
import { requireBodyObject } from "../customRoute.js";
import {
  APP_COLOR_SCHEMES,
  MAX_CALENDAR_HEIGHT,
  MAX_SEMP_BUBBLE_Y,
  SEMP_BUBBLE_SIDES,
  getAppPreferences,
  patchAppPreferences,
  type AppColorScheme,
  type AppPreferencesPatch,
  type SempBubbleSide,
} from "./appPreferencesStore.js";

function isColorScheme(value: unknown): value is AppColorScheme {
  return typeof value === "string" && (APP_COLOR_SCHEMES as readonly string[]).includes(value);
}

function isBubbleSide(value: unknown): value is SempBubbleSide {
  return typeof value === "string" && (SEMP_BUBBLE_SIDES as readonly string[]).includes(value);
}

/** A finite number from `min` (exclusive when `exclusiveMin`) up to `max`, or null for the device's default. */
function parseOptionalNumber(
  field: string,
  value: unknown,
  range: { min: number; exclusiveMin: boolean; max: number },
): number | null {
  if (value === null) return null;
  const inRange =
    typeof value === "number" &&
    Number.isFinite(value) &&
    (range.exclusiveMin ? value > range.min : value >= range.min) &&
    value <= range.max;
  if (!inRange) {
    throw new ValidationError(`'${field}' must be null or a number up to ${range.max}`, { field });
  }
  return value;
}

/** Runs before the store is called, so an invalid body writes nothing. */
export function parseAppPreferencesPatch(body: unknown): AppPreferencesPatch {
  const fields = requireBodyObject(body);
  const patch: AppPreferencesPatch = {};
  const entries: [string, unknown][] = Object.entries(fields);
  for (const [field, value] of entries) {
    switch (field) {
      case "colorScheme":
        if (!isColorScheme(value)) {
          throw new ValidationError(`'colorScheme' must be one of: ${APP_COLOR_SCHEMES.join(", ")}`, { field });
        }
        patch.colorScheme = value;
        break;
      case "sempBubbleSide":
        if (!isBubbleSide(value)) {
          throw new ValidationError(`'sempBubbleSide' must be one of: ${SEMP_BUBBLE_SIDES.join(", ")}`, { field });
        }
        patch.sempBubbleSide = value;
        break;
      case "calendarHourHeight":
        patch.calendarHourHeight = parseOptionalNumber(field, value, {
          min: 0,
          exclusiveMin: true,
          max: MAX_CALENDAR_HEIGHT,
        });
        break;
      case "calendarMonthRowHeight":
        patch.calendarMonthRowHeight = parseOptionalNumber(field, value, {
          min: 0,
          exclusiveMin: true,
          max: MAX_CALENDAR_HEIGHT,
        });
        break;
      case "sempBubbleY":
        patch.sempBubbleY = parseOptionalNumber(field, value, {
          min: 0,
          exclusiveMin: false,
          max: MAX_SEMP_BUBBLE_Y,
        });
        break;
      default:
        throw new ValidationError("Unknown field in request body", { field: "body" });
    }
  }
  return patch;
}

/** `GET /api/app-preferences`: a single-consumer read of the caller's own row, or the defaults. */
export function createGetAppPreferencesRouteHandler(pool: Pool) {
  return async (ctx: RouteBody & RouteUser): Promise<CustomRouteResult> => {
    const preferences = await getAppPreferences(pool, ctx.identity.user.id);
    return { status: 200, body: preferences };
  };
}

/** `PATCH /api/app-preferences`: the first change inserts the caller's row, and the update commits with it. */
export function createPatchAppPreferencesRouteHandler(pool: Pool) {
  return async (ctx: RouteBody & RouteUser): Promise<CustomRouteResult> => {
    const patch = parseAppPreferencesPatch(ctx.body);
    const preferences = await withTransaction(pool, (client) =>
      patchAppPreferences(client, ctx.identity.user.id, patch),
    );
    return { status: 200, body: preferences };
  };
}
