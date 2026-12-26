// Makes the complete copy of a person or company of a personal tenant in a project's space, and afterwards takes the
// changes of the original into it: each value the copy still has as it was last taken, the notes page one way, and the
// companies of a person. Nothing is written to an original. One transaction in both tenants does a whole run, so a run
// that stops leaves no trace and a repeated one finds nothing to do.
import { isDeepStrictEqual } from "node:util";
import * as Y from "yjs";
import type { PoolClient } from "pg";
import { z } from "zod";
import { createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import { adoptPropertyOptionWithClient } from "../chokePoint/propertyOps.js";
import { createRelationIfAbsentWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import { lockItemById, writeComputed } from "../chokePoint/itemsStore.js";
import { getDocByItemId, getOrCreateDoc } from "../docs/docsStore.js";
import { mutateDocWithClient } from "../docs/docPersistence.js";
import { ensurePagesDatabase } from "../docs/pagesDatabase.js";
import { LAST_CONTACT_FLOOR_KEY, LAST_CONTACT_PROPERTY_KEY } from "../people/lastContactKeys.js";
import { PAGES_MODULE_ID } from "../seed/pagesModuleKey.js";
import { COMPANIES_MODULE_ID, PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getSelfPersonId } from "../selfPerson.js";
import { COMPANY_EDGES_KEY, ORIGINAL_VALUES_KEY } from "./copyRecordKeys.js";
import { deleteCopyRow, lockCopyRows, recordCopy, saveCopyBase, type CopyRow } from "./copiesStore.js";
import type { InTenant } from "./moveBetweenOwnTenants.js";
import { encodeDoc, listSubpageTree, presentState, repointPageBlocks } from "./pageDocs.js";
import { readSystemSchema, requireDatabaseId, type SystemSchema } from "./systemSchema.js";

const companyEdgesSchema = z.record(z.uuid(), z.uuid());
const usedOptionSchema = z.looseObject({ key: z.string(), label: z.string().optional() });
const originalValuesSchema = z.record(z.string(), z.unknown());

/** Stands in `companyEdges` for an edge a member made themselves, which is not removed with the original's. */
const MEMBERS_EDGE = "00000000-0000-0000-0000-000000000000";

const COPY_DATABASES = { person: PEOPLE_MODULE_ID, company: COMPANIES_MODULE_ID } as const;

export type RecordKind = keyof typeof COPY_DATABASES;

export interface CopyRun {
  readonly client: PoolClient;
  readonly inTenant: InTenant;
  readonly personalTenantId: string;
  readonly spaceTenantId: string;
}

/** What of an original may cross, read in its own tenant. */
export interface Original {
  kind: RecordKind;
  id: string;
  /** Every value but, of the owner's own person, all but the name. */
  values: Record<string, unknown>;
  /** The options of selects the values use. */
  options: { database: string; property: string; key: string; option: string }[];
  /** Of a person: the companies it is linked to, and whether each is live. */
  companies: { id: string; live: boolean }[];
  /** The notes page and the live subpages under it, parents before their subpages. */
  pages: { itemId: string; parentId: string | null; title: unknown; state: Uint8Array | null }[];
}

/**
 * A live person or company of the tenant in scope; `null` when it is gone, in the trash or neither. `selfPerson` is
 * read by name alone, without companies or notes.
 */
export async function readOriginal(client: PoolClient, id: string): Promise<Original | null> {
  const schema = await readSystemSchema(client);
  const { rows } = await client.query<{ database_id: string; properties: Record<string, unknown> }>(
    `SELECT database_id, properties FROM items
      WHERE tenant_id = app_tenant_default() AND id = $1 AND deleted_at IS NULL`,
    [id],
  );
  const item = rows[0];
  if (!item) return null;
  const kind = (["person", "company"] as const).find(
    (candidate) => schema.databases.get(COPY_DATABASES[candidate]) === item.database_id,
  );
  if (!kind) return null;
  const self = kind === "person" && (await getSelfPersonId(client)) === id;
  const values = self ? { name: item.properties.name } : item.properties;
  return {
    kind,
    id,
    values,
    options: await readOptions(client, item.database_id, COPY_DATABASES[kind], values),
    companies: kind === "person" && !self ? await readCompanies(client, schema, id) : [],
    pages: self ? [] : await readPages(client, id),
  };
}

async function readOptions(
  client: PoolClient,
  databaseId: string,
  databaseKey: string,
  values: Readonly<Record<string, unknown>>,
): Promise<Original["options"]> {
  const { rows } = await client.query<{ property: string; key: string; option: string }>(
    `SELECT p.key AS property, option.value ->> 'key' AS key, option.value::text AS option
       FROM properties p CROSS JOIN LATERAL jsonb_array_elements(coalesce(p.config -> 'options', '[]')) option
      WHERE p.tenant_id = app_tenant_default() AND p.database_id = $1 AND p.type IN ('select', 'multi_select')`,
    [databaseId],
  );
  return rows.flatMap((row) => {
    const value = values[row.property];
    const used = value === row.key || (Array.isArray(value) && value.includes(row.key));
    return used ? [{ database: databaseKey, ...row }] : [];
  });
}

/**
 * Trashed companies too: an edge to one is not an unlink. Their rows stay locked, so a company is copied once and a
 * write of it either comes before the copy or finds it recorded.
 */
async function readCompanies(
  client: PoolClient,
  schema: SystemSchema,
  personId: string,
): Promise<Original["companies"]> {
  const definition = schema.properties.get("people.companies")?.definition;
  if (!definition) return [];
  // Column names, one of two literals.
  const [mine, theirs] = definition.side === "a" ? ["item_a", "item_b"] : ["item_b", "item_a"];
  const { rows } = await client.query<{ id: string; live: boolean }>(
    `SELECT i.id, i.deleted_at IS NULL AS live FROM item_relations edge
       JOIN items i ON i.tenant_id = edge.tenant_id AND i.id = edge.${theirs}
      WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $1 AND edge.${mine} = $2
      ORDER BY i.id FOR NO KEY UPDATE OF i`,
    [definition.id, personId],
  );
  return rows;
}

/** The present content of the pages, after garbage collection: nothing that was typed and deleted. */
async function readPages(client: PoolClient, rootId: string): Promise<Original["pages"]> {
  const ids = await listSubpageTree(client, [rootId]);
  const { rows } = await client.query<{ id: string; parent_id: string; title: unknown }>(
    `SELECT id, lower(properties ->> 'parentItemId') AS parent_id, properties -> 'title' AS title
       FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])`,
    [ids],
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  const pages = [{ itemId: rootId, parentId: null as string | null, title: null as unknown }];
  // The tree lists a parent before what is under it.
  for (const id of ids) {
    const row = byId.get(id);
    if (row) pages.push({ itemId: id, parentId: row.parent_id, title: row.title });
  }
  const result: Original["pages"] = [];
  for (const page of pages) {
    const doc = await getDocByItemId(client, page.itemId);
    const state = doc?.kind === "page" ? (await presentState(client, doc.id, { marked: false })).state : null;
    result.push({ ...page, state });
  }
  return result;
}

/** Whether there is anything a member could read on the notes page or under it. */
export function hasNotes(original: Original): boolean {
  if (original.pages.length > 1) return true;
  const state = original.pages[0]?.state;
  if (!state) return false;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return doc.getArray("order").length > 0;
  } finally {
    doc.destroy();
  }
}

/**
 * Makes the copy of an original that has none, with its notes and, of a person, the copies of its live companies, and
 * records it in the original's tenant. Returns the copy's id.
 */
export async function makeCopy(run: CopyRun, original: Original): Promise<string> {
  const { client, inTenant, spaceTenantId, personalTenantId } = run;
  const companyIds = original.companies.filter((company) => company.live).map((company) => company.id);
  const companies = new Map<string, string>();
  for (const id of companyIds) companies.set(id, await ensureCompanyCopy(run, id));

  const { copyId, values } = await inTenant(spaceTenantId, (space) => createCopy(space, original));
  const edges = await inTenant(spaceTenantId, (space) => linkCompanies(space, copyId, [...companies], {}));
  const base: Record<string, unknown> = { ...values };
  if (original.kind === "person") base[COMPANY_EDGES_KEY] = edges;
  await inTenant(personalTenantId, () =>
    recordCopy(client, spaceTenantId, { kind: original.kind, originalId: original.id, copyId, base }),
  );
  await syncPages(run, original, copyId);
  return copyId;
}

/**
 * For a copy made anew after the old one was purged: forgets the copied subpages, which were under the old copy, and
 * the companies whose copies were purged too, so the new copy gets them again. A company copy in the trash is kept.
 */
export async function forgetPurgedParts(run: CopyRun, original: Original): Promise<void> {
  const { client, inTenant, spaceTenantId, personalTenantId } = run;
  const ids = [
    ...original.pages.slice(1).map((page) => page.itemId),
    ...original.companies.map((company) => company.id),
  ];
  const rows = await inTenant(personalTenantId, () => lockCopyRows(client, spaceTenantId, ids));
  if (rows.size === 0) return;
  const there = await inTenant(spaceTenantId, async () => {
    const found = await client.query<{ id: string }>(
      "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
      [[...rows.values()].map((row) => row.copyId)],
    );
    return new Set(found.rows.map((row) => row.id));
  });
  await inTenant(personalTenantId, async () => {
    for (const [originalId, row] of rows) {
      if (row.kind === "page" || !there.has(row.copyId)) await deleteCopyRow(client, spaceTenantId, originalId);
    }
  });
}

async function ensureCompanyCopy(run: CopyRun, originalId: string): Promise<string> {
  const { client, inTenant, spaceTenantId, personalTenantId } = run;
  const found = await inTenant(personalTenantId, async () => ({
    row: (await lockCopyRows(client, spaceTenantId, [originalId])).get(originalId),
    original: await readOriginal(client, originalId),
  }));
  const { row } = found;
  if (row) {
    const there = await inTenant(spaceTenantId, async () => {
      const { rows } = await client.query("SELECT 1 FROM items WHERE tenant_id = app_tenant_default() AND id = $1", [
        row.copyId,
      ]);
      return rows.length > 0;
    });
    if (there) return row.copyId;
    await inTenant(personalTenantId, () => deleteCopyRow(client, spaceTenantId, originalId));
  }
  if (!found.original) throw new Error("A linked company is gone while it was copied");
  return makeCopy(run, found.original);
}

/** The values the space has a property for, with `lastContact` the floor its recompute keeps. */
async function createCopy(
  client: PoolClient,
  original: Original,
): Promise<{ copyId: string; values: Record<string, unknown> }> {
  const databaseKey = COPY_DATABASES[original.kind];
  const schema = await readSystemSchema(client);
  const values = await withSpaceOptions(client, schema, original);
  const databaseId = requireDatabaseId(schema, databaseKey);
  const properties = Object.fromEntries(
    Object.entries(values).filter(([key, value]) => value !== null && schema.properties.has(`${databaseKey}.${key}`)),
  );
  const item = await createItemWithClient(
    client,
    { databaseId, properties },
    { allowedSystemKeys: [LAST_CONTACT_PROPERTY_KEY], systemOwnerProcess: PEOPLE_MODULE_ID },
  );
  await writeFloor(client, databaseId, item.id, original.values[LAST_CONTACT_PROPERTY_KEY]);
  return { copyId: item.id, values };
}

/**
 * Gives the space the options the original's values use and returns the values with the space's own keys, without
 * those of a property that takes no further option.
 */
async function withSpaceOptions(
  client: PoolClient,
  schema: SystemSchema,
  original: Original,
): Promise<Record<string, unknown>> {
  const values = { ...original.values };
  for (const used of original.options) {
    const property = schema.properties.get(`${used.database}.${used.property}`);
    if (!property) continue;
    const option = usedOptionSchema.parse(JSON.parse(used.option));
    const key = await adoptPropertyOptionWithClient(client, property.id, option);
    if (key === used.key) continue;
    const value = values[used.property];
    if (Array.isArray(value)) {
      values[used.property] = value.flatMap((entry: unknown) => (entry !== used.key ? [entry] : key ? [key] : []));
    } else values[used.property] = key;
  }
  return values;
}

async function writeFloor(client: PoolClient, databaseId: string, itemId: string, date: unknown): Promise<void> {
  if (typeof date === "string") await writeComputed(client, databaseId, itemId, LAST_CONTACT_FLOOR_KEY, date);
}

/** Adds the edges from the person's copy to company copies; returns `edges` with the id of each it added. */
async function linkCompanies(
  client: PoolClient,
  personCopyId: string,
  companies: readonly (readonly [string, string])[],
  edges: Record<string, string>,
): Promise<Record<string, string>> {
  if (companies.length === 0) return edges;
  const schema = await readSystemSchema(client);
  const property = schema.properties.get("people.companies");
  if (!property) throw new Error("The space has no companies of a person");
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND deleted_at IS NULL`,
    [companies.map(([, copy]) => copy)],
  );
  const live = new Set(rows.map((row) => row.id));
  const linked = { ...edges };
  for (const [original, copy] of companies) {
    if (!live.has(copy)) continue;
    const { edge, inserted } = await createRelationIfAbsentWithClient(client, {
      relationPropertyId: property.id,
      callerItemId: personCopyId,
      targetItemId: copy,
    });
    linked[original] = inserted ? edge.id : MEMBERS_EDGE;
  }
  return linked;
}

/**
 * Takes the original's present values, notes and companies into its copy and moves the base with them. A copy that is
 * in the trash or gone is left alone.
 */
export async function followCopy(run: CopyRun, original: Original, row: CopyRow): Promise<void> {
  const { client, inTenant, spaceTenantId, personalTenantId } = run;
  if (!row.base) throw new Error("A copy of a person or company has no values it was made with");
  const base = { ...row.base };
  const edges = companyEdgesSchema.parse(base[COMPANY_EDGES_KEY] ?? {});
  delete base[COMPANY_EDGES_KEY];
  const originalValues = originalValuesSchema.parse(base[ORIGINAL_VALUES_KEY] ?? {});
  delete base[ORIGINAL_VALUES_KEY];

  const present = await inTenant(spaceTenantId, (space) =>
    mergeValues(space, original, row.copyId, base, originalValues),
  );
  if (!present) return;
  if (Object.keys(originalValues).length > 0) base[ORIGINAL_VALUES_KEY] = originalValues;

  const companies: [string, string][] = [];
  for (const company of original.companies) {
    if (company.live && !(company.id in edges)) companies.push([company.id, await ensureCompanyCopy(run, company.id)]);
  }
  if (original.kind === "person") {
    base[COMPANY_EDGES_KEY] = await inTenant(spaceTenantId, async (space) => {
      const kept = await unlinkCompanies(space, row.copyId, edges, original.companies);
      return linkCompanies(space, row.copyId, companies, kept);
    });
  }
  await inTenant(personalTenantId, () => saveCopyBase(client, spaceTenantId, original.id, base));
  await syncPages(run, original, row.copyId);
}

/** Removes the edges made for companies the original is no longer linked to; a member's own edge is not among them. */
async function unlinkCompanies(
  client: PoolClient,
  personCopyId: string,
  edges: Readonly<Record<string, string>>,
  linked: Original["companies"],
): Promise<Record<string, string>> {
  const still = new Set(linked.map((company) => company.id));
  const kept: Record<string, string> = {};
  const gone: string[] = [];
  for (const [original, edgeId] of Object.entries(edges)) {
    if (still.has(original)) kept[original] = edgeId;
    else gone.push(edgeId);
  }
  if (gone.length === 0) return kept;
  const schema = await readSystemSchema(client);
  const property = schema.properties.get("people.companies");
  if (!property) throw new Error("The space has no companies of a person");
  const { rows } = await client.query<{ item_a: string; item_b: string }>(
    `SELECT item_a, item_b FROM item_relations WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])`,
    [gone],
  );
  for (const edge of rows) {
    await deleteRelationWithClient(client, {
      relationPropertyId: property.id,
      callerItemId: personCopyId,
      targetItemId: edge.item_a === personCopyId ? edge.item_b : edge.item_a,
    });
  }
  return kept;
}

/**
 * Field by field: a value the copy still has as it was taken gets the original's, and one that equals the original's is
 * taken as such again; a value a member changed stays. `lastContact` is the later of the two and never goes back.
 * Changes `base` to what was taken and
 * `seen` to what the original has where the member keeps another value. `false` for a copy that is in the trash or gone.
 */
async function mergeValues(
  client: PoolClient,
  original: Original,
  copyId: string,
  base: Record<string, unknown>,
  seen: Record<string, unknown>,
): Promise<boolean> {
  const databaseKey = COPY_DATABASES[original.kind];
  const schema = await readSystemSchema(client);
  const databaseId = requireDatabaseId(schema, databaseKey);
  const copy = await lockItemById(client, databaseId, copyId);
  if (!copy || copy.deletedAt) return false;

  const values = await withSpaceOptions(client, schema, original);
  const patch: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(values), ...Object.keys(base)])) {
    if (!schema.properties.has(`${databaseKey}.${key}`)) continue;
    const theirs = values[key] ?? null;
    const mine = copy.properties[key] ?? null;
    const taken = base[key] ?? null;
    if (key === LAST_CONTACT_PROPERTY_KEY) {
      const floor = laterDate(taken, theirs);
      if (laterDate(mine, floor) !== mine) patch[key] = floor;
      set(base, key, floor);
    } else if (isDeepStrictEqual(mine, theirs)) {
      set(base, key, theirs);
      delete seen[key];
    } else if (isDeepStrictEqual(mine, Object.hasOwn(seen, key) ? seen[key] : taken)) {
      patch[key] = theirs;
      set(base, key, theirs);
      delete seen[key];
    } else {
      seen[key] = theirs;
    }
  }
  if (Object.keys(patch).length > 0) {
    await updateItemWithClient(
      client,
      { databaseId, itemId: copyId, propertiesPatch: patch },
      {
        allowedSystemKeys: [LAST_CONTACT_PROPERTY_KEY],
        systemOwnerProcess: PEOPLE_MODULE_ID,
        keepVersion: Object.keys(patch).every((key) => key === LAST_CONTACT_PROPERTY_KEY),
      },
    );
  }
  if (original.kind === "person") await writeFloor(client, databaseId, copyId, base[LAST_CONTACT_PROPERTY_KEY]);
  return true;
}

/** The later of two `YYYY-MM-DD` values; a value that is no date is no contact. */
function laterDate(a: unknown, b: unknown): string | null {
  const dates = [a, b].filter((value): value is string => typeof value === "string");
  return dates.sort().at(-1) ?? null;
}

function set(base: Record<string, unknown>, key: string, value: unknown): void {
  if (value === null) delete base[key];
  else base[key] = value;
}

/**
 * The notes page goes one way: what the copy lacks of the original's present content is added to it, and what members
 * wrote there stays. A new subpage is copied under the copy of its parent; a subpage copy that is in the trash or gone
 * is left alone, with what is under it.
 */
async function syncPages(run: CopyRun, original: Original, copyId: string): Promise<void> {
  const { client, inTenant, spaceTenantId, personalTenantId } = run;
  const subpages = original.pages.slice(1);
  if (subpages.length === 0 && !original.pages[0]?.state) return;
  const rows = await inTenant(personalTenantId, () =>
    lockCopyRows(
      client,
      spaceTenantId,
      subpages.map((page) => page.itemId),
    ),
  );
  const copies = new Map<string, string>([[original.id, copyId]]);
  const made: { originalId: string; copyId: string }[] = [];
  await inTenant(spaceTenantId, async (space) => {
    const open: { copy: string; state: Uint8Array }[] = [];
    const rootState = original.pages[0]?.state;
    if (rootState) open.push({ copy: copyId, state: rootState });
    const databaseId = subpages.length === 0 ? null : (await ensurePagesDatabase(space)).id;
    for (const page of subpages) {
      const parent = page.parentId === null ? undefined : copies.get(page.parentId);
      if (parent === undefined || databaseId === null) continue;
      let id = rows.get(page.itemId)?.copyId;
      if (id === undefined) {
        const item = await createItemWithClient(
          space,
          { databaseId, properties: { title: page.title ?? "", parentItemId: parent } },
          { allowedSystemKeys: ["title", "parentItemId"], systemOwnerProcess: PAGES_MODULE_ID },
        );
        id = item.id;
        made.push({ originalId: page.itemId, copyId: id });
      } else if (!(await isLive(space, databaseId, id))) {
        continue;
      }
      copies.set(page.itemId, id);
      if (page.state) open.push({ copy: id, state: page.state });
    }
    // Every subpage has its copy now, so each page block can name it.
    for (const { copy, state } of open) await applyToCopy(space, copy, state, copies);
  });
  await inTenant(personalTenantId, async () => {
    for (const copy of made) await recordCopy(client, spaceTenantId, { kind: "page", ...copy, base: null });
  });
}

async function isLive(client: PoolClient, databaseId: string, itemId: string): Promise<boolean> {
  const item = await lockItemById(client, databaseId, itemId);
  return item !== null && item.deletedAt === null;
}

async function applyToCopy(
  client: PoolClient,
  copyId: string,
  state: Uint8Array,
  copies: ReadonlyMap<string, string>,
): Promise<void> {
  const present = new Y.Doc();
  Y.applyUpdate(present, state);
  try {
    if (!(await getDocByItemId(client, copyId)) && present.getArray("order").length === 0) return;
    const doc = await getOrCreateDoc(client, copyId, "page");
    await mutateDocWithClient(client, doc.id, "system", (copy) => {
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(present, encodeDoc(copy).stateVector));
      repointPageBlocks(copy, copies);
    });
  } finally {
    present.destroy();
  }
}
