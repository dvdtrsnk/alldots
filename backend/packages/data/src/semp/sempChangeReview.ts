/**
 * What one reply changed in one item, drawn on demand, and the undo of everything a reply changed. Both read the
 * entries stored on the message and reach a shared project as the member the person is now.
 */
import { DateTime } from "luxon";
import type { Pool, PoolClient } from "pg";
import { readPageBlocks } from "@alldots/block-model";
import { resolveCatalogLabel } from "@alldots/module-registry";
import type { SempCreatedState, SempChangeReview, SempRevertResult } from "@alldots/shared";
import { listAppModuleHiddenItemIds } from "../appModules/appModuleHiddenItems.js";
import { getDatabase } from "../chokePoint/databasesStore.js";
import { getItemsByIdsIncludingDeleted } from "../chokePoint/itemsStore.js";
import { listPropertiesByDatabase, listPropertiesByIds } from "../chokePoint/propertiesStore.js";
import { withSavepoint, withTransaction } from "../db/pool.js";
import { loadDocWithClient } from "../docs/docPersistence.js";
import { getDocByItemId } from "../docs/docsStore.js";
import { isSensitiveItemContent } from "../docs/sensitiveItemContent.js";
import { ChokePointError, ForbiddenError, NotFoundError } from "../errors.js";
import { getCatalogResolver } from "../inbox/proposalChanges.js";
import {
  resolveProperty,
  toManifestLocale,
  type CatalogResolver,
  type ResolvedProperty,
} from "../manifest/catalogResolution.js";
import { publishSempThreadInvalidation } from "../realtimeHook.js";
import { getSystemTimezone } from "../systemSettings.js";
import type { PropertyRow } from "../types.js";
import { inProjectTenant, listProjectTenants } from "./chatReach.js";
import { parseStoredChanges } from "./sempChangeHistory.js";
import { revertSempChange, type SempCameAlong, type SempRevertContext } from "./sempChangeRevert.js";
import type { SempReplyChange } from "./sempReplyChanges.js";
import { getSempCatalogs } from "./sempReplyErrors.js";
import { buildReviewSegments, type SempReviewSegment } from "./sempReviewSegments.js";

interface StoredMessage {
  threadId: string;
  tenantId: string;
  changes: unknown;
  locale: string;
}

async function readMessage(client: PoolClient, messageId: string, lock: boolean): Promise<StoredMessage> {
  const { rows } = await client.query<{
    thread_id: string;
    tenant_id: string;
    changes: unknown;
    locale: string | null;
  }>(
    `SELECT m.thread_id, m.tenant_id, m.changes,
            (SELECT u.locale FROM users u WHERE u.tenant_id = (SELECT app_tenant_default())) AS locale
       FROM semp_messages m WHERE m.id = $1${lock ? " FOR UPDATE OF m" : ""}`,
    [messageId],
  );
  const row = rows[0];
  if (!row) throw new NotFoundError("Message not found");
  return { threadId: row.thread_id, tenantId: row.tenant_id, changes: row.changes, locale: row.locale ?? "cs" };
}

/** Runs `work` in the tenant that holds the entry; `null` when the person is no member of its project (any more). */
async function inEntryTenant<T>(
  pool: Pool,
  userId: string,
  spaceId: string | undefined,
  write: boolean,
  work: () => Promise<T>,
): Promise<T | null> {
  if (spaceId === undefined) return work();
  const project = (await listProjectTenants(pool, userId)).find((entry) => entry.spaceId === spaceId);
  if (!project || (write && project.role === "viewer")) return null;
  try {
    return await inProjectTenant(userId, project, work);
  } catch (error) {
    // The membership ended after the list was read.
    if (error instanceof NotFoundError || error instanceof ForbiddenError) return null;
    throw error;
  }
}

/** A day, or a day and time with an offset, which names one instant. */
const PLAIN_DAY = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;

/** How the person reads a date: their language and time zone. */
interface Reader {
  locale: string;
  timezone: string;
}

