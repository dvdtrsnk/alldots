// What becomes of the copies of people and companies when their project comes back: each folds into the original it was
// made from. Nothing of an original's own document is written and no value is overwritten: an empty field is filled from
// the copy and remembered in `project_returned_values`, and what differs, or what somebody wrote on the copy's page,
// stays on a returned page under the original. A copy whose original is gone replaces it, and one that was never a copy
// stays as it is.
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import * as Y from "yjs";
import { readPageBlocks } from "@alldots/block-model";
import { loadModuleCatalogs, type ModuleCatalogs } from "@alldots/module-registry";
import { z } from "zod";
import { getTenantUserLocale } from "../auth/usersStore.js";
import { toManifestLocale } from "../manifest/catalogResolution.js";
import { insertPlannedBlocks } from "../docs/pageMarkdown.js";
import { requireAffectedRows } from "../db/pool.js";
import { ensurePagesDatabase } from "../docs/pagesDatabase.js";
import { requireRowCount } from "./movedRows.js";
import { insertReturnedPage } from "./returnedPagesStore.js";
import { entriesOf, holds, insertReturnedValues, type ReturnedValue } from "./returnedValuesStore.js";
import { queueCopiesOfWrittenItems } from "./sharedCopyQueue.js";

/** When somebody was last in touch: the later of two dates holds, so neither is a difference to note. */
const LAST_CONTACT_KEY = "lastContact";

export interface CopyToFold {
  copyId: string;
  originalId: string;
  /** What a member changed in the copy, without what only a space has. */
  values: Readonly<Record<string, unknown>>;
}

export interface FoldedCopies {
  /** The originals by copy. A copy without one is not listed. */
  originals: Map<string, string>;
  /** The originals that got addresses from their copy. */
  addressed: string[];
  /** By original, one text for each value of its copy that differs. */
  differences: Map<string, string[]>;
}

export async function foldCopies(
  client: PoolClient,
  copies: readonly CopyToFold[],
  projectId: string,
): Promise<FoldedCopies> {
  const addressed: string[] = [];
  const differences = new Map<string, string[]>();
  if (copies.length === 0) return { originals: new Map(), addressed, differences };
  const { rows } = await client.query<{ id: string; database_id: string; properties: Record<string, unknown> }>(
    `SELECT id, database_id, properties FROM items
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE`,
    [copies.map((copy) => copy.originalId)],
  );
  const originals = new Map(rows.map((row) => [row.id, row]));
  const folded = new Map<string, string>();
  for (const copy of copies) {
    const original = originals.get(copy.originalId);
    if (!original) continue;
    folded.set(copy.copyId, copy.originalId);
    const filled: Record<string, unknown> = {};
    const differing: [string, unknown][] = [];
    for (const [key, value] of Object.entries(copy.values)) {
      if (isEmpty(value)) continue;
      const own = original.properties[key];
      if (isEmpty(own)) filled[key] = value;
      else if (key === LAST_CONTACT_KEY) {
        if (typeof own === "string" && typeof value === "string" && value > own) filled[key] = value;
      } else if (!holds(key, own, value)) differing.push([key, value]);
    }
    const columns = await readColumns(client, original.database_id);
    if (Object.keys(filled).length > 0) {
      const result = await client.query(
        `UPDATE items SET properties = properties || $2::jsonb, version = version + 1, updated_at = now()
          WHERE tenant_id = app_tenant_default() AND id = $1`,
        [original.id, JSON.stringify(filled)],
      );
      requireAffectedRows(result, "the fill of an original");
      await insertReturnedValues(client, projectId, returnedValuesOf(original.id, filled, columns));
      // Another project's copy of this original follows it.
      await queueCopiesOfWrittenItems(client, [original.id]);
      if ("emails" in filled) addressed.push(original.id);
    }
    if (differing.length > 0) differences.set(original.id, await describeDifferences(client, columns, differing));
  }
  return { originals: folded, addressed, differences };
}

