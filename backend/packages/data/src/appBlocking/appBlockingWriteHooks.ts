import { isCalendarDate } from "../calendar/eventValidationHook.js";
import type {
  ItemCreateHook,
  ItemDeleteHook,
  ItemPreWritePreparation,
  ItemPreWriteTransform,
} from "../chokePoint/hooks.js";
import { requireSingleRow } from "../db/pool.js";
import { DuplicateItemError, ValidationError } from "../errors.js";
import {
  APP_BLOCKING_LANDING_PAGES,
  APP_BLOCKING_MAX_APP_KEY_LENGTH,
  APP_BLOCKING_MAX_RETURN_MINUTES,
  APP_BLOCKING_MAX_WAIT_SECONDS,
  APP_BLOCKING_MAX_WAITED_SECONDS,
  APP_BLOCKING_MIN_RETURN_MINUTES,
  APP_BLOCKING_MIN_WAIT_SECONDS,
  APP_BLOCKING_PAUSES_MODULE_ID,
  APP_BLOCKING_SETTINGS_MODULE_ID,
} from "../seed/appBlockingModuleKeys.js";
import { requireAppModuleOn } from "../appModules/appModulesStore.js";

function invalid(field: string, rule: string): ValidationError {
  return new ValidationError(`Property '${field}' ${rule}`, { field });
}

function isIntegerInRange(value: unknown, min: number, max: number): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

/** An absent key is not judged. */
function validateSettings(properties: Record<string, unknown>): void {
  if (
    Object.hasOwn(properties, "landingPage") &&
    !APP_BLOCKING_LANDING_PAGES.some((page) => page === properties.landingPage)
  ) {
    throw invalid("landingPage", `must be one of ${APP_BLOCKING_LANDING_PAGES.join(", ")}`);
  }
  if (
    Object.hasOwn(properties, "waitSeconds") &&
    !isIntegerInRange(properties.waitSeconds, APP_BLOCKING_MIN_WAIT_SECONDS, APP_BLOCKING_MAX_WAIT_SECONDS)
  ) {
    throw invalid(
      "waitSeconds",
      `must be an integer from ${APP_BLOCKING_MIN_WAIT_SECONDS} to ${APP_BLOCKING_MAX_WAIT_SECONDS}`,
    );
  }
  if (
    Object.hasOwn(properties, "returnMinutes") &&
    !isIntegerInRange(properties.returnMinutes, APP_BLOCKING_MIN_RETURN_MINUTES, APP_BLOCKING_MAX_RETURN_MINUTES)
  ) {
    throw invalid(
      "returnMinutes",
      `must be an integer from ${APP_BLOCKING_MIN_RETURN_MINUTES} to ${APP_BLOCKING_MAX_RETURN_MINUTES}`,
    );
  }
  if (Object.hasOwn(properties, "allowSkip") && typeof properties.allowSkip !== "boolean") {
    throw invalid("allowSkip", "must be a boolean");
  }
}

/** A pause names its app and its day; `appKey` and the outcome keys are judged when present. */
function validatePause(properties: Record<string, unknown>): void {
  if (typeof properties.appName !== "string" || properties.appName.trim() === "") {
    throw invalid("appName", "is required and must be a non-empty string");
  }
  if (
    Object.hasOwn(properties, "appKey") &&
    (typeof properties.appKey !== "string" ||
      properties.appKey.trim() === "" ||
      properties.appKey.length > APP_BLOCKING_MAX_APP_KEY_LENGTH)
  ) {
    throw invalid("appKey", `must be a non-empty string of at most ${APP_BLOCKING_MAX_APP_KEY_LENGTH} characters`);
  }
  if (!isCalendarDate(properties.day)) throw invalid("day", "is required and must be a calendar date YYYY-MM-DD");
  if (
    Object.hasOwn(properties, "waitedSeconds") &&
    !isIntegerInRange(properties.waitedSeconds, 0, APP_BLOCKING_MAX_WAITED_SECONDS)
  ) {
    throw invalid("waitedSeconds", `must be an integer from 0 to ${APP_BLOCKING_MAX_WAITED_SECONDS}`);
  }
  if (Object.hasOwn(properties, "openedTarget") && typeof properties.openedTarget !== "boolean") {
    throw invalid("openedTarget", "must be a boolean");
  }
}

/**
 * Refuses with 403 `app_module_disabled` while the App blocking app module is off, then judges the merged properties
 * so a partial patch is judged as a whole. The databases belong to no app module in the catalog, so this is the
 * only switch check their writes meet.
 */
export const appBlockingPreWriteTransform: ItemPreWriteTransform = async ({ client, database, stored, patch }) => {
  if (
    database.ownerModuleId !== APP_BLOCKING_SETTINGS_MODULE_ID &&
    database.ownerModuleId !== APP_BLOCKING_PAUSES_MODULE_ID
  ) {
    return patch;
  }
  await requireAppModuleOn(client, "appBlocking");
  const merged = { ...stored?.properties, ...patch };
  if (database.ownerModuleId === APP_BLOCKING_SETTINGS_MODULE_ID) validateSettings(merged);
  else validatePause(merged);
  if (database.ownerModuleId === APP_BLOCKING_PAUSES_MODULE_ID && merged.openedTarget === true) {
    // Stamped once, on the server's clock, when the pause turns into an opened one; a later patch keeps the first stamp.
    if (stored?.properties.openedTarget !== true) return { ...patch, openedAt: new Date().toISOString() };
  }
  return patch;
};

/** Reads no row and judges nothing: a proposal's write meets `appBlockingPreWriteTransform` when it runs. */
export const prepareAppBlockingWrite: ItemPreWritePreparation = async ({ patch }) => ({ patch, deferredKeys: [] });

/** A trash is a write: refused while the app module is off. */
export const appBlockingItemDeleteHook: ItemDeleteHook = async ({ client, database }) => {
  if (
    database.ownerModuleId === APP_BLOCKING_SETTINGS_MODULE_ID ||
    database.ownerModuleId === APP_BLOCKING_PAUSES_MODULE_ID
  ) {
    await requireAppModuleOn(client, "appBlocking");
  }
};

/**
 * The settings database holds exactly one item. Creators are serialized on a per-tenant advisory lock, then the
 * count is read in a new statement: the new item is already inserted, so more than one means another creator
 * committed first, and the refusal rolls the insert back.
 */
export const appBlockingItemCreateHook: ItemCreateHook = async ({ client, database }) => {
  if (database.ownerModuleId !== APP_BLOCKING_SETTINGS_MODULE_ID) return;
  await client.query("SELECT pg_advisory_xact_lock(hashtext('appBlockingSettings:' || app_tenant_default()::text))");
  const { rows } = await client.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM items WHERE database_id = $1 AND deleted_at IS NULL",
    [database.id],
  );
  if (requireSingleRow(rows, "app blocking settings count").count > 1) {
    throw new DuplicateItemError("The app blocking settings item already exists", { field: "appBlockingSettings" });
  }
};
