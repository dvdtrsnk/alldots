// Makes the complete copy of a person or company of a personal tenant in a project's space, and afterwards takes the
// changes of the original into it: each value the copy still has as it was last taken, the notes page one way, and the
// companies of a person. Nothing is written to an original. A run is three transactions, each in one tenant: it offers
// (records in the tenant of the original what it is about to write, with the ids of what is new), writes the space, and
// confirms. A run that stops is finished from its offer, under the same ids.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Y from "yjs";
import { getBlocksMap, insertBlocks, readPageBlocks } from "@alldots/block-model";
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
import { COMPANY_EDGES_KEY, OFFERED_OPTIONS_KEY, ORIGINAL_VALUES_KEY } from "./copyRecordKeys.js";
import {
  confirmCopyOffer,
  deleteCopyRow,
  lockCopyRows,
  recordCopy,
  saveCopyOffer,
  withdrawCopyOffer,
  type CopyRow,
} from "./copiesStore.js";
import { crossingEdgeSql, readWithheldValues, withoutWithheld } from "./returnedValuesStore.js";
import { encodeDoc, listSubpageTree, presentState, repointPageBlocks } from "./pageDocs.js";
import { readSystemSchema, requireDatabaseId, type SystemSchema } from "./systemSchema.js";

const companyEdgesSchema = z.record(z.uuid(), z.uuid());
const usedOptionSchema = z.looseObject({ key: z.string(), label: z.string().optional() });
const originalValuesSchema = z.record(z.string(), z.unknown());
const offeredOptionsSchema = z.array(
  z.object({ database: z.string(), property: z.string(), key: z.string(), option: z.string() }),
);

/** Stands in `companyEdges` for an edge a member made themselves, which is not removed with the original's. */
const MEMBERS_EDGE = "00000000-0000-0000-0000-000000000000";

const COPY_DATABASES = { person: PEOPLE_MODULE_ID, company: COMPANIES_MODULE_ID } as const;

export type RecordKind = keyof typeof COPY_DATABASES;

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
 * What may cross to the project of `projectId` of a live person or company of the tenant in scope; `null` when it is
 * gone, in the trash or neither. `selfPerson` is read by name alone, without companies or notes. Its row stays locked,
 * so no return and no write of it or its links comes between the reads.
 */
export async function readOriginal(client: PoolClient, id: string, projectId: string | null): Promise<Original | null> {
  const schema = await readSystemSchema(client);
  const { rows } = await client.query<{ database_id: string; properties: Record<string, unknown> }>(
    `SELECT database_id, properties FROM items
      WHERE tenant_id = app_tenant_default() AND id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE`,
    [id],
  );
  const item = rows[0];
  if (!item) return null;
  const kind = (["person", "company"] as const).find(
    (candidate) => schema.databases.get(COPY_DATABASES[candidate]) === item.database_id,
  );
  if (!kind) return null;
  const self = kind === "person" && (await getSelfPersonId(client)) === id;
  const withheld = await readWithheldValues(client, projectId, [id]);
  const values = withoutWithheld(self ? { name: item.properties.name } : item.properties, withheld.get(id));
  return {
    kind,
    id,
    values,
    options: await readOptions(client, item.database_id, COPY_DATABASES[kind], values),
    companies: kind === "person" && !self ? await readCompanies(client, schema, id, projectId) : [],
    pages: self ? [] : await readPages(client, id),
  };
}

export async function readOptions(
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
  projectId: string | null,
): Promise<Original["companies"]> {
  const definition = schema.properties.get("people.companies")?.definition;
  if (!definition) return [];
  // Column names, one of two literals.
  const [mine, theirs] = definition.side === "a" ? ["item_a", "item_b"] : ["item_b", "item_a"];
  const { rows } = await client.query<{ id: string; live: boolean }>(
    `SELECT i.id, i.deleted_at IS NULL AS live FROM item_relations edge
       JOIN items i ON i.tenant_id = edge.tenant_id AND i.id = edge.${theirs}
      WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $1 AND edge.${mine} = $2
        AND ${crossingEdgeSql("edge", 3)}
      ORDER BY i.id FOR NO KEY UPDATE OF i`,
    [definition.id, personId, projectId],
  );
  return rows;
}

