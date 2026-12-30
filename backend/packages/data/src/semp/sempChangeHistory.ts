import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { sempChangeEditSchema, type SempThreadChange } from "@alldots/shared";
import { listAppModuleHiddenItemIds } from "../appModules/appModuleHiddenItems.js";
import { boundValue } from "../agentRuns/agentRunStepPages.js";
import { sensitiveSourceDatabaseIdsByItem } from "../agentGrants/inheritedSensitivity.js";
import { listDatabaseLabelsByIds } from "../chokePoint/databasesStore.js";
import { projectItemsForRead } from "../chokePoint/itemReadProjection.js";
import { getItemsByIdsIncludingDeleted } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { ForbiddenError, NotFoundError } from "../errors.js";
import { inProjectTenant, listProjectTenants } from "./chatReach.js";
import type { SempReplyChange } from "./sempReplyChanges.js";
import { resolveSempItemRefs } from "./sempRefHistory.js";

/** Message history cards for the items a reply changed, resolved for a whole page of messages at once. */

/** The stored shape of one entry (`SempReplyChange`), checked because the column is JSONB. */
const storedChangeSchema = z.object({
  itemId: z.uuid(),
  databaseId: z.uuid(),
  spaceId: z.uuid().optional(),
  change: z.enum(["created", "updated", "deleted", "restored", "revised"]),
  changedKeys: z.array(z.string()),
  before: z.record(z.string(), z.unknown()).optional(),
  proposalId: z.string().optional(),
  edit: sempChangeEditSchema.optional(),
  revertedAt: z.string().optional(),
  revertConflict: z.enum(["changedSince", "notRevertible"]).optional(),
}) satisfies z.ZodType<SempReplyChange>;

const storedChangesSchema = z.array(z.unknown());