function displayDate(value: string, { locale, timezone }: Reader): string {
  const day = PLAIN_DAY.test(value);
  if (!day && !INSTANT.test(value)) return value;
  const date = DateTime.fromISO(value.replace(" ", "T"), { zone: "utc" });
  if (!date.isValid) return value;
  return new Intl.DateTimeFormat(toManifestLocale(locale), {
    dateStyle: "medium",
    ...(day ? { timeZone: "UTC" } : { timeStyle: "short", timeZone: timezone }),
  }).format(date.toJSDate());
}

interface BooleanLabels {
  yes: string;
  no: string;
}

async function booleanLabels(locale: string): Promise<BooleanLabels> {
  const catalogs = await getSempCatalogs();
  const own = catalogs[toManifestLocale(locale)];
  const label = (key: string) => resolveCatalogLabel(null, own, catalogs.en, key);
  return { yes: label("review.yes"), no: label("review.no") };
}

function displayValue(
  value: unknown,
  property: ResolvedProperty | undefined,
  reader: Reader,
  labelsOfBoolean: BooleanLabels,
): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "boolean") return value ? labelsOfBoolean.yes : labelsOfBoolean.no;
  const labels = new Map(property?.options?.map((option) => [option.key, option.label]));
  const text = (entry: unknown): string => {
    if (typeof entry !== "string") return JSON.stringify(entry);
    return property?.type === "date" ? displayDate(entry, reader) : (labels.get(entry) ?? entry);
  };
  if (Array.isArray(value)) return value.length === 0 ? null : value.map(text).join(", ");
  return text(value);
}

/** Names and option labels of a database's properties as the person reads them, by property key. */
async function resolvedProperties(
  client: PoolClient,
  resolver: CatalogResolver,
  databaseId: string,
  locale: string,
): Promise<Map<string, ResolvedProperty>> {
  const database = await getDatabase(client, databaseId);
  const catalogs = await resolver.getCatalogsForDbKey(database?.key ?? null);
  const definitions = await listPropertiesByDatabase(client, databaseId);
  return new Map(
    definitions.map((property) => [
      property.key,
      resolveProperty(property, database?.key ?? null, catalogs, toManifestLocale(locale)),
    ]),
  );
}

function titleOf(properties: Record<string, unknown>, definitions: readonly PropertyRow[]): string | null {
  const key = definitions.find((property) => property.type === "title")?.key;
  const value = key === undefined ? undefined : properties[key];
  const title = typeof value === "string" ? value : properties.name;
  return typeof title === "string" ? title : null;
}

async function relationRows(
  client: PoolClient,
  resolver: CatalogResolver,
  entry: SempReplyChange,
  locale: string,
): Promise<SempChangeReview["properties"]> {
  const relations = entry.edit?.relations ?? [];
  if (relations.length === 0) return [];
  const targetIds = [...new Set(relations.map((r) => r.targetItemId))];
  // A link to what a switched-off app module holds is not told at all.
  const hidden = await listAppModuleHiddenItemIds(client, targetIds, { lock: "" });
  const shown = relations.filter((relation) => !hidden.has(relation.targetItemId));
  const definitions = await listPropertiesByIds(client, [...new Set(shown.map((r) => r.relationPropertyId))]);
  const targets = await getItemsByIdsIncludingDeleted(
    client,
    targetIds.filter((id) => !hidden.has(id)),
  );
  const titles = new Map<string, string>();
  for (const target of targets) {
    if (await isSensitiveItemContent(client, target.id)) continue;
    const title = titleOf(target.properties, await listPropertiesByDatabase(client, target.databaseId));
    if (title !== null) titles.set(target.id, title);
  }
  const names = new Map<string, string>();
  for (const databaseId of new Set(definitions.map((definition) => definition.databaseId))) {
    for (const property of (await resolvedProperties(client, resolver, databaseId, locale)).values()) {
      names.set(property.id, property.name);
    }
  }
  return shown.map((relation) => {
    const property = definitions.find((definition) => definition.id === relation.relationPropertyId);
    const title = titles.get(relation.targetItemId) ?? null;
    return {
      key: property?.key ?? "relation",
      label: names.get(relation.relationPropertyId) ?? property?.key ?? "relation",
      before: relation.op === "delete" ? title : null,
      after: relation.op === "put" ? title : null,
    };
  });
}