/** The present content of the pages, after garbage collection: nothing that was typed and deleted. */
export async function readPages(client: PoolClient, rootId: string): Promise<Original["pages"]> {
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
export function hasNotes(original: Pick<Original, "pages">): boolean {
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

/** One person or company of a run. */
export interface PlannedRecord {
  kind: RecordKind;
  originalId: string;
  copyId: string;
  base: Record<string, unknown> | null;
  /** As the row holds it; `null` when nothing is to be taken into the copy. */
  offer: Record<string, unknown> | null;
  /** The notes page of the original and the subpages under it; empty when the notes are not taken. */
  pages: Original["pages"];
  /** The recorded copy of each of those subpages, by original. */
  subpages: ReadonlyMap<string, CopyRow>;
}

/** What a run writes: the person or company it is about, and the companies that person is linked to. */
export interface CopyPlan {
  main: PlannedRecord;
  companies: PlannedRecord[];
  /** Whether it offers the present values of the main record, not only finishes what an earlier run left. */
  fresh: boolean;
}

/** What became of one offer in the space: `base` is the row's new one, `withdrawn` a copy that was not made. */
export type Written = { originalId: string; offer: Record<string, unknown> } & (
  { base: Record<string, unknown> | null } | { withdrawn: true }
);

export interface OfferInput {
  spaceTenantId: string;
  originalId: string;
  /** The project of the space, by which what another project wrote into an original is left out. */
  projectId: string | null;
  /** Whether an original that has no copy gets one. */
  create: boolean;
  /** Copies that are no longer in the space, whose rows are forgotten so they are made anew. */
  gone: ReadonlySet<string>;
}

/**
 * The first transaction of a run, in the tenant of the originals. An offer that is still unconfirmed is never written
 * over: the plan then only finishes it, and a later one takes the present values. `null` when there is nothing to
 * write: the original is gone or in the trash, or it has no copy and is to get none.
 */
export async function offerCopies(client: PoolClient, input: OfferInput): Promise<CopyPlan | null> {
  const { spaceTenantId, originalId, projectId, gone } = input;
  // Two runs for one original offer one after the other.
  await client.query(
    "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = $1 AND deleted_at IS NULL FOR UPDATE",
    [originalId],
  );
  const original = await readOriginal(client, originalId, projectId);
  if (!original) return null;

  const main = (await lockRows(client, spaceTenantId, [originalId], gone)).get(originalId);
  if (!main && !input.create) return null;
  const offeredEdges = main?.offer ? companyEdgesSchema.parse(main.offer[COMPANY_EDGES_KEY] ?? {}) : {};
  const companyIds = original.companies.map((company) => company.id);
  companyIds.push(...Object.keys(offeredEdges).filter((id) => !companyIds.includes(id)));
  const rows = await lockRows(client, spaceTenantId, companyIds, gone);
  const subpages = await lockRows(client, spaceTenantId, subpageIds(original), gone);
  const pendingOnly =
    main !== undefined && [main, ...rows.values(), ...subpages.values()].some((row) => row.offer !== null);

  const taken = companyEdgesSchema.parse(main?.base?.[COMPANY_EDGES_KEY] ?? {});
  const companies: PlannedRecord[] = [];
  const edges: Record<string, string> = {};
  for (const id of companyIds) {
    const row = rows.get(id);
    const live = original.companies.some((company) => company.id === id && company.live);
    const linked = Object.hasOwn(taken, id);
    let record: PlannedRecord | null = null;
    const unconfirmed = row !== undefined && row.offer !== null;
    if (unconfirmed || (!pendingOnly && !row && live && !linked)) {
      const company = await readOriginal(client, id, projectId);
      if (company) {
        const part = { spaceTenantId, original: company, row, pendingOnly: unconfirmed, gone, edges: null };
        record = await planRecord(client, part);
      } else if (row) {
        // The original is in the trash or gone by now; what was offered of it is still finished.
        record = { ...existingRecord(id, row), offer: row.offer };
      }
    }
    if (!record && row) record = existingRecord(id, row);
    if (record) companies.push(record);
    if (linked) edges[id] = taken[id] ?? MEMBERS_EDGE;
    else if (record && live) edges[id] = offeredEdges[id] ?? randomUUID();
  }

  const record = await planRecord(client, {
    spaceTenantId,
    original,
    row: main,
    pendingOnly,
    gone,
    edges: original.kind === "person" ? edges : null,
  });
  return { main: record, companies, fresh: !pendingOnly };
}

async function lockRows(
  client: PoolClient,
  spaceTenantId: string,
  originalIds: readonly string[],
  gone: ReadonlySet<string>,
): Promise<Map<string, CopyRow>> {
  const rows = await lockCopyRows(client, spaceTenantId, originalIds);
  for (const [originalId, row] of rows) {
    // A row with an offer is a copy still to be made, not one that was purged.
    if (row.offer !== null || !gone.has(row.copyId)) continue;
    await deleteCopyRow(client, spaceTenantId, originalId);
    rows.delete(originalId);
  }
  return rows;
}

function subpageIds(original: Original): string[] {
  return original.pages.slice(1).map((page) => page.itemId);
}

/** A company the space has a copy of, which the run only links: its own job keeps it in step. */
function existingRecord(originalId: string, row: CopyRow): PlannedRecord {
  const { copyId, base } = row;
  return { kind: "company", originalId, copyId, base, offer: null, pages: [], subpages: new Map() };
}

async function planRecord(
  client: PoolClient,
  input: {
    spaceTenantId: string;
    original: Original;
    row: CopyRow | undefined;
    pendingOnly: boolean;
    gone: ReadonlySet<string>;
    /** Of a person, the edge to each company, by original company. */
    edges: Record<string, string> | null;
  },
): Promise<PlannedRecord> {
  const { spaceTenantId, original, row, pendingOnly, gone, edges } = input;
  const copyId = row?.copyId ?? randomUUID();
  let offer = row?.offer ?? null;
  if (!pendingOnly) {
    offer = { ...original.values, [OFFERED_OPTIONS_KEY]: original.options };
    if (edges) offer[COMPANY_EDGES_KEY] = edges;
    if (row) await saveCopyOffer(client, spaceTenantId, original.id, offer);
    else await recordCopy(client, spaceTenantId, { kind: original.kind, originalId: original.id, copyId, offer });
  }
  const subpages = await lockRows(client, spaceTenantId, subpageIds(original), gone);
  for (const id of subpageIds(original)) {
    if (pendingOnly || subpages.has(id)) continue;
    const page: CopyRow = { kind: "page", copyId: randomUUID(), base: null, offer: {} };
    await recordCopy(client, spaceTenantId, { kind: "page", originalId: id, copyId: page.copyId, offer: {} });
    subpages.set(id, page);
  }
  const base = row?.base ?? null;
  return { kind: original.kind, originalId: original.id, copyId, base, offer, pages: original.pages, subpages };
}

/** The last transaction of a run, in the tenant of the originals. */
export async function confirmCopies(
  client: PoolClient,
  spaceTenantId: string,
  written: readonly Written[],
): Promise<void> {
  for (const entry of written) {
    if ("withdrawn" in entry) await withdrawCopyOffer(client, spaceTenantId, entry.originalId, entry.offer);
    else await confirmCopyOffer(client, spaceTenantId, entry.originalId, entry.offer, entry.base);
  }
}

/**
 * The second transaction of a run, in the space: takes each offer into its copy, making what is not there under the id
 * the offer names. A copy that is in the trash is left alone, and so is one that was purged after it was confirmed.
 */
export async function writeCopies(client: PoolClient, plan: CopyPlan): Promise<Written[]> {
  const written: Written[] = [];
  const main = await writeRecord(client, plan.main, true);
  const companies = new Map<string, string>();
  for (const company of plan.companies) {
    // A company is made only for a person whose copy shows it.
    const record = await writeRecord(client, company, main.live);
    if (record.there) companies.set(company.originalId, company.copyId);
    await syncPages(client, company, record.live && main.live, written);
    settle(written, company, record);
  }
  if (main.live && main.base && plan.main.offer && plan.main.kind === "person") {
    main.base[COMPANY_EDGES_KEY] = await writeEdges(client, plan.main, plan.main.offer, companies);
  }
  await syncPages(client, plan.main, main.live, written);
  settle(written, plan.main, main);
  return written;
}

interface RecordOutcome {
  /** The copy has a row in the space, in the trash or not. */
  there: boolean;
  /** The copy is there and not in the trash. */
  live: boolean;
  /** What the offer leaves as the base. */
  base: Record<string, unknown> | null;
}

function settle(written: Written[], record: PlannedRecord, outcome: RecordOutcome): void {
  const { originalId, offer } = record;
  if (offer === null) return;
  written.push(
    outcome.there || record.base !== null
      ? { originalId, offer, base: outcome.base }
      : { originalId, offer, withdrawn: true },
  );
}

async function writeRecord(client: PoolClient, record: PlannedRecord, make: boolean): Promise<RecordOutcome> {
  const databaseKey = COPY_DATABASES[record.kind];
  const schema = await readSystemSchema(client);
  const databaseId = requireDatabaseId(schema, databaseKey);
  const copy = await lockItemById(client, databaseId, record.copyId);
  const live = copy !== null && copy.deletedAt === null;
  if (record.offer === null) return { there: copy !== null, live, base: record.base };

  const { [OFFERED_OPTIONS_KEY]: options, [COMPANY_EDGES_KEY]: edges, ...offered } = record.offer;
  // Without a base the copy is new, or was made by a run whose confirmation is missing: what it was made with is the
  // offer either way.
  if (record.base === null) {
    if (!copy && !make) return { there: false, live: false, base: null };
    const values = await withSpaceOptions(client, schema, offered, offeredOptionsSchema.parse(options));
    if (!copy) await createCopy(client, record.copyId, databaseKey, values, offered[LAST_CONTACT_PROPERTY_KEY]);
    const base = record.kind === "person" ? { ...values, [COMPANY_EDGES_KEY]: edges ?? {} } : values;
    return { there: true, live: !copy || live, base };
  }
  if (!copy || !live) return { there: copy !== null, live: false, base: record.base };
  const values = await withSpaceOptions(client, schema, offered, offeredOptionsSchema.parse(options));
  const base = await mergeValues(client, record.kind, copy.properties, record.copyId, values, record.base);
  return { there: true, live: true, base };
}

/** The values the space has a property for, with `lastContact` the floor its recompute keeps. */
async function createCopy(
  client: PoolClient,
  copyId: string,
  databaseKey: string,
  values: Readonly<Record<string, unknown>>,
  lastContact: unknown,
): Promise<void> {
  const schema = await readSystemSchema(client);
  const databaseId = requireDatabaseId(schema, databaseKey);
  const properties = Object.fromEntries(
    Object.entries(values).filter(([key, value]) => value !== null && schema.properties.has(`${databaseKey}.${key}`)),
  );
  await createItemWithClient(
    client,
    { databaseId, properties },
    { itemId: copyId, allowedSystemKeys: [LAST_CONTACT_PROPERTY_KEY], systemOwnerProcess: PEOPLE_MODULE_ID },
  );
  await writeFloor(client, databaseId, copyId, lastContact);
}

/**
 * Gives the space the options the values use and returns the values with the space's own keys, without those of a
 * property that takes no further option.
 */
export async function withSpaceOptions(
  client: PoolClient,
  schema: SystemSchema,
  offered: Readonly<Record<string, unknown>>,
  options: Original["options"],
): Promise<Record<string, unknown>> {
  const values: Record<string, unknown> = { ...offered };
  for (const used of options) {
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

/**
 * Brings the links of a person's copy to company copies to those the offer names, and returns them by original company.
 * An edge is made under the offered id; one that is there under another is a member's and is never removed.
 */
async function writeEdges(
  client: PoolClient,
  record: PlannedRecord,
  offer: Readonly<Record<string, unknown>>,
  companies: ReadonlyMap<string, string>,
): Promise<Record<string, string>> {
  const taken = companyEdgesSchema.parse(record.base?.[COMPANY_EDGES_KEY] ?? {});
  const offered = companyEdgesSchema.parse(offer[COMPANY_EDGES_KEY] ?? {});
  const linked = await unlinkCompanies(client, record.copyId, taken, offered);
  const added = Object.entries(offered).flatMap(([original, edgeId]) => {
    const copy = companies.get(original);
    return copy === undefined || Object.hasOwn(taken, original) ? [] : [{ original, copy, edgeId }];
  });
  if (added.length === 0) return linked;
  const property = await companiesProperty(client);
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND deleted_at IS NULL`,
    [added.map(({ copy }) => copy)],
  );
  const live = new Set(rows.map((row) => row.id));
  for (const { original, copy, edgeId } of added) {
    if (!live.has(copy)) continue;
    const { edge } = await createRelationIfAbsentWithClient(client, {
      relationPropertyId: property.id,
      callerItemId: record.copyId,
      targetItemId: copy,
      edgeId,
    });
    linked[original] = edge.id === edgeId ? edgeId : MEMBERS_EDGE;
  }
  return linked;
}

async function companiesProperty(client: PoolClient): Promise<{ id: string }> {
  const schema = await readSystemSchema(client);
  const property = schema.properties.get("people.companies");
  if (!property) throw new Error("The space has no companies of a person");
  return property;
}

/** Removes the edges made for companies the original is no longer linked to; a member's own edge is not among them. */
async function unlinkCompanies(
  client: PoolClient,
  personCopyId: string,
  edges: Readonly<Record<string, string>>,
  linked: Readonly<Record<string, string>>,
): Promise<Record<string, string>> {
  const kept: Record<string, string> = {};
  const gone: string[] = [];
  for (const [original, edgeId] of Object.entries(edges)) {
    if (Object.hasOwn(linked, original)) kept[original] = edgeId;
    else gone.push(edgeId);
  }
  if (gone.length === 0) return kept;
  const property = await companiesProperty(client);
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
 * Field by field: a value the copy still has as it was taken gets the offered one, and one that equals the offered is
 * taken as such again; a value a member changed stays. `lastContact` is the later of the two and never goes back.
 * Returns the base as it is after that: what was taken and, where the member keeps another value, what the original has.
 */
async function mergeValues(
  client: PoolClient,
  kind: RecordKind,
  present: Readonly<Record<string, unknown>>,
  copyId: string,
  values: Readonly<Record<string, unknown>>,
  previous: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const databaseKey = COPY_DATABASES[kind];
  const schema = await readSystemSchema(client);
  const databaseId = requireDatabaseId(schema, databaseKey);
  const { [COMPANY_EDGES_KEY]: edges, [ORIGINAL_VALUES_KEY]: kept, ...rest } = previous;
  const base: Record<string, unknown> = { ...rest };
  const seen = originalValuesSchema.parse(kept ?? {});

  const patch: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(values), ...Object.keys(base)])) {
    if (!schema.properties.has(`${databaseKey}.${key}`)) continue;
    const theirs = values[key] ?? null;
    const mine = present[key] ?? null;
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
  if (kind === "person") await writeFloor(client, databaseId, copyId, base[LAST_CONTACT_PROPERTY_KEY]);
  if (edges !== undefined) base[COMPANY_EDGES_KEY] = edges;
  if (Object.keys(seen).length > 0) base[ORIGINAL_VALUES_KEY] = seen;
  return base;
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
 * wrote there stays. An offered subpage is made under the copy of its parent; a subpage copy that is in the trash or
 * gone is left alone, with what is under it. When the record is not `live` nothing is written, and the offers of its
 * subpages are only settled.
 */
async function syncPages(client: PoolClient, record: PlannedRecord, live: boolean, written: Written[]): Promise<void> {
  const subpages = record.pages.slice(1);
  const rootState = record.pages[0]?.state;
  if (subpages.length === 0 && !(live && rootState)) return;
  const copies = new Map<string, string>(live ? [[record.originalId, record.copyId]] : []);
  const open: { copy: string; state: Uint8Array }[] = [];
  if (live && rootState) open.push({ copy: record.copyId, state: rootState });
  const databaseId = subpages.length === 0 ? null : (await ensurePagesDatabase(client)).id;
  for (const page of subpages) {
    const row = record.subpages.get(page.itemId);
    if (!row || databaseId === null) continue;
    const parent = page.parentId === null ? undefined : copies.get(page.parentId);
    const item = await lockItemById(client, databaseId, row.copyId);
    const make = !item && row.offer !== null && parent !== undefined;
    if (make) {
      await createItemWithClient(
        client,
        { databaseId, properties: { title: page.title ?? "", parentItemId: parent } },
        { itemId: row.copyId, allowedSystemKeys: ["title", "parentItemId"], systemOwnerProcess: PAGES_MODULE_ID },
      );
    }
    if (row.offer !== null) {
      written.push(
        item || make
          ? { originalId: page.itemId, offer: row.offer, base: null }
          : { originalId: page.itemId, offer: row.offer, withdrawn: true },
      );
    }
    if (parent === undefined || !(make || (item && item.deletedAt === null))) continue;
    copies.set(page.itemId, row.copyId);
    if (page.state) open.push({ copy: row.copyId, state: page.state });
  }
  // Every subpage has its copy now, so each page block can name it.
  for (const { copy, state } of open) await applyToCopy(client, copy, state, copies);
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
    const known = Y.decodeStateVector(Y.encodeStateVector(present));
    await mutateDocWithClient(client, doc.id, "system", (copy) => {
      const before = membersTexts(copy, known);
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(present, encodeDoc(copy).stateVector));
      putBack(copy, before);
      repointPageBlocks(copy, copies);
    });
  } finally {
    present.destroy();
  }
}

/** Of each block in document order, the text in it that did not come from the original, whose state is `known`. */
function membersTexts(doc: Y.Doc, known: ReadonlyMap<number, number>): { id: string; text: string }[] {
  const blocks = getBlocksMap(doc);
  return readPageBlocks(doc).flatMap(({ id }) => {
    if (id === null) return [];
    const content = blocks.get(id)?.get("text");
    let text = "";
    for (let item = content instanceof Y.Text ? content._start : null; item !== null; item = item.right) {
      if (item.deleted || !(item.content instanceof Y.ContentString)) continue;
      const unknownFrom = Math.max(0, (known.get(item.id.client) ?? 0) - item.id.clock);
      text += item.content.str.slice(unknownFrom);
    }
    return [{ id, text }];
  });
}

/**
 * A block the original deleted takes with it what a member wrote into it. That text goes into a block of its own after
 * the nearest earlier block that is still there.
 */
function putBack(doc: Y.Doc, before: readonly { id: string; text: string }[]): void {
  const there = new Set(readPageBlocks(doc).map((block) => block.id));
  let after: string | null = null;
  for (const { id, text } of before) {
    if (there.has(id)) after = id;
    else if (text.trim() !== "") after = insertBlocks(doc, after, [{ type: "text", text }])[0] ?? after;
  }
}