/** One line for each differing value, with the labels of the owner's language. */
async function describeDifferences(
  client: PoolClient,
  columns: ReadonlyMap<string, Column>,
  differing: readonly [string, unknown][],
): Promise<string[]> {
  const catalogs = await loadCatalogs();
  const catalog = catalogs[toManifestLocale((await getTenantUserLocale(client)) ?? "en")];
  return differing.map(([key, value]) => {
    const column = columns.get(key);
    const scope = `property.${column?.database_key}.${key}`;
    const name = column?.name ?? catalog?.[`${scope}.name`] ?? catalogs.en[`${scope}.name`] ?? key;
    const stored = optionLabels(column?.config);
    const label = (option: string): string =>
      stored.get(option) ??
      catalog?.[`${scope}.option.${option}`] ??
      catalogs.en[`${scope}.option.${option}`] ??
      option;
    return `${name}: ${asText(value, label)}`;
  });
}

interface Column {
  database_key: string | null;
  id: string;
  key: string;
  name: string | null;
  config: unknown;
}

async function readColumns(client: PoolClient, databaseId: string): Promise<Map<string, Column>> {
  const { rows } = await client.query<Column>(
    `SELECT d.key AS database_key, p.id, p.key, p.name, p.config
       FROM properties p JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id
      WHERE p.tenant_id = app_tenant_default() AND p.database_id = $1`,
    [databaseId],
  );
  return new Map(rows.map((row) => [row.key, row]));
}

function returnedValuesOf(
  itemId: string,
  filled: Readonly<Record<string, unknown>>,
  columns: ReadonlyMap<string, Column>,
): ReturnedValue[] {
  return Object.entries(filled).flatMap(([key, value]) => {
    const column = columns.get(key);
    // A date alone says nothing of where it comes from.
    if (key === LAST_CONTACT_KEY || !column) return [];
    return entriesOf(key, value).map((entry) => ({ itemId, propertyId: column.id, value: entry }));
  });
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
}

/** An item of the space, by what a returned page needs of it. */
export interface SpaceItem {
  id: string;
  properties: Readonly<Record<string, unknown>>;
}

export interface ReturnedPagePlan {
  pageId: string;
  originalId: string;
  copyId: string;
  /** Whether somebody wrote, so the copy's document and what is under it come back with the page. */
  written: boolean;
  /** The items under the copy. */
  below: readonly string[];
}

export interface ReturnedPagePlans {
  pages: ReturnedPagePlan[];
  /** The subpages under folded copies that leave with the space. */
  dropped: Set<string>;
}

/**
 * Which folded copies of people and companies leave a returned page: those with a differing value, and those somebody
 * wrote on the page of, or of a subpage of, or made a subpage of. Only then do the pages under the copy come back.
 */
export function planReturnedPages(input: {
  items: readonly SpaceItem[];
  /** Originals by copy, of people and companies. */
  folded: ReadonlyMap<string, string>;
  differences: ReadonlyMap<string, readonly string[]>;
  /** The items whose document somebody wrote to in the space. */
  written: ReadonlySet<string>;
  /** The ids of the subpages the move or a sync made as copies. */
  pageCopies: ReadonlySet<string>;
}): ReturnedPagePlans {
  const children = new Map<string, string[]>();
  for (const item of input.items) {
    const parent = item.properties.parentItemId;
    if (typeof parent !== "string") continue;
    const key = parent.toLowerCase();
    children.set(key, [...(children.get(key) ?? []), item.id]);
  }
  const pages: ReturnedPagePlan[] = [];
  const dropped = new Set<string>();
  for (const [copyId, originalId] of input.folded) {
    const below = new Set<string>();
    for (let level = children.get(copyId) ?? []; level.length > 0;) {
      for (const id of level) below.add(id);
      level = level.flatMap((id) => children.get(id) ?? []).filter((id) => !below.has(id));
    }
    const written =
      [copyId, ...below].some((id) => input.written.has(id)) || [...below].some((id) => !input.pageCopies.has(id));
    if (written || input.differences.has(originalId)) {
      pages.push({ pageId: randomUUID(), originalId, copyId, written, below: [...below] });
    }
    if (!written) for (const id of below) dropped.add(id);
  }
  return { pages, dropped };
}

