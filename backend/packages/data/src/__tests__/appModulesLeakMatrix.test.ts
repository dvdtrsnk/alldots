import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { ModuleRegistry } from "@alldots/module-registry";
import { runInTenant } from "@alldots/shared";
import { PERSON_READER, type DatabaseReader } from "../agentGrants/agentDatabaseAccess.js";
import { allowItemsForTurn, clearForRun } from "../agentGrants/agentRunReadAllowancesStore.js";
import { APP_MODULES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { isBlobHeldOnlyByHiddenItems } from "../blobs/closedBlobs.js";
import { createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { findFileItemByBlobId, findItemsDeletedBefore } from "../chokePoint/itemsStore.js";
import { itemDeleteWithClient, restoreItemWithClient } from "../chokePoint/itemTrash.js";
import { createRelationWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import { withTransaction } from "../db/pool.js";
import { createDocStore } from "../docs/docStore.js";
import { createInboxProposalGetTool } from "../inbox/inboxAgentTools.js";
import { countOpenInboxCards, listInboxCards } from "../inbox/inboxCardsStore.js";
import { createInboxTypesRouteHandler } from "../inbox/inboxRouteHandlers.js";
import { confirmProposalWithClient } from "../inbox/proposalConfirm.js";
import { listWritableProposalTargets } from "../inbox/proposalOperations.js";
import { loadInboxCardThreadContext } from "../inbox/threadCardContext.js";
import { generateSchemaProjection } from "../manifest/schemaProjection.js";
import type { CollectionMetadataResolver } from "../manifest/collectionMetadata.js";
import type { BlobStorageWriter } from "../mail/blobStorage.js";
import {
  getNotificationById,
  listUnreadNotificationsForUser,
  visitNotification,
} from "../notifications/notificationsStore.js";
import { INBOX_MODULE_ID, PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { getOverviewSummary } from "../overview/overviewSummary.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { createHeartbeatHistoryTool, createHeartbeatListTool } from "../scheduler/heartbeatAgentTools.js";
import { sweepDueHeartbeats, triggerOnItemEventHeartbeats } from "../scheduler/schedulerStore.js";
import { validateSempMessageRefs } from "../semp/sempMessageRefs.js";
import { readSempRefContext } from "../semp/sempRefReadContext.js";
import { getSempStatusReport } from "../semp/sempStatusReport.js";
import { getSempStatusSummary } from "../semp/sempStatusSummary.js";
import { listSempThreadMessages } from "../sempThreads/sempThreadsStore.js";
import { getProfileAccountSummary } from "../tenancy/profileAccountSummary.js";
import { purgeExpiredTrash } from "../trash/purgeExpiredTrash.js";
import { createTrashItemsRouteHandler, createTrashRestoreRouteHandler } from "../trash/trashRouteHandlers.js";
import {
  seedAppModuleLeakData,
  seedAppModuleLeakWorld,
  type AppModuleLeakData,
  type AppModuleLeakWorld,
} from "../testSupport/appModuleLeakFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase, setAppModulesForTest } from "../testSupport/testDb.js";

// A disabled app module closes its databases to every reader, and the surfaces below tell nothing of what it holds,
// whether through a satellite, a path, a count or a message, while nothing is deleted: switching it on again gives back
// what every surface said before.
// Each app module of the catalog is seeded through the production writes, then every surface is read with the app
// module on, read again with it off, and read a third time after it was switched on again.

const SEEDING_TEST_TIMEOUT_MS = 300_000;
const CASE_TEST_TIMEOUT_MS = 120_000;
const NOW = new Date("2026-12-11T10:00:00Z");
const PERSON: DatabaseReader = PERSON_READER;
const EXTERNAL: DatabaseReader = { externalClient: true };
const ALL_ON = Object.fromEntries(APP_MODULES.map(({ key }) => [key, true])) as Record<AppModuleKey, boolean>;

/** An id that names nothing, fixed so that what is said about it reads the same in every snapshot. */
const MISSING_ID = randomUUID();

const metadataResolver: CollectionMetadataResolver = {
  resolve: () => ({
    icon: null,
    color: null,
    overviewOrder: null,
    switcherOrder: null,
    clientVisible: true,
    overviewHidden: false,
  }),
  collectionFilter: () => undefined,
  overviewHideable: () => false,
};

let adminPool: Pool;
let dataPool: Pool;
let world: AppModuleLeakWorld;
const fixtures = new Map<AppModuleKey, AppModuleLeakData>();

const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(world.tenantId, fn);
const inTransaction = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  inTenant(() => withTransaction(dataPool, fn));
const setModules = (modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> =>
  setAppModulesForTest(dataPool, world.tenantId, modules);

beforeAll(async () => {
  adminPool = getTestPool();
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  await resetDatabase(adminPool);
  world = await seedAppModuleLeakWorld(adminPool, dataPool);
  for (const { key } of APP_MODULES) fixtures.set(key, await seedAppModuleLeakData(world, key));
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await setModules(ALL_ON);
});

afterAll(async () => {
  await dataPool?.end();
});

interface Failure {
  error: { name: string; status: unknown; code: unknown; message: string; details: unknown };
}
type Attempt<T> = { ok: T } | Failure;

function failureOf(error: unknown): Failure {
  if (!(error instanceof Error)) throw error;
  const { status, code, details } = error as Error & { status?: unknown; code?: unknown; details?: unknown };
  return { error: { name: error.name, status, code, message: error.message, details } };
}

async function attempt<T>(call: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: await call() };
  } catch (error) {
    return failureOf(error);
  }
}

/** One read in the tenant's scope. */
const read = <T>(call: () => Promise<T>): Promise<Attempt<T>> => attempt(() => inTenant(call));

class RolledBack<T> extends Error {
  constructor(readonly value: T) {
    super("The transaction is only observed");
  }
}

/** What `call` answers in a transaction that is rolled back whether it answered or refused, so nothing is kept. */
async function observed<T>(call: (client: PoolClient) => Promise<T>): Promise<Attempt<T>> {
  try {
    await inTransaction(async (client) => {
      throw new RolledBack(await call(client));
    });
  } catch (error) {
    if (error instanceof RolledBack) return { ok: error.value as T };
    return failureOf(error);
  }
  throw new Error("The transaction ended without the rollback");
}

/** What a surface answered, as the plain data a client would receive. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function okOf<T>(value: Attempt<T>): T {
  if (!("ok" in value)) throw new Error(`Expected an answer, got ${JSON.stringify(value)}`);
  return value.ok;
}

function failureOfAttempt(value: Attempt<unknown>): Failure["error"] {
  if (!("error" in value)) throw new Error(`Expected a refusal, got ${JSON.stringify(value).slice(0, 300)}`);
  return value.error;
}

/** The refusal with the ids it names replaced, so refusals about different objects compare. */
function refusalShape(value: Attempt<unknown>, ...ids: string[]): string {
  const { name, status, code, message, details } = failureOfAttempt(value);
  let text = JSON.stringify({ name, status, code, message, details });
  for (const id of ids) text = text.replaceAll(id, "<id>");
  return text;
}

const LOWER = (text: string): string => text.toLowerCase();

/** `value` with the ids a refusal repeats because the request named them replaced; answers are left as they are. */
function withoutEchoes(value: unknown, ids: readonly string[]): unknown {
  if (Array.isArray(value)) return value.map((entry) => withoutEchoes(entry, ids));
  if (typeof value !== "object" || value === null) return value;
  if ("error" in value) {
    let text = JSON.stringify(value);
    for (const id of ids) text = text.replaceAll(id, "<id>");
    return JSON.parse(text) as unknown;
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withoutEchoes(entry, ids)]));
}

interface Surface {
  name: string;
  run(f: AppModuleLeakData): Promise<void>;
}

interface SurfaceDefinition<T> {
  name: string;
  /** What the surface answers, in the tenant's scope. Read with the app module on, off, and on again. */
  observe(f: AppModuleLeakData): Promise<T>;
  /** The values of `f.secrets` the surface shows while the app module is on, so a clean answer is not an empty one. */
  shows(f: AppModuleLeakData): string[];
  /** The values of `f.secrets` a refusal may repeat while the app module is off, because the request named them. */
  echoes?(f: AppModuleLeakData): string[];
  /** What the surface answers while the app module is off, beyond that it names no secret. */
  expectClosed(closed: T, open: T, f: AppModuleLeakData): void;
  /** More probes that only make sense while the app module is off; they must leave the observation unchanged. */
  whileClosed?(f: AppModuleLeakData): Promise<void>;
}

function defineSurface<T>(definition: SurfaceDefinition<T>): Surface {
  return {
    name: definition.name,
    async run(f) {
      await setModules(ALL_ON);
      const open = plain(await definition.observe(f));
      const openText = LOWER(JSON.stringify(open));
      const hidden = definition.shows(f).filter((secret) => !openText.includes(LOWER(secret)));
      expect(hidden, "values the surface does not show while the app module is on").toEqual([]);

      await setModules({ [f.appModule]: false });
      const closed = plain(await definition.observe(f));
      const scanned = LOWER(JSON.stringify(withoutEchoes(closed, definition.echoes?.(f) ?? [])));
      const leaked = f.secrets.filter((secret) => scanned.includes(LOWER(secret)));
      expect(leaked, "values the surface shows while the app module is off").toEqual([]);
      expect(closed).not.toEqual(open);
      definition.expectClosed(closed, open, f);
      await definition.whileClosed?.(f);

      await setModules({ [f.appModule]: true });
      expect(plain(await definition.observe(f))).toEqual(open);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The generic reads, as one reader makes them.

interface ReaderCase {
  reader: DatabaseReader;
  /** An agent run's project and run, for what the application layer passes next to the reader. */
  agent?: { projectItemId: string; runId: string };
}

async function genericReads({ reader, agent }: ReaderCase, f: AppModuleLeakData) {
  const cp = world.chokePoint;
  const docs = createDocStore(dataPool);
  const options = agent ? { agentProjectItemId: agent.projectItemId } : {};
  const expansion = { relations: { [f.relationProperty.key]: [] as string[] }, resolver: metadataResolver };
  const databaseId = f.database.id;
  return {
    databaseList: await read(() => cp.listDatabases(reader)),
    database: await read(() => cp.getDatabase(databaseId, reader)),
    properties: await read(() => cp.listProperties(databaseId, reader)),
    itemGet: await read(() => cp.findItem(f.item.id, undefined, reader, agent?.runId)),
    itemInDatabase: await read(() => cp.getItem(databaseId, f.item.id, undefined, reader)),
    filesItemGet: await read(() => cp.findItem(f.filesItem.id, undefined, reader, agent?.runId)),
    systemProjectGet: await read(() => cp.findItem(f.systemProject.id, undefined, reader, agent?.runId)),
    list: await read(() => cp.listItems(databaseId, { reader })),
    query: await read(() => cp.queryDatabaseItems(databaseId, {}, undefined, reader)),
    count: await read(() => cp.countItemsBatch([{ databaseId }], { resolver: metadataResolver, ...options }, reader)),
    facets: await read(() => cp.getDatabaseFacets({ databaseId, facets: [f.facetKey] }, options, reader)),
    view: await read(() => cp.getView(f.view.id, reader)),
    viewQuery: await read(() => cp.queryViewItems(f.view.id, {}, undefined, reader)),
    relationsOfPerson: await read(() => cp.listItemRelations(world.person.id, f.relationProperty.id, reader)),
    relationsOfItem: await read(() => cp.listItemRelations(f.item.id, undefined, reader)),
    relatedOfItem: await read(() => cp.listRelatedCollections(f.item.id, metadataResolver, reader)),
    relatedOfPerson: await read(() => cp.listRelatedCollections(world.person.id, metadataResolver, reader)),
    personItem: await read(() => cp.findItem(world.person.id, undefined, reader, agent?.runId)),
    personWithRelations: await read(() => cp.findItem(world.person.id, expansion, reader, agent?.runId)),
    peopleQuery: await read(() => cp.queryDatabaseItems(world.people.id, {}, expansion, reader)),
    peopleFilteredByRelation: await read(() =>
      cp.queryDatabaseItems(
        world.people.id,
        { filter: { type: "relation_contains", property: f.relationProperty.key, value: f.item.id } },
        undefined,
        reader,
      ),
    ),
    peopleFacetsThroughRelation: await read(() =>
      cp.getDatabaseFacets(
        { databaseId: world.people.id, facets: [{ path: [f.relationProperty.key, f.backProperty.key] }] },
        options,
        reader,
      ),
    ),
    filesList: await read(() => cp.listItems(world.files.id, { reader })),
    filesCount: await read(() =>
      cp.countItemsBatch([{ databaseId: world.files.id }], { resolver: metadataResolver, ...options }, reader),
    ),
    projectsList: await read(() => cp.listItems(world.projects.id, { reader })),
    projectsCount: await read(() =>
      cp.countItemsBatch([{ databaseId: world.projects.id }], { resolver: metadataResolver, ...options }, reader),
    ),
    page: await read(() => docs.readPageMarkdown(f.item.id, reader)),
    subpage: await read(() => docs.readPageMarkdown(f.subpage.id, reader)),
    missingDatabase: await read(() => cp.getDatabase(MISSING_ID, reader)),
  };
}

type GenericReads = Awaited<ReturnType<typeof genericReads>>;

/** The reads that name the closed database or one of its items, and what each reader is told. */
const POINT_READS = [
  "database",
  "properties",
  "itemGet",
  "itemInDatabase",
  "list",
  "query",
  "count",
  "facets",
  "view",
  "viewQuery",
  "relationsOfItem",
  "relatedOfItem",
  "page",
  "subpage",
] as const satisfies readonly (keyof GenericReads)[];

type ReaderKind = "person" | "agent" | "external";

/** What each reader is told about something a disabled app module hides: the person that it does not exist. */
const REFUSALS: Record<ReaderKind, { status: number; code: string }> = {
  person: { status: 404, code: "not_found" },
  agent: { status: 403, code: "forbidden" },
  external: { status: 403, code: "forbidden" },
};

function countOf(value: Attempt<{ databaseId: string; count: number }[]>): number {
  const [entry] = okOf(value);
  if (!entry) throw new Error("The count answered no entry");
  return entry.count;
}

function listLength(value: Attempt<{ items: unknown[] }>): number {
  return okOf(value).items.length;
}

/** What every reader of the generic reads is told while the app module is off, and what it still sees of the rest. */
function expectGenericReadsClosed(
  closed: GenericReads,
  open: GenericReads,
  f: AppModuleLeakData,
  kind: ReaderKind,
): void {
  for (const name of POINT_READS) expect(failureOfAttempt(closed[name]), name).toMatchObject(REFUSALS[kind]);
  // Satellites answer as an item that does not exist.
  expect(closed.filesItemGet).toEqual({ ok: null });
  expect(closed.systemProjectGet).toEqual({ ok: null });
  // The relation into the database, and everything built on it, is gone from the open records.
  expect(closed.relationsOfPerson).toEqual({ ok: [] });
  const relatedOf = (answer: GenericReads["relatedOfPerson"]) => okOf(answer) ?? [];
  expect(relatedOf(closed.relatedOfPerson).map((entry) => entry.databaseId)).not.toContain(f.database.id);
  expect(relatedOf(closed.relatedOfPerson)).toHaveLength(relatedOf(open.relatedOfPerson).length - 1);
  expect(okOf(closed.databaseList)).toHaveLength(okOf(open.databaseList).length - f.databases.length);
  for (const name of [
    "personWithRelations",
    "peopleQuery",
    "peopleFilteredByRelation",
    "peopleFacetsThroughRelation",
  ] as const) {
    expect(failureOfAttempt(closed[name]).status, name).toBeGreaterThanOrEqual(400);
    expect(open[name], name).toMatchObject({ ok: expect.anything() });
  }
  // Counts of the open databases drop by what only the app module needed.
  expect(countOf(closed.filesCount)).toBe(countOf(open.filesCount) - 1);
  expect(countOf(closed.projectsCount)).toBe(countOf(open.projectsCount) - 1);
  expect(listLength(closed.filesList)).toBe(listLength(open.filesList) - 1);
  expect(listLength(closed.projectsList)).toBe(listLength(open.projectsList) - 1);
  // A rollup over the relation reads as hidden, whatever it counted.
  expect(okOf(open.personItem)?.computed[f.rollupProperty.key]).toBe(1);
  expect(okOf(closed.personItem)?.computed[f.rollupProperty.key]).toEqual({ value: null, hidden: true });
  // The person is refused a closed database and its items as an id that names nothing.
  if (kind === "person") {
    const missingItem = JSON.stringify({
      name: "NotFoundError",
      status: 404,
      code: "not_found",
      message: "Item <id> not found",
      details: { resource: "item", itemId: "<id>" },
    });
    for (const name of ["itemGet", "itemInDatabase", "page", "relationsOfItem", "relatedOfItem"] as const) {
      expect(refusalShape(closed[name], f.item.id), name).toBe(missingItem);
    }
    expect(refusalShape(closed.subpage, f.subpage.id)).toBe(missingItem);
    const missingDatabase = refusalShape(closed.missingDatabase, MISSING_ID);
    for (const name of ["database", "properties", "list", "query", "count", "facets"] as const) {
      expect(refusalShape(closed[name], f.database.id), name).toBe(missingDatabase);
    }
  }
}

/** Everything a requested write could change: the items and the relation edges of the tenant. */
async function storedState(): Promise<unknown> {
  const items = await adminPool.query(
    "SELECT id, database_id, properties, deleted_at, version::text AS version FROM items WHERE tenant_id = $1 ORDER BY id",
    [world.tenantId],
  );
  const edges = await adminPool.query(
    `SELECT relation_definition_id, item_a, item_b, metadata FROM item_relations WHERE tenant_id = $1
      ORDER BY relation_definition_id, item_a, item_b`,
    [world.tenantId],
  );
  return plain({ items: items.rows, edges: edges.rows });
}

/** The writers that ask for a write on someone's behalf: a person, an agent run and an external `/mcp` client. */
function requestingWriters(): Record<string, WriterIdentity> {
  return {
    person: { writerKind: "user" },
    agentRun: {
      writerKind: "agent",
      agentRunId: world.agent.runId,
      agentProjectItemId: world.agent.projectItemId,
      onBehalfOfUserId: world.userId,
    },
    externalClient: { writerKind: "agent", externalClient: true, onBehalfOfUserId: world.userId },
  };
}

const WRITTEN = `Written while the app module is off ${randomUUID()}`;
const queueAffinity = createActionQueueAffinity();

const trashListSchema = z.looseObject({
  items: z.array(z.looseObject({ item: z.looseObject({ id: z.string() }) })),
  totalCount: z.number(),
});
const restoreSchema = z.looseObject({ results: z.array(z.looseObject({ id: z.string(), status: z.string() })) });
const typesSchema = z.looseObject({ types: z.array(z.looseObject({ id: z.string() })) });
const relationNamesSchema = z.looseObject({
  details: z.looseObject({ relations: z.record(z.string(), z.looseObject({ names: z.array(z.string()) })) }),
});

function bodyOf<T>(schema: z.ZodType<T>, answer: Attempt<{ status: number; body?: unknown }>): T {
  const { status, body } = okOf(answer);
  expect(status).toBe(200);
  return schema.parse(body);
}

/** Ages trashed rows past the retention while `whileAged` runs, then puts their trash time back. */
async function agedPastRetention<T>(itemIds: string[], whileAged: () => Promise<T>): Promise<T> {
  const before = await adminPool.query<{ id: string; deleted_at: string }>(
    "SELECT id, deleted_at::text AS deleted_at FROM items WHERE id = ANY($1::uuid[])",
    [itemIds],
  );
  await adminPool.query("UPDATE items SET deleted_at = now() - interval '31 days' WHERE id = ANY($1::uuid[])", [
    itemIds,
  ]);
  try {
    return await whileAged();
  } finally {
    for (const row of before.rows)
      await adminPool.query("UPDATE items SET deleted_at = $2::timestamptz WHERE id = $1", [row.id, row.deleted_at]);
  }
}

/**
 * What the app module left in the trash: an item, a page trashed on its own, a Files item that only the app module
 * links to, and a page below that Files item.
 */
const trashedIdsOf = (f: AppModuleLeakData): string[] => [
  f.trashedItem.id,
  f.trashedSubpage.id,
  f.trashedFilesItem.id,
  f.trashedSatelliteSubpage.id,
];

function fakeStorage(): BlobStorageWriter {
  return {
    writeStream: () => Promise.reject(new Error("not used by the purge")),
    readStream: () => {
      throw new Error("not used by the purge");
    },
    delete: async () => {},
  };
}

async function stillPresent(itemIds: string[]): Promise<string[]> {
  const { rows } = await adminPool.query<{ id: string }>(
    "SELECT id FROM items WHERE id = ANY($1::uuid[]) ORDER BY id",
    [itemIds],
  );
  return rows.map((row) => row.id);
}

const SURFACES: Surface[] = [
  defineSurface({
    name: "the person's generic reads",
    observe: async (f) => ({
      ...(await genericReads({ reader: PERSON }, f)),
      breadcrumbs: await read(() => world.chokePoint.getItemPath(f.item.id, undefined, PERSON)),
      satellitePaths: {
        filesItem: await read(() => world.chokePoint.getItemPath(f.filesItem.id, undefined, PERSON)),
        systemProject: await read(() => world.chokePoint.getItemPath(f.systemProject.id, undefined, PERSON)),
        // Only the ids of the chain: a point read of the page still answers as before, naming its parent.
        pageBelowSatellite: await read(async () =>
          (await world.chokePoint.getItemPath(f.satelliteSubpageId, undefined, PERSON)).map((item) => item.id),
        ),
      },
      schema: await attempt(() =>
        inTransaction((client) =>
          generateSchemaProjection(client, new ModuleRegistry(() => new Set()), { person: true, now: NOW }),
        ),
      ),
    }),
    shows: (f) => [
      f.database.id,
      f.item.id,
      f.title,
      ...(f.text === null ? [] : [f.text]),
      f.view.id,
      f.relationProperty.id,
      f.filesItem.id,
      f.systemProject.id,
      f.pageText,
      f.subpageText,
    ],
    echoes: (f) => [f.database.id, f.item.id, f.view.id, f.subpage.id],
    expectClosed: (closed, open, f) => {
      expectGenericReadsClosed(closed, open, f, "person");
      expect(failureOfAttempt(closed.breadcrumbs)).toMatchObject(REFUSALS.person);
      // A satellite has no path: it answers as an item that does not exist, which is an empty chain.
      expect(closed.satellitePaths).toMatchObject({ filesItem: { ok: [] }, systemProject: { ok: [] } });
      expect(okOf(open.satellitePaths.filesItem).map((item) => item.id)).toEqual([f.filesItem.id]);
      // A page below one keeps its own place in the path, without the satellite above it.
      expect(open.satellitePaths.pageBelowSatellite).toEqual({ ok: [f.filesItem.id, f.satelliteSubpageId] });
      expect(closed.satellitePaths.pageBelowSatellite).toEqual({ ok: [f.satelliteSubpageId] });
      // The schema no longer lists the database or the relation properties that point into it.
      const databases = okOf(closed.schema).databases.map((database) => database.databaseId);
      expect(databases).not.toContain(f.database.id);
      expect(databases).toHaveLength(okOf(open.schema).databases.length - f.databases.length);
    },
  }),

  defineSurface({
    name: "the Overview summary",
    observe: () => read(() => getOverviewSummary(dataPool, { ownerUserId: world.userId })),
    shows: (f) => [f.database.id],
    expectClosed: (closed, open, f) => {
      const [closedSummary, openSummary] = [okOf(closed), okOf(open)];
      expect(closedSummary.collections).toHaveLength(openSummary.collections.length - f.databases.length);
      // The pending proposal card of the app module and its automation problem are not counted.
      expect(closedSummary.inboxPending).toBe(openSummary.inboxPending - 1);
      expect(closedSummary.problemCount).toBe(openSummary.problemCount - 1);
    },
  }),

  defineSurface({
    name: "an agent run's reads and its schema projection",
    observe: async (f) => {
      const agent = { projectItemId: world.agent.projectItemId, runId: world.agent.runId };
      // A per-turn allowance opens an item the project could not read, but not an item of a closed database.
      await inTransaction((client) =>
        allowItemsForTurn(client, agent.runId, [f.item.id, f.subpage.id, f.filesItem.id, f.trashedItem.id]),
      );
      try {
        return {
          reads: await genericReads({ reader: agent.projectItemId, agent }, f),
          schema: await attempt(() =>
            inTransaction((client) =>
              generateSchemaProjection(client, new ModuleRegistry(() => new Set()), {
                agentProjectItemId: agent.projectItemId,
                now: NOW,
              }),
            ),
          ),
        };
      } finally {
        await inTransaction((client) => clearForRun(client, agent.runId));
      }
    },
    shows: (f) => [f.database.id, f.item.id, f.title, f.view.id, f.relationProperty.id, f.systemProject.id, f.pageText],
    // A refusal names the database it refuses, as it does for a sensitive database the project may not read.
    echoes: (f) => [f.database.id, f.item.id, f.view.id, f.subpage.id],
    expectClosed: ({ reads, schema }, open, f) => {
      expectGenericReadsClosed(reads, open.reads, f, "agent");
      const databases = okOf(schema).databases.map((database) => database.databaseId);
      expect(databases).not.toContain(f.database.id);
      expect(databases).toHaveLength(okOf(open.schema).databases.length - f.databases.length);
    },
  }),

  defineSurface({
    name: "an external /mcp client's reads",
    observe: async (f) => ({
      reads: await genericReads({ reader: EXTERNAL }, f),
      schema: await attempt(() =>
        inTransaction((client) =>
          generateSchemaProjection(client, new ModuleRegistry(() => new Set()), { externalClient: true, now: NOW }),
        ),
      ),
    }),
    shows: (f) => [f.database.id, f.item.id, f.title, f.view.id, f.relationProperty.id, f.systemProject.id, f.pageText],
    echoes: (f) => [f.database.id, f.item.id, f.view.id, f.subpage.id],
    expectClosed: ({ reads, schema }, open, f) => {
      expectGenericReadsClosed(reads, open.reads, f, "external");
      const databases = okOf(schema).databases.map((database) => database.databaseId);
      expect(databases).not.toContain(f.database.id);
      expect(databases).toHaveLength(okOf(open.schema).databases.length - f.databases.length);
    },
  }),

  defineSurface({
    name: "requested writes",
    observe: async (f) => {
      const before = await storedState();
      const relation = {
        relationPropertyId: f.relationProperty.id,
        callerItemId: world.person.id,
        targetItemId: f.item.id,
      };
      const filesProjects = await inTenant(() => world.chokePoint.getPropertyByKey(world.files.id, "projects"));
      if (!filesProjects) throw new Error("Files has no projects relation");
      const writes: Record<string, Record<string, Attempt<string>>> = {};
      for (const [who, writer] of Object.entries(requestingWriters())) {
        const accepted = () => "accepted";
        writes[who] = {
          create: await observed((client) =>
            createItemWithClient(
              client,
              { databaseId: f.database.id, properties: { name: WRITTEN } },
              { writer, queueAffinity },
            ).then(accepted),
          ),
          update: await observed((client) =>
            updateItemWithClient(
              client,
              { databaseId: f.database.id, itemId: f.item.id, propertiesPatch: { name: WRITTEN } },
              { writer, queueAffinity },
            ).then(accepted),
          ),
          trash: await observed((client) =>
            itemDeleteWithClient(client, f.database.id, f.item.id, { queueAffinity, writer }).then(accepted),
          ),
          restore: await observed((client) =>
            restoreItemWithClient(client, f.database.id, f.trashedItem.id, queueAffinity, world.userId, writer).then(
              accepted,
            ),
          ),
          relate: await observed((client) =>
            createRelationWithClient(client, relation, undefined, writer).then(accepted),
          ),
          unrelate: await observed((client) =>
            deleteRelationWithClient(client, relation, undefined, writer).then(accepted),
          ),
          // The satellites sit in open databases, so only what the app module hides about them refuses these.
          replaySatellite: await observed((client) =>
            createItemWithClient(
              client,
              {
                databaseId: world.files.id,
                idempotencyKey: f.filesIdempotencyKey,
                properties: { name: WRITTEN, type: "png" },
              },
              { writer, queueAffinity },
            ).then(accepted),
          ),
          updateSatellite: await observed((client) =>
            updateItemWithClient(
              client,
              { databaseId: world.files.id, itemId: f.filesItem.id, propertiesPatch: { name: WRITTEN } },
              { writer, queueAffinity },
            ).then(accepted),
          ),
          updateSystemProject: await observed((client) =>
            updateItemWithClient(
              client,
              { databaseId: world.projects.id, itemId: f.systemProject.id, propertiesPatch: { name: WRITTEN } },
              { writer, queueAffinity },
            ).then(accepted),
          ),
          relateSatellite: await observed((client) =>
            createRelationWithClient(
              client,
              {
                relationPropertyId: filesProjects.id,
                callerItemId: f.filesItem.id,
                targetItemId: world.agent.projectItemId,
              },
              undefined,
              writer,
            ).then(accepted),
          ),
          restoreSatellite: await observed((client) =>
            restoreItemWithClient(
              client,
              world.files.id,
              f.trashedFilesItem.id,
              queueAffinity,
              world.userId,
              writer,
            ).then(accepted),
          ),
          trashSatellite: await observed((client) =>
            itemDeleteWithClient(client, world.files.id, f.filesItem.id, { queueAffinity, writer }).then(accepted),
          ),
        };
      }
      return { writes, unchanged: JSON.stringify(await storedState()) === JSON.stringify(before) };
    },
    shows: () => [],
    echoes: (f) => [f.database.id, f.item.id, f.filesItem.id, f.trashedFilesItem.id, f.systemProject.id],
    expectClosed: (closed, open) => {
      const answers = (observation: typeof open) =>
        Object.values(observation.writes).flatMap((byWriter) => Object.values(byWriter));
      expect(answers(open)).toHaveLength(36);
      for (const answer of answers(open)) expect(answer).toEqual({ ok: "accepted" });
      for (const answer of answers(closed)) {
        expect(failureOfAttempt(answer)).toMatchObject({ status: 403, code: "app_module_disabled" });
      }
      expect(JSON.stringify(closed)).not.toContain(WRITTEN);
      // Nothing was written, while the app module was on or off.
      expect([open.unchanged, closed.unchanged]).toEqual([true, true]);
    },
  }),

  defineSurface({
    name: "the trash list",
    observe: async (f) => ({
      // The items of the app module that the purge sweep would take up first, were they old enough.
      candidates: await read(async () => {
        const found = await inTransaction((client) => findItemsDeletedBefore(client, new Date()));
        return found
          .map((item) => item.id)
          .filter((id) => trashedIdsOf(f).includes(id))
          .sort();
      }),
      list: await read(() =>
        createTrashItemsRouteHandler(dataPool)({
          req: { url: "/api/trash/items" },
          identity: { user: { locale: "en" } },
        }),
      ),
      accountTrashItems: (await read(() => getProfileAccountSummary(dataPool, { userId: world.userId }))) as unknown,
    }),
    shows: (f) => trashedIdsOf(f),
    expectClosed: (closed, open) => {
      expect(okOf(open.candidates)).toHaveLength(4);
      expect(closed.candidates).toEqual({ ok: [] });
      const [closedList, openList] = [bodyOf(trashListSchema, closed.list), bodyOf(trashListSchema, open.list)];
      // What the app module left in the trash is neither listed nor counted.
      expect(closedList.totalCount).toBe(openList.totalCount - 4);
      expect(closedList.items).toHaveLength(openList.items.length - 4);
    },
    whileClosed: async (f) => {
      const ids = trashedIdsOf(f);
      const restored = bodyOf(
        restoreSchema,
        await read(() =>
          createTrashRestoreRouteHandler(dataPool)({
            body: { itemIds: ids, databaseIds: [f.database.id] },
            identity: { user: { id: world.userId } },
          }),
        ),
      );
      expect(restored.results).toEqual([
        { id: f.database.id, kind: "database", status: "not_found" },
        ...ids.map((id) => ({ id, kind: "item", status: "not_found" })),
      ]);
      const purged = await agedPastRetention(ids, async () => {
        // The sweep does not offer the items as candidates, and a purge asked for one by its id leaves it alone too.
        const swept = await inTenant(() => purgeExpiredTrash(dataPool, fakeStorage()));
        const asked = await Promise.all(
          ids.map((id) => inTenant(() => world.chokePoint.purgeExpiredTrashSubtree(id, new Date()))),
        );
        expect(asked).toEqual(ids.map(() => ({ purgedItemIds: [], blobStorageKeys: [] })));
        return swept;
      });
      expect([purged, await stillPresent(ids)]).toEqual([0, [...ids].sort()]);
    },
  }),

  defineSurface({
    name: "the blob read",
    observe: async (f) => ({
      held: await read(() =>
        inTransaction(async (client) => ({
          moduleBlob: f.blobId === null ? null : await isBlobHeldOnlyByHiddenItems(client, f.blobId),
          filesBlob: await isBlobHeldOnlyByHiddenItems(client, f.filesBlobId),
        })),
      ),
      fileName: await read(() =>
        inTransaction((client) =>
          findFileItemByBlobId(client, world.files.id, f.filesBlobId, { hideSatellites: true }),
        ),
      ),
    }),
    shows: (f) => [f.filesItem.id, f.filesTitle],
    expectClosed: ({ held, fileName }, open, f) => {
      // The blobs only hidden items hold are served as a blob that does not exist, and the file is not named.
      expect(okOf(open.held)).toEqual({ moduleBlob: f.blobId === null ? null : false, filesBlob: false });
      expect(okOf(held)).toEqual({ moduleBlob: f.blobId === null ? null : true, filesBlob: true });
      expect(fileName).toEqual({ ok: null });
    },
  }),

  defineSurface({
    name: "the Semp ref context",
    observe: async (f) => ({
      contexts: await Promise.all(
        f.semp.refs.map((ref) => read(() => inTransaction((client) => readSempRefContext(client, ref)))),
      ),
      agentContexts: await Promise.all(
        f.semp.refs.map((ref) =>
          read(() =>
            inTransaction((client) =>
              readSempRefContext(client, ref, { agentProjectItemId: world.agent.projectItemId }),
            ),
          ),
        ),
      ),
      history: await read(async () => {
        const page = await inTransaction((client) => listSempThreadMessages(client, f.semp.threadId, 50, null));
        return page.rows.map(({ role, text, context }) => ({ role, text, context }));
      }),
      validated: await read(() => inTransaction((client) => validateSempMessageRefs(client, f.semp.refs))),
      // The Person, whom the app module's system project is related to.
      personRef: await read(() =>
        inTransaction((client) =>
          readSempRefContext(client, { kind: "item", itemId: world.person.id, databaseId: world.people.id }),
        ),
      ),
      // The Inbox item the card was recognized from, which no app module hides, and the card it is related to.
      inboxSource: await read(() =>
        inTransaction(async (client) => {
          const inbox = await getDatabaseByModuleId(client, INBOX_MODULE_ID);
          if (!inbox) throw new Error("The Inbox database was not seeded");
          return readSempRefContext(client, { kind: "item", itemId: f.card.sourceId, databaseId: inbox.id });
        }),
      ),
    }),
    shows: (f) => [f.item.id, f.title, f.systemProject.id, f.filesItem.id, f.pageText, f.card.cardId],
    echoes: (f) => f.semp.refs.flatMap((ref) => ("itemId" in ref ? [ref.itemId] : [])),
    expectClosed: ({ contexts, agentContexts, history, validated, inboxSource, personRef }, open, f) => {
      // Every reference to an item the app module hides reads as an item that no longer exists.
      for (const answer of [...contexts, ...agentContexts]) expect(answer).toEqual({ ok: null });
      // The Inbox item is still read, without the card that writes to the app module.
      expect(okOf(open.inboxSource)).not.toBeNull();
      expect(okOf(inboxSource)).not.toBeNull();
      // The Person is still read, without the system project of the app module among the projects it names.
      const projectNames = (answer: typeof personRef) =>
        relationNamesSchema.parse(okOf(answer)).details.relations.projects?.names ?? [];
      expect(projectNames(personRef)).toHaveLength(projectNames(open.personRef).length - 1);
      expect(okOf(history).filter(({ role }) => role === "user")).toEqual([
        { role: "user", text: `Look at ${f.appModule}`, context: [] },
      ]);
      expect(failureOfAttempt(validated)).toMatchObject({ status: 400, code: "validation_failed" });
    },
    whileClosed: async (f) => {
      // Nothing stored was changed: the message still carries every reference.
      const { rows } = await adminPool.query<{ context: unknown }>(
        "SELECT context FROM semp_messages WHERE tenant_id = $1 AND thread_id = $2 AND role = 'user'",
        [world.tenantId, f.semp.threadId],
      );
      expect(rows.map((row) => row.context)).toEqual([f.semp.refs]);
    },
  }),

  defineSurface({
    name: "the heartbeat listing",
    observe: async (f) => {
      const list = createHeartbeatListTool(dataPool);
      const history = createHeartbeatHistoryTool(dataPool);
      return {
        chatRun: await read(() => list(world.agent.chatRunId, {})),
        projectRun: await read(() => list(world.agent.runId, {})),
        systemProjectRun: await read(() => list(f.systemProjectRunId, {})),
        history: await read(() => history(world.agent.chatRunId, { heartbeatId: f.watchingHeartbeatId })),
        // The sweep selects what is due; it is asked in a transaction that is rolled back.
        swept: await observed(async (client) =>
          (await sweepDueHeartbeats(client)).fired.map((fired) => fired.id).sort(),
        ),
        // A change to the database announces itself to the heartbeats that watch it. The jobs this call queued, and no
        // earlier one, are read back in the transaction that is rolled back.
        triggered: await observed(async (client) => {
          const queued = async () => {
            const { rows } = await client.query<{ id: string; heartbeat_id: string }>(
              `SELECT id::text, payload -> 'payload' ->> 'heartbeatId' AS heartbeat_id FROM graphile_worker._private_jobs
                WHERE payload -> 'payload' ->> 'heartbeatId' = ANY($1::text[])`,
              [f.heartbeatIds],
            );
            return rows;
          };
          const before = new Set((await queued()).map((job) => job.id));
          await triggerOnItemEventHeartbeats(client, f.database.id, "create", MISSING_ID);
          return (await queued())
            .filter((job) => !before.has(job.id))
            .map((job) => job.heartbeat_id)
            .sort();
        }),
      };
    },
    shows: (f) => [f.watchingHeartbeatId, ...f.heartbeatIds],
    echoes: (f) => [f.watchingHeartbeatId],
    expectClosed: (closed, open, f) => {
      // Something of the app module was due, so the clean sweep is not an idle one.
      expect(okOf(open.swept).filter((id) => f.heartbeatIds.includes(id))).not.toEqual([]);
      expect(okOf(closed.swept)).toHaveLength(
        okOf(open.swept).length - okOf(open.swept).filter((id) => f.heartbeatIds.includes(id)).length,
      );
      // The heartbeat that watches the database is announced to while the app module is on, and not while it is off.
      expect(okOf(open.triggered)).toContain(f.watchingHeartbeatId);
      expect(closed.triggered).toEqual({ ok: [] });
      // A heartbeat of the app module is not found by its id, as one that does not exist.
      expect(closed.history).toEqual({ ok: { error: true, result: `Heartbeat ${f.watchingHeartbeatId} not found` } });
    },
  }),

  defineSurface({
    name: "the writable proposal targets, the Inbox types and the cards count",
    observe: async (f) => ({
      targets: await read(() => inTransaction((client) => listWritableProposalTargets(client))),
      types: await read(() => createInboxTypesRouteHandler(dataPool)({ identity: { user: { locale: "en" } } })),
      cardsCount: await read(() =>
        inTransaction((client) => countOpenInboxCards(client, { ownerUserId: world.userId })),
      ),
      cards: await read(() =>
        inTransaction((client) => listInboxCards(client, { ownerUserId: world.userId, locale: "en" })),
      ),
      proposal: await read(() => createInboxProposalGetTool(dataPool)(f.card.runId, { proposalId: f.card.cardId })),
      unknownProposal: await read(() => createInboxProposalGetTool(dataPool)(f.card.runId, { proposalId: MISSING_ID })),
      threadContext: await read(() => inTransaction((client) => loadInboxCardThreadContext(client, f.card.sourceId))),
      confirm: await observed(async (client) => {
        const proposals = await getDatabaseByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
        if (!proposals) throw new Error("The proposals database was not seeded");
        await confirmProposalWithClient(
          client,
          { processingProposalsDatabaseId: proposals.id },
          f.card.cardId,
          undefined,
          world.userId,
        );
        return "accepted";
      }),
    }),
    shows: (f) => [f.database.id, f.card.cardId, ...(f.inboxTypeId === null ? [] : [f.inboxTypeId])],
    echoes: (f) => [f.card.cardId, f.database.id],
    expectClosed: (closed, open, f) => {
      expect(okOf(closed.targets).map((target) => target.databaseId)).not.toContain(f.database.id);
      expect(okOf(closed.targets)).toHaveLength(okOf(open.targets).length - f.databases.length);
      expect(okOf(closed.cardsCount)).toBe(okOf(open.cardsCount) - 1);
      expect(okOf(closed.cards).total).toBe(okOf(open.cards).total - 1);
      const [closedTypes, openTypes] = [bodyOf(typesSchema, closed.types), bodyOf(typesSchema, open.types)];
      expect(closedTypes.types).toHaveLength(openTypes.types.length - (f.inboxTypeId === null ? 0 : 1));
      // The card of the app module reads as a proposal that does not exist, and its thread says nothing of it.
      expect(closed.proposal).toEqual({ ok: { error: true, result: "Proposal not found" } });
      expect(closed.unknownProposal).toEqual({ ok: { error: true, result: "Proposal not found" } });
      expect(closed.threadContext).toEqual({ ok: null });
      expect(open.confirm).toEqual({ ok: "accepted" });
      // The card itself is refused before anything of it is written, not by the write into the database.
      expect(failureOfAttempt(closed.confirm)).toMatchObject({
        status: 403,
        code: "app_module_disabled",
        details: { field: "target" },
      });
    },
  }),

  defineSurface({
    name: "the Semp status summary",
    observe: async (f) => ({
      summary: await read(() => getSempStatusSummary(dataPool)),
      report: await read(() => getSempStatusReport(dataPool)),
      profile: await read(() => getProfileAccountSummary(dataPool, { userId: world.userId })),
      unread: await read(() => inTransaction((client) => listUnreadNotificationsForUser(client, world.userId))),
      byId: await Promise.all(
        f.notificationIds.map((id) => read(() => inTransaction((client) => getNotificationById(client, id)))),
      ),
      visited: await Promise.all(
        f.notificationIds.map((id) =>
          observed(async (client) => (await visitNotification(client, world.userId, id))?.id ?? null),
        ),
      ),
    }),
    shows: (f) => [f.item.id, ...f.notificationIds],
    expectClosed: (closed, open, f) => {
      // The automation problem of the item is not counted, listed or announced.
      expect(okOf(closed.summary).activeCount).toBe(okOf(open.summary).activeCount - 1);
      expect(okOf(closed.report).activeCount).toBe(okOf(open.report).activeCount - 1);
      expect(okOf(closed.report).problems).toHaveLength(okOf(open.report).problems.length - 1);
      // The problem that recovered once is not listed as resolved either.
      expect(okOf(open.report).resolvedRecent.length).toBeGreaterThan(0);
      expect(okOf(closed.report).resolvedRecent).toHaveLength(okOf(open.report).resolvedRecent.length - 1);
      expect(okOf(closed.profile).problemCount).toBe(okOf(open.profile).problemCount - 1);
      expect(okOf(closed.unread)).toHaveLength(okOf(open.unread).length - f.notificationIds.length);
      // Its notifications are not found by their ids, and a visit does not read them.
      expect(closed.byId).toEqual(f.notificationIds.map(() => ({ ok: null })));
      expect(closed.visited).toEqual(f.notificationIds.map(() => ({ ok: null })));
      expect(open.visited).toEqual(f.notificationIds.map((id) => ({ ok: id })));
    },
  }),
];

describe.each(APP_MODULES)("the app module $key", ({ key }) => {
  it.each(SURFACES)(
    "$name",
    async (surface) => {
      const f = fixtures.get(key);
      if (!f) throw new Error(`${key} was not seeded`);
      await surface.run(f);
    },
    CASE_TEST_TIMEOUT_MS,
  );
});