async function readSegments(client: PoolClient, entry: SempReplyChange): Promise<SempReviewSegment[]> {
  const doc = await getDocByItemId(client, entry.itemId);
  if (doc?.kind !== "page") return [];
  const loaded = await loadDocWithClient(client, doc.id);
  try {
    const change = entry.change === "revised" ? "updated" : entry.change;
    return buildReviewSegments(change, readPageBlocks(loaded), entry.edit?.blocks ?? []);
  } finally {
    loaded.destroy();
  }
}

async function readReview(
  client: PoolClient,
  resolver: CatalogResolver,
  entry: SempReplyChange,
  reader: Reader,
): Promise<SempChangeReview> {
  const notFound = () => new NotFoundError("Change not found");
  const hidden = await listAppModuleHiddenItemIds(client, [entry.itemId], { lock: "" });
  if (hidden.has(entry.itemId)) throw notFound();
  const [item] = await getItemsByIdsIncludingDeleted(client, [entry.itemId]);
  if (!item || item.databaseId !== entry.databaseId) throw notFound();
  if (await isSensitiveItemContent(client, item.id)) throw notFound();
  const database = await getDatabase(client, item.databaseId);
  const definitions = await listPropertiesByDatabase(client, item.databaseId);
  const byKey = await resolvedProperties(client, resolver, item.databaseId, reader.locale);
  const title = titleOf(item.properties, definitions);
  const titleKey = definitions.find((property) => property.type === "title")?.key;
  const booleans = await booleanLabels(reader.locale);
  const values =
    entry.change === "created"
      ? entry.changedKeys.map((key) => [key, { before: null, after: item.properties[key] }] as const)
      : Object.entries(entry.edit?.properties ?? {});
  const properties = values.flatMap(([key, { before, after }]) => {
    const property = byKey.get(key);
    // Relation values live in the edges, listed below.
    if (property?.type === "relation" || (entry.change === "created" && key === titleKey)) return [];
    const row = {
      key,
      label: property?.name ?? key,
      before: displayValue(before, property, reader, booleans),
      after: displayValue(after, property, reader, booleans),
    };
    return row.before === null && row.after === null ? [] : [row];
  });
  return {
    itemId: entry.itemId,
    databaseId: entry.databaseId,
    databaseKey: database?.key ?? database?.ownerModuleId ?? null,
    spaceId: entry.spaceId ?? null,
    title,
    change: entry.change === "revised" ? "updated" : entry.change,
    revertible: entry.revertedAt === undefined && entry.edit?.irreversible !== true,
    revertedAt: entry.revertedAt ?? null,
    properties: [...properties, ...(await relationRows(client, resolver, entry, reader.locale))],
    segments: await readSegments(client, entry),
  };
}

export async function readSempChangeReview(
  pool: Pool,
  userId: string,
  messageId: string,
  itemId: string,
): Promise<SempChangeReview> {
  // Read in the person's own tenant: a change in a shared project is still shown in their language and time zone.
  const { message, timezone } = await withTransaction(pool, async (client) => ({
    message: await readMessage(client, messageId, false),
    timezone: await getSystemTimezone(client),
  }));
  const entry = parseStoredChanges(message.changes).find((change) => change.itemId === itemId);
  if (!entry?.edit) throw new NotFoundError("Change not found");
  const resolver = await getCatalogResolver();
  const review = await inEntryTenant(pool, userId, entry.spaceId, false, () =>
    withTransaction(pool, (client) => readReview(client, resolver, entry, { locale: message.locale, timezone })),
  );
  if (!review) throw new NotFoundError("Change not found");
  return review;
}

type Outcome = "reverted" | "cameAlong" | "inTrash" | "changedSince" | "notRevertible" | "refused";