/**
 * Makes the Pages item of each returned page under its original, in the original's trash epoch when it is in one, and
 * moves the pages coming back with a trashed original into that epoch too.
 */
export async function createReturnedPages(
  client: PoolClient,
  plans: readonly ReturnedPagePlan[],
  page: { title: string; ownerUserId: string },
): Promise<void> {
  if (plans.length === 0) return;
  const databaseId = (await ensurePagesDatabase(client)).id;
  for (const plan of plans) {
    const { rows } = await client.query<{ deleted_at: string | null }>(
      "SELECT deleted_at::text FROM items WHERE tenant_id = app_tenant_default() AND id = $1",
      [plan.originalId],
    );
    const deletedAt = rows[0]?.deleted_at ?? null;
    requireRowCount(
      await client.query(
        `INSERT INTO items (id, database_id, properties, deleted_at, created_by, last_edited_by)
         VALUES ($1, $2, jsonb_build_object('title', $3::text, 'parentItemId', $4::text), $5::timestamptz, $6, $6)`,
        [plan.pageId, databaseId, page.title, plan.originalId, deletedAt, page.ownerUserId],
      ),
      1,
      "items returned page",
    );
    await insertReturnedPage(client, plan.pageId, plan.originalId);
    if (deletedAt === null) continue;
    const { rows: live } = await client.query<{ id: string }>(
      `SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND deleted_at IS NULL
        FOR NO KEY UPDATE`,
      [plan.below],
    );
    if (live.length === 0) continue;
    requireAffectedRows(
      await client.query(
        "UPDATE items SET deleted_at = $2::timestamptz WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
        [live.map((row) => row.id), deletedAt],
      ),
      "items returned with a trashed original",
    );
  }
}

/** One text block for each differing value, after what the returned page holds. */
export async function noteDifferences(
  client: PoolClient,
  plans: readonly ReturnedPagePlan[],
  differences: ReadonlyMap<string, readonly string[]>,
): Promise<void> {
  for (const plan of plans) {
    const texts = differences.get(plan.originalId);
    if (!texts) continue;
    const blocks = texts.map((text) => ({ id: randomUUID(), type: "text" as const, text }));
    await insertPlannedBlocks(client, { id: plan.pageId }, "system", (doc: Y.Doc) => ({
      afterId:
        readPageBlocks(doc)
          .filter((b) => !b.synthetic && b.id !== null)
          .at(-1)?.id ?? null,
      blocks,
    }));
  }
}

let catalogsPromise: Promise<ModuleCatalogs> | undefined;
/** The labels of the seeded columns and options; a failed load is tried again by the next call. */
function loadCatalogs(): Promise<ModuleCatalogs> {
  catalogsPromise ??= loadModuleCatalogs(new URL("../seed/seedTenDatabases.js", import.meta.url).href).catch(
    (error: unknown) => {
      catalogsPromise = undefined;
      throw error;
    },
  );
  return catalogsPromise;
}

const optionsSchema = z.object({ options: z.array(z.object({ key: z.string(), label: z.string().optional() })) });

function optionLabels(config: unknown): ReadonlyMap<string, string> {
  const parsed = optionsSchema.safeParse(config);
  if (!parsed.success) return new Map();
  return new Map(parsed.data.options.flatMap(({ key, label }) => (label === undefined ? [] : [[key, label]])));
}

/** A value as a person reads it: a selected option by its label. */
function asText(value: unknown, label: (option: string) => string): string {
  if (typeof value === "string") return label(value);
  if (Array.isArray(value)) return value.map((entry) => asText(entry, label)).join(", ");
  return JSON.stringify(value);
}