export function parseStoredChanges(stored: unknown): SempReplyChange[] {
  const entries = storedChangesSchema.safeParse(stored);
  if (!entries.success) return [];
  return entries.data.flatMap((entry) => {
    const parsed = storedChangeSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * Relation property keys per database. Links live in `item_relations`, never in `properties`, so a changed
 * relation key has no value to show.
 */
async function relationKeysByDatabase(client: PoolClient, databaseIds: string[]): Promise<Map<string, Set<string>>> {
  const keys = new Map<string, Set<string>>();
  if (databaseIds.length === 0) return keys;
  const { rows } = await client.query<{ database_id: string; key: string }>(
    "SELECT database_id, key FROM properties WHERE database_id = ANY($1::uuid[]) AND type = 'relation'",
    [databaseIds],
  );
  for (const row of rows) {
    const set = keys.get(row.database_id) ?? new Set<string>();
    set.add(row.key);
    keys.set(row.database_id, set);
  }
  return keys;
}

/**
 * The cards of each message of one history page, in `storedChanges` order; `undefined` for a message without a
 * readable entry, and malformed entries are left out.
 *
 * A card names its item, so it is left out while a disabled app module hides that item (`listAppModuleHiddenItemIds`),
 * before anything of the item is resolved; a message whose cards are all left out gets `undefined`. The stored entries
 * are not changed, so the cards are served again once the app module is on. The switches are read without a lock, as
 * the other listings do.
 *
 * A fixed number of batched statements per page, however many cards; none for a page without entries.
 * An item in, or inheriting from, a sensitive database resolves with label, database key and state only and
 * carries no `before`. An item outside the tenant scope or the named database is purged and has no values; one of a
 * shared project has no `before` either, until `resolveSharedHistoryChanges` reads it there.
 */
export async function resolveSempHistoryChanges(
  client: PoolClient,
  storedChanges: readonly unknown[],
): Promise<(SempThreadChange[] | undefined)[]> {
  const stored = storedChanges.map(parseStoredChanges);
  const hiddenItemIds = await listAppModuleHiddenItemIds(
    client,
    stored.flatMap((messageEntries) => messageEntries.map((entry) => entry.itemId)),
    { lock: "" },
  );
  const perMessage = stored.map((messageEntries) =>
    messageEntries.filter((entry) => !hiddenItemIds.has(entry.itemId.toLowerCase())),
  );
  const entries = perMessage.flat();
  if (entries.length === 0) return perMessage.map(() => undefined);

  const resolutions = await resolveSempItemRefs(
    client,
    entries.map((entry) => ({ itemId: entry.itemId, databaseId: entry.databaseId })),
  );
  const itemIds = [...new Set(entries.map((entry) => entry.itemId))];
  const items = new Map(
    (await projectItemsForRead(client, await getItemsByIdsIncludingDeleted(client, itemIds))).map((item) => [
      item.id,
      item,
    ]),
  );
  const sensitiveDatabaseIds = new Set(
    (await listDatabaseLabelsByIds(client, [...new Set([...items.values()].map((item) => item.databaseId))]))
      .filter((database) => database.sensitive)
      .map((database) => database.id),
  );
  const inheriting = await sensitiveSourceDatabaseIdsByItem(client, itemIds);
  const relationKeys = await relationKeysByDatabase(client, [
    ...new Set([...items.values()].map((item) => item.databaseId)),
  ]);

  const cards = entries.map((entry, index): SempThreadChange => {
    const resolved = resolutions[index];
    if (resolved === undefined) throw new Error("Invalid change resolution position");
    const itemId = entry.itemId.toLowerCase();
    const item = items.get(itemId);
    const sensitive = item !== undefined && (sensitiveDatabaseIds.has(item.databaseId) || inheriting.has(itemId));
    const values =
      item === undefined || resolved.state === "purged" || sensitive
        ? undefined
        : Object.fromEntries(
            entry.changedKeys
              .filter((key) => !relationKeys.get(item.databaseId)?.has(key))
              .map((key) => [key, Object.hasOwn(item.properties, key) ? boundValue(item.properties[key]) : null]),
          );
    const { before, edit, revertedAt, revertConflict: _conflict, ...stored } = entry;
    // Outside its project a shared item's earlier values would tell a former member what the project held.
    const hidden = sensitive || (entry.spaceId !== undefined && item === undefined);
    return {
      ...stored,
      spaceId: entry.spaceId ?? null,
      reviewable: edit !== undefined && !hidden && resolved.state !== "purged",
      revertible:
        edit !== undefined && !edit.irreversible && !hidden && resolved.state !== "purged" && revertedAt === undefined,
      revertedAt: revertedAt ?? null,
      ...(before === undefined || hidden ? {} : { before }),
      resolved: { ...resolved, ...(values === undefined ? {} : { values }) },
    };
  });
  let offset = 0;
  return perMessage.map((messageEntries) => {
    const messageCards = cards.slice(offset, offset + messageEntries.length);
    offset += messageEntries.length;
    return messageCards.length === 0 ? undefined : messageCards;
  });
}

/**
 * The cards of one page with those of shared projects read there, as the member the person is now. A card of a project
 * they are no member of stays as `resolveSempHistoryChanges` answers it outside: purged, with no values.
 */
export async function resolveSharedHistoryChanges(
  pool: Pool,
  userId: string,
  storedChanges: readonly unknown[],
  cards: readonly (SempThreadChange[] | undefined)[],
): Promise<(SempThreadChange[] | undefined)[]> {
  const stored = storedChanges.map(parseStoredChanges);
  const spaceIds = new Set(stored.flat().flatMap((entry) => entry.spaceId ?? []));
  const resolved = [...cards];
  if (spaceIds.size === 0) return resolved;
  for (const project of await listProjectTenants(pool, userId)) {
    if (!spaceIds.has(project.spaceId)) continue;
    const there = stored.map((entries) => entries.filter((entry) => entry.spaceId === project.spaceId));
    let shared: (SempThreadChange[] | undefined)[];
    try {
      shared = await inProjectTenant(userId, project, () =>
        withTransaction(pool, (client) => resolveSempHistoryChanges(client, there)),
      );
    } catch (error) {
      // The membership ended after the list was read.
      if (!(error instanceof NotFoundError) && !(error instanceof ForbiddenError)) throw error;
      continue;
    }
    there.forEach((entries, index) => {
      if (entries.length === 0) return;
      const read = new Map((shared[index] ?? []).map((card) => [card.itemId, card]));
      const ids = new Set(entries.map((entry) => entry.itemId));
      // A card a disabled app module hides in the project is left out.
      const merged = (resolved[index] ?? []).flatMap((card) =>
        ids.has(card.itemId) ? (read.get(card.itemId) ?? []) : card,
      );
      resolved[index] = merged.length === 0 ? undefined : merged;
    });
  }
  return resolved;
}