/** A refused write rolls back its own entry only, so the other entries of the reply are still undone. */
async function revertInSavepoint(
  client: PoolClient,
  entry: SempReplyChange,
  context: SempRevertContext,
): Promise<Outcome> {
  const { edit } = entry;
  if (!edit || edit.irreversible) return "notRevertible";
  try {
    const complete = await withSavepoint(client, () => revertSempChange(client, { ...entry, edit }, context));
    // An item that moved or was deleted for good is left unmarked, for nothing of the change was undone.
    if (complete === "gone") return "refused";
    if (complete === "cameAlong" || complete === "inTrash") return complete;
    return complete ? "reverted" : "changedSince";
  } catch (error) {
    if (!(error instanceof ChokePointError)) throw error;
    // The savepoint took back all of the entry's writes, so it is left unmarked and can be undone later.
    return "refused";
  }
}

/** What came along with a write first, then the state each created or restored item's own entry ends with. */
function broughtByReply(entries: readonly SempReplyChange[]): Map<string, SempCreatedState | null> {
  const states = new Map<string, SempCreatedState | null>();
  for (const entry of entries) {
    for (const { itemId, state } of entry.edit?.created?.brought ?? []) states.set(itemId, state ?? null);
  }
  for (const { itemId, change, edit } of entries) {
    if (change !== "created" && change !== "restored") continue;
    if (!edit || edit.irreversible) states.set(itemId, null);
    else if (edit.created) states.set(itemId, edit.created);
  }
  return states;
}

/** What came along with the created or restored items, as it was then. */
function cameAlong(entries: readonly SempReplyChange[]): Map<string, SempCameAlong> {
  return new Map(
    entries.flatMap(({ change, edit }) =>
      (edit?.created?.brought ?? []).map(
        ({ itemId, state }) => [itemId, { state: state ?? null, copied: change === "created" }] as const,
      ),
    ),
  );
}

/**
 * The order of an undo: backwards, but what the reply wrote in items that came along with another one first, so that
 * they hold what they came with when the undo of that other one looks at them. One with links keeps its place, as the
 * order of links across items matters.
 */
function undoOrder(entries: readonly SempReplyChange[]): SempReplyChange[] {
  const along = cameAlong(entries);
  const isFirst = ({ itemId, change, edit }: SempReplyChange) =>
    change === "updated" && along.has(itemId) && edit?.relations === undefined;
  const backwards = [...entries].reverse();
  return [...backwards.filter(isFirst), ...backwards.filter((entry) => !isFirst(entry))];
}

/** Whether the item came along with one whose undo is done. */
function cameWithUndone(entries: readonly SempReplyChange[], { itemId, spaceId }: SempReplyChange): boolean {
  return entries.some(
    (other) =>
      other.spaceId === spaceId &&
      other.revertedAt !== undefined &&
      other.revertConflict === undefined &&
      other.edit?.created?.brought?.some((item) => item.itemId === itemId),
  );
}

/** Whether the item of an entry is in the trash now. */
async function isInTrash(pool: Pool, home: PoolClient, entry: SempReplyChange, userId: string): Promise<boolean> {
  const read = async (client: PoolClient) => {
    const [item] = await getItemsByIdsIncludingDeleted(client, [entry.itemId]);
    return item !== undefined && item.deletedAt !== null;
  };
  if (entry.spaceId === undefined) return withSavepoint(home, () => read(home));
  return (await inEntryTenant(pool, userId, entry.spaceId, false, () => withTransaction(pool, read))) ?? false;
}

async function revertEntry(
  pool: Pool,
  home: PoolClient,
  entry: SempReplyChange,
  userId: string,
  entries: readonly SempReplyChange[],
): Promise<Outcome> {
  const context: SempRevertContext = {
    writer: { writerKind: "user", onBehalfOfUserId: userId },
    userId,
    linkedByReply: (itemId) =>
      new Set(
        entries
          .filter((other) => other.edit?.relations?.some((link) => link.op === "put" && link.targetItemId === itemId))
          .map((other) => other.itemId),
      ),
    madeByReply: new Map(
      entries
        .filter(({ change, spaceId }) => (change === "created" || change === "restored") && spaceId === entry.spaceId)
        .map((other) => [other.itemId, other]),
    ),
    broughtByReply: broughtByReply(entries.filter((other) => other.spaceId === entry.spaceId)),
    cameAlong: cameAlong(entries.filter((other) => other.spaceId === entry.spaceId)),
  };
  if (entry.spaceId === undefined) return revertInSavepoint(home, entry, context);
  const outcome = await inEntryTenant(pool, userId, entry.spaceId, true, () =>
    withTransaction(pool, (client) => revertInSavepoint(client, entry, context)),
  );
  // No outcome means the person may not write in the entry's project.
  return outcome ?? "refused";
}

