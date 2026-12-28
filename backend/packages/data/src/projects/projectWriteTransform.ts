import type { PoolClient } from "pg";
import { requireSingleRow } from "../db/pool.js";
import type { ItemRow } from "../types.js";
import type { ItemPreWritePreparation, ItemPreWriteTransform } from "../chokePoint/hooks.js";
import { ValidationError } from "../errors.js";
import { today } from "../calendarTime.js";
import { getSystemTimezone } from "../systemSettings.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { deleteItemMemberValuesByKeys } from "../personalValues/memberPropertyValuesStore.js";
import { deleteKeptDate, getKeptDate, upsertKeptDate } from "./projectKeptDateStore.js";

export const PROJECTS_OWNER_PROCESS = PROJECTS_MODULE_ID;

/** Prepares terminal status, deadline and pinned-order changes without allocating or writing. */
export const prepareProjectWrite: ItemPreWritePreparation = async ({ stored, patch: original }) => {
  let patch = unpinTerminalProject(stored, original);
  const oldStatus = stored?.properties.status;
  const status = Object.hasOwn(patch, "status") ? patch.status : oldStatus;
  if (status === "longTerm" && Object.hasOwn(patch, "date") && patch.date != null) {
    throw new ValidationError("Long-term projects have no deadline", { field: "date" });
  }
  const entering = status === "longTerm" && oldStatus !== "longTerm";
  const restoring = oldStatus === "longTerm" && status !== "longTerm" && !Object.hasOwn(patch, "date");
  if (entering && !Object.hasOwn(patch, "date")) patch = { ...patch, date: null };
  const deferredKeys = restoring ? ["date"] : [];
  const pinned = Object.hasOwn(patch, "pinned") ? patch.pinned : stored?.properties.pinned;
  if (pinned !== true) {
    return {
      patch:
        Object.hasOwn(patch, "pinnedOrder") || stored?.properties.pinnedOrder != null
          ? { ...patch, pinnedOrder: null }
          : patch,
      deferredKeys,
    };
  }
  if (Object.hasOwn(patch, "pinnedOrder") || stored?.properties.pinnedOrder != null) return { patch, deferredKeys };
  return { patch, deferredKeys: [...deferredKeys, "pinnedOrder"] };
};

export const projectWriteTransform: ItemPreWriteTransform = async (context) => {
  const prepared = await prepareProjectWrite(context);
  let patch = prepared.patch;
  const stored = context.stored;
  patch = await withAreaColor(context.client, context.database.id, stored, context.patch, patch);
  const status = Object.hasOwn(context.patch, "status") ? context.patch.status : stored?.properties.status;
  const wasTerminal = stored?.properties.status === "done" || stored?.properties.status === "archived";
  const terminal = status === "done" || status === "archived";
  if (terminal && !wasTerminal) {
    patch = { ...patch, completedAt: today(await getSystemTimezone(context.client)) };
    // In a space every member's own pin goes with it; in a personal tenant the pin is a value of the item.
    if (stored) {
      await deleteItemMemberValuesByKeys(context.client, {
        databaseId: context.database.id,
        itemId: stored.id,
        keys: ["pinned", "pinnedOrder"],
      });
    }
  }
  if (wasTerminal && (status === "inProgress" || status === "longTerm")) patch = { ...patch, completedAt: null };
  if (
    stored &&
    status === "longTerm" &&
    stored.properties.status !== "longTerm" &&
    !Object.hasOwn(context.patch, "date") &&
    stored.properties.date != null
  ) {
    await upsertKeptDate(context.client, stored.id, stored.properties.date);
  }
  if (stored && stored.properties.status === "longTerm" && status !== "longTerm") {
    if (prepared.deferredKeys.includes("date"))
      patch = { ...patch, date: await getKeptDate(context.client, stored.id) };
    await deleteKeptDate(context.client, stored.id);
  }
  if (!prepared.deferredKeys.includes("pinnedOrder")) return patch;
  await context.client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('projects-pinned-order:' || $1::text, 0))",
    [context.database.id],
  );
  const { rows } = await context.client.query<{ next_order: number }>(
    `SELECT COALESCE(MAX(CASE WHEN jsonb_typeof(properties->'pinnedOrder') = 'number'
      THEN (properties->>'pinnedOrder')::double precision END), 0) + 1 AS next_order
     FROM items WHERE database_id=$1 AND deleted_at IS NULL AND properties->'pinned'='true'::jsonb`,
    [context.database.id],
  );
  const position = requireSingleRow(rows, "next pinned project order").next_order;
  return { ...patch, pinnedOrder: position };
};

function unpinTerminalProject(stored: ItemRow | null, patch: Record<string, unknown>): Record<string, unknown> {
  const status = Object.hasOwn(patch, "status") ? patch.status : stored?.properties.status;
  if (status !== "done" && status !== "archived") return patch;
  if (patch.pinned === true) {
    throw new ValidationError("A finished or archived project cannot be pinned", { field: "pinned" });
  }
  if (!Object.hasOwn(patch, "status")) return patch;
  const pinned = stored?.properties.pinned === true;
  return pinned ? { ...patch, pinned: false } : patch;
}

/**
 * A project put into an area takes that area's color: when the write adds an area (a `tags` option) the project did not
 * have and does not set a `color` of its own, the color of the first added area that has one becomes the project's.
 */
async function withAreaColor(
  client: PoolClient,
  databaseId: string,
  stored: ItemRow | null,
  original: Record<string, unknown>,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!Array.isArray(original.tags) || Object.hasOwn(original, "color")) return patch;
  const held = new Set(Array.isArray(stored?.properties.tags) ? stored.properties.tags : []);
  const added = original.tags.filter((key): key is string => typeof key === "string" && !held.has(key));
  if (added.length === 0) return patch;
  const { rows } = await client.query<{ config: Record<string, unknown> }>(
    "SELECT config FROM properties WHERE database_id = $1 AND key = 'tags'",
    [databaseId],
  );
  const options: unknown[] = Array.isArray(rows[0]?.config.options) ? rows[0].config.options : [];
  for (const key of added) {
    const color = options
      .filter((option): option is { key: string; color?: unknown } => typeof option === "object" && option !== null)
      .find((option) => option.key === key)?.color;
    if (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)) return { ...patch, color: color.toUpperCase() };
  }
  return patch;
}