function resultOf(entries: readonly SempReplyChange[], fallback: string): SempRevertResult {
  return {
    revertedAt: entries.find((entry) => entry.revertedAt !== undefined)?.revertedAt ?? fallback,
    reverted: entries.filter((e) => e.revertedAt !== undefined && e.revertConflict === undefined).map((e) => e.itemId),
    conflicts: entries.flatMap((entry) =>
      entry.revertConflict === undefined ? [] : [{ itemId: entry.itemId, reason: entry.revertConflict }],
    ),
  };
}

/**
 * Undoes everything the reply changed: backwards, but for what `undoOrder` puts first and for what is found in the trash,
 * which is tried again at the end. The message row lock makes a repeated or concurrent call find
 * the entries already marked and answer what the first one did. An entry with no inverse is reported and left unmarked.
 * A failure part way keeps the marks of what was undone before it, some of it committed in a shared project, and then
 * fails the call.
 */
export async function revertSempReply(pool: Pool, userId: string, messageId: string): Promise<SempRevertResult> {
  let failure: { error: unknown } | undefined;
  const result = await withTransaction(pool, async (client) => {
    const message = await readMessage(client, messageId, true);
    const entries = parseStoredChanges(message.changes);
    if (entries.length === 0) throw new NotFoundError("The message changed nothing");
    const revertedAt = new Date().toISOString();
    const skipped: SempRevertResult["conflicts"] = [];
    let wrote = false;
    const order = undoOrder(entries);
    const inTrash = new Set<SempReplyChange>();
    for (const entry of order) {
      if (entry.revertedAt !== undefined) continue;
      let outcome: Outcome;
      try {
        outcome = await revertEntry(pool, client, entry, userId, entries);
      } catch (error) {
        failure = { error };
        break;
      }
      if (outcome === "notRevertible" || outcome === "refused") {
        skipped.push({ itemId: entry.itemId, reason: outcome });
        continue;
      }
      if (outcome === "inTrash" && !inTrash.has(entry)) {
        // The undo of the deletion that took it there comes later and may bring it back, also what the reply made.
        inTrash.add(entry);
        order.push(entry);
        continue;
      }
      wrote = true;
      entry.revertedAt = revertedAt;
      const undone = outcome === "reverted" || (outcome === "inTrash" && entry.change !== "updated");
      if (!undone) entry.revertConflict = "changedSince";
    }
    // What came along was in the trash or not there before the reply, so it is undone once it is in the trash. That can
    // take a later call, when the undo of the item it came with was refused in an earlier one.
    for (const entry of entries) {
      if (failure || entry.revertConflict === undefined || !cameWithUndone(entries, entry)) continue;
      try {
        if (!(await isInTrash(pool, client, entry, userId))) continue;
        delete entry.revertConflict;
        wrote = true;
      } catch (error) {
        failure = { error };
      }
    }
    if (wrote) {
      const updated = await client.query(
        "UPDATE semp_messages SET changes = $2::jsonb, updated_at = now() WHERE id = $1",
        [messageId, JSON.stringify(entries)],
      );
      if (updated.rowCount !== 1) throw new NotFoundError("Message not found");
      publishSempThreadInvalidation(client, message.tenantId, message.threadId);
    }
    const result = resultOf(entries, revertedAt);
    return {
      ...result,
      conflicts: [...result.conflicts, ...skipped],
    };
  });
  if (failure) throw failure.error;
  return result;
}
