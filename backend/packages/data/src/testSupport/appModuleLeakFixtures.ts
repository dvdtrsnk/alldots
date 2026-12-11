import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant, type SempMessageRef } from "@alldots/shared";
import { insertAgentRunEvent } from "../agentRuns/agentRunEventsStore.js";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import { APP_MODULES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createUser } from "../auth/usersStore.js";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { insertValueLink } from "../chokePoint/valueLinksStore.js";
import { requireAffectedRows, withTransaction } from "../db/pool.js";
import { createDocStore } from "../docs/docStore.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { ensureItemAutomation, markItemAutomationError } from "../library/itemAutomationStore.js";
import { COVER_OVERRIDE_KEY, COVER_SOURCE_KEY } from "../library/libraryModuleContract.js";
import { recomputeRollupCell } from "../rollup/recompute.js";
import { PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { createInboxTypeWithClient } from "../inbox/inboxTypesStore.js";
import { splitInboxSourceWithClient } from "../inbox/proposalSplit.js";
import { INBOX_TYPE_TARGET_DATABASES } from "../inbox/inboxTypeTargets.js";
import { writeNotification } from "../notifications/notify.js";
import { createHeartbeatCreateTool } from "../scheduler/heartbeatWriteAgentTools.js";
import { createHeartbeat } from "../scheduler/schedulerStore.js";
import {
  COMPANIES_MODULE_ID,
  EVENTS_MODULE_ID,
  FILES_MODULE_ID,
  PEOPLE_MODULE_ID,
  PROJECTS_MODULE_ID,
} from "../seed/tenDatabaseKeys.js";
import { INBOX_ITEM_TYPES_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { validateSempMessageRefs } from "../semp/sempMessageRefs.js";
import { claimSempMessage, finishSempMessageTurn, startSempMessageTurn } from "../semp/sempMessagesStore.js";
import { raiseProblem, resolveProblem } from "../semp/sempProblemsStore.js";
import type { SempReplyChange } from "../semp/sempReplyChanges.js";
import type { SempReplySummary } from "../semp/sempReplySummary.js";
import { createSempChatThread, sendSempMessage } from "../sempThreads/sempThreadsStore.js";
import { automationProblemKey } from "../semp/sourceProblemKeys.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import type { DatabaseRow, ItemRow, PropertyRow, ViewRow } from "../types.js";
import { setAppModulesForTest } from "./appModuleFixtures.js";
import { seedGuidanceWithDriftFinding, type GuidanceWithDriftFinding } from "./appModuleLeakGuidance.js";
import { createInboxCardThread, type InboxCardThread } from "./inboxCardThreadFixtures.js";
import { createTestProjectItem } from "./projectFixtures.js";
import { createTestTenant } from "./tenantFixtures.js";
import type {
  ArchivedInlineDatabaseWithItem,
  BlobInlineDatabase,
  InlineDatabaseHost,
  LiveInlineDatabase,
} from "./appModuleLeakInlineDatabases.js";

const IMAGE_BYTES = 5;

const heartbeatCreatedSchema = z.object({ heartbeatId: z.uuid() });

/** The id the `heartbeat.create` tool answers with, or the failure it answered with. */
function createdHeartbeatId(answer: { error: boolean; result: string }, what: string): string {
  if (answer.error) throw new Error(`The ${what} was not created: ${answer.result}`);
  return heartbeatCreatedSchema.parse(JSON.parse(answer.result)).heartbeatId;
}

/**
 * A tenant that holds the data of every app module of `APP_MODULES`, written through the production paths while every
 * app module is on, so a test can switch one off and ask every surface what it still tells about it. The caller owns
 * the pools.
 */
export interface AppModuleLeakWorld {
  tenantId: string;
  userId: string;
  adminPool: Pool;
  pool: Pool;
  chokePoint: ChokePoint;
  people: DatabaseRow;
  files: DatabaseRow;
  projects: DatabaseRow;
  events: DatabaseRow;
  /** A Person that every app module's item and system project is related to, and so is the agent's project. */
  person: ItemRow;
  /** A Company that the system project of every app module leads to, for the derived values of an Event. */
  company: ItemRow;
  /** A Project that owns no database, with the run of an agent that works in it and a chat run that works in none. */
  agent: { projectItemId: string; runId: string; chatRunId: string };
  /** A daily heartbeat of the agent's project that names no database, which a rule update may point at one. */
  visibleHeartbeatId: string;
}

/** What `seedAppModuleLeakData` wrote for one app module. Every value in `secrets` must vanish while it is off. */
export interface AppModuleLeakData {
  appModule: AppModuleKey;
  /** The first database the app module owns; the catalog gives each of the current ones a single database. */
  database: DatabaseRow;
  databases: DatabaseRow[];
  /** The system project that owns the database. */
  systemProject: ItemRow;
  item: ItemRow;
  title: string;
  /** What the item holds in a free text property of the database; `null` when the database has none. */
  text: string | null;
  /** A select property of the database that the item holds a choice in. */
  facetKey: string;
  /** The blob the item references through an image property of the database; `null` when the database has none. */
  blobId: string | null;
  trashedItem: ItemRow;
  /** The text of a block of the item's own page. */
  pageText: string;
  /** A Pages item below the item, its title, and the text of a block of its page. */
  subpage: ItemRow;
  subpageTitle: string;
  subpageText: string;
  /** A subpage of the item that was trashed on its own. */
  trashedSubpage: ItemRow;
  /** A table view of the database, and a run of an agent that works in its system project. */
  view: ViewRow;
  systemProjectRunId: string;
  /**
   * A curated view that holds the item, the system project, the Files item, a Person, and the trashed item and Files
   * item. It lies in no database, so the person may read it; its members are what the app module hides.
   */
  curatedView: ViewRow;
  /**
   * An inline database the item owns, that was archived, and its name.
   */
  archivedInlineDatabase: DatabaseRow;
  archivedInlineName: string;
  /**
   * The archived inline databases below a page that was trashed on its own, under the item and under the Files item,
   * each with an item that holds a blob only what the app module hides holds.
   */
  blobInlineDatabases: BlobInlineDatabase[];
  /**
   * An archived inline database of the system project that still holds a live item (the person archived the database,
   * not its item). Like the live inline databases, its item is read by id and no secret; the record and the name of
   * the database are secrets of every surface but the reads by id that the matrix pins.
   */
  archivedInlineWithItem: ArchivedInlineDatabaseWithItem;
  /**
   * The archived inline databases that hang under what the app module hides without being in a closed database: the
   * Files item, the page below it, and the item's subpage.
   */
  hostedInlineDatabases: {
    host: Exclude<InlineDatabaseHost, "item">;
    database: DatabaseRow;
    name: string;
  }[];
  /**
   * The LIVE inline databases that hang under the item and under the same three things, each with an item and a block
   * on that item's page. They lie in no database of the app module, so no reader is refused them while it is off: a
   * known gap that is pinned and not a secret (see `secrets`).
   */
  liveInlineDatabases: LiveInlineDatabase[];
  /** The relation property from People into the database, and the Person's relation to the item. */
  relationProperty: PropertyRow;
  /** The relation property from the database back to People, and the item's relation to the Person. */
  backProperty: PropertyRow;
  /** A rollup of People that counts the Person's relation into the database. */
  rollupProperty: PropertyRow;
  /** A Files item linked to the item only, with the blob of its own file and the idempotency key it was created by. */
  filesItem: ItemRow;
  filesTitle: string;
  filesBlobId: string;
  filesIdempotencyKey: string;
  /** A Pages item below the Files item. Like the item's subpage, it is no secret (see `secrets`). */
  satelliteSubpageId: string;
  /** A Files item linked to the item only that was trashed. */
  trashedFilesItem: ItemRow;
  /** A page below the Files item that was trashed on its own. */
  trashedSatelliteSubpage: ItemRow;
  /**
   * A Person whose only Project is the system project, with the links that name the app module's items as sources:
   * a broken link of `name` (the sources are the item, the system project and the Files item) and a broken link of
   * the relation property into the database, which a relink would follow to the item (another Person's edge).
   */
  holder: ItemRow;
  /** An Event of the system project, whose derived company leads through it. */
  event: ItemRow;
  /**
   * An `onItemEvent` heartbeat that watches the database, a daily heartbeat of the person's own in the system project,
   * and every heartbeat that belongs to the app module.
   */
  watchingHeartbeatId: string;
  systemHeartbeatId: string;
  heartbeatIds: string[];
  /**
   * The guidance of the system project (written by the world's person) and an active drift finding about it, which the
   * guidance screen reads and resolves, with the texts they hold.
   */
  guidance: GuidanceWithDriftFinding;
  /** A pending proposal card that writes into the database. */
  card: InboxCardThread;
  /** A pending proposal card that writes into People, so a revision of it is what names the database. */
  openCard: InboxCardThread;
  /** A pending proposal card that adds to the page of the item's subpage, which lies under the closed database. */
  pageCard: InboxCardThread;
  /** A pending proposal card that adds to the page below the Files item, which lies under a satellite. */
  satellitePageCard: InboxCardThread;
  /**
   * A sibling card of a split source: it writes into the database, and its source's thread (`splitSource`) is the one
   * that split it, so asking to split the sibling again is the call's own refusal while the app module is on.
   */
  siblingCardId: string;
  splitSource: InboxCardThread;
  /** An Inbox type that targets the database; `null` when no Inbox type may. */
  inboxTypeId: string | null;
  /** The notifications of the automation problem of the item, which was resolved once and raised again. */
  notificationIds: string[];
  /**
   * A chat thread: a message that carries these references to the app module's items, and the reply to it, which
   * names as the items it changed the item, the Files item and a Person (`changedItemIds`).
   */
  semp: { threadId: string; refs: SempMessageRef[]; replyMessageId: string; changedItemIds: string[] };
  /**
   * Ids, titles and texts that no surface may reveal while the app module is off. Two kinds of live object that hang
   * under the item, or under what the app module hides, are not among them. The live subpages and their titles: an
   * item of the Pages database answers a point read, a list and a count as it did before, and names its host as
   * `parentItemId`, and only its page is closed. The `liveInlineDatabases` with their items, their titles and the text
   * of their pages: no app module owns such a database, so its record, its listing, queries and counts, its items and
   * their pages are read by the person, an agent's project and an external client as before. The live item of
   * `archivedInlineWithItem` is the same kind of object. The archived inline databases themselves
   * (`archivedInlineDatabase`, `blobInlineDatabases`, `archivedInlineWithItem`, `hostedInlineDatabases`) are secrets:
   * the trash, the purge, the Semp references and the blob check hide them with their host. A read by id of one is
   * the exception, since its record is served as before; the matrix pins that too. All three are known gaps
   * (`appModulesLeakMatrix.test.ts`, "the known gaps"), so a later fix turns that surface around.
   */
  secrets: string[];
}

function relationKeyOf(key: AppModuleKey): string {
  return `leak${key.slice(0, 1).toUpperCase()}${key.slice(1)}`;
}

const BACK_RELATION_KEY = "leakPeople";

function rollupKeyOf(key: AppModuleKey): string {
  return `${relationKeyOf(key)}Count`;
}

/**
 * A tenant with its own user, the system seed, a Person, an agent's project and run, and the relation properties
 * People and Files need to point at an app module's database (the catalog's schemas are locked, which the admin pool
 * lifts). Every app module is switched on afterwards.
 */
export async function seedAppModuleLeakWorld(adminPool: Pool, pool: Pool): Promise<AppModuleLeakWorld> {
  const tenantId = await createTestTenant(adminPool);
  const userId = (
    await createUser(adminPool, {
      tenantId,
      email: `${randomUUID()}@example.test`,
      passwordHash: "unused",
      locale: "en",
    })
  ).id;
  await provisionTenant(pool, tenantId);
  await setAppModulesForTest(pool, tenantId, Object.fromEntries(APP_MODULES.map(({ key }) => [key, true])));
  const chokePoint = createChokePoint(pool);
  const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(tenantId, fn);
  const database = async (moduleId: string): Promise<DatabaseRow> => {
    const found = await inTenant(() => withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId)));
    if (!found) throw new Error(`The ${moduleId} database was not seeded`);
    return found;
  };
  const people = await database(PEOPLE_MODULE_ID);
  const files = await database(FILES_MODULE_ID);
  const projects = await database(PROJECTS_MODULE_ID);
  const events = await database(EVENTS_MODULE_ID);
  const companies = await database(COMPANIES_MODULE_ID);
  const appModuleDatabases = new Map<AppModuleKey, DatabaseRow>();
  for (const { key } of APP_MODULES) appModuleDatabases.set(key, await database(key));
  requireAffectedRows(
    await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = ANY($1::uuid[])", [
      [people.id, files.id, ...[...appModuleDatabases.values()].map((owned) => owned.id)],
    ]),
    "the unlock of the databases that get relation properties",
  );
  for (const { key } of APP_MODULES) {
    const target = appModuleDatabases.get(key);
    if (!target) throw new Error(`The ${key} database was not looked up`);
    await inTenant(() =>
      chokePoint.createRelationProperty({
        sourceDatabaseId: target.id,
        key: BACK_RELATION_KEY,
        name: BACK_RELATION_KEY,
        targetDatabaseId: people.id,
        cardinality: "many_to_many",
      }),
    );
    for (const source of [people, files]) {
      await inTenant(() =>
        chokePoint.createRelationProperty({
          sourceDatabaseId: source.id,
          key: relationKeyOf(key),
          name: relationKeyOf(key),
          targetDatabaseId: target.id,
          cardinality: "many_to_many",
        }),
      );
    }
    await inTenant(() =>
      chokePoint.createProperty({
        databaseId: people.id,
        key: rollupKeyOf(key),
        name: rollupKeyOf(key),
        type: "rollup",
        config: { relationPropertyKey: relationKeyOf(key), aggregation: "count" },
      }),
    );
  }
  const person = await inTenant(() =>
    chokePoint.createItem({ databaseId: people.id, properties: { name: `Leak person ${randomUUID().slice(0, 8)}` } }),
  );
  const projectItemId = await inTenant(() => createTestProjectItem(pool));
  const peopleProjects = await inTenant(() => chokePoint.getPropertyByKey(people.id, "projects"));
  if (!peopleProjects) throw new Error("People has no projects relation");
  await inTenant(() =>
    chokePoint.createRelation({
      relationPropertyId: peopleProjects.id,
      callerItemId: person.id,
      targetItemId: projectItemId,
    }),
  );
  const run = (input: { projectItemId?: string; threadId?: string }) =>
    inTenant(() => createAgentRun(pool, { triggeredBy: "user", task: "look around", ...input }));
  const chatThreadId = await inTenant(() => withTransaction(pool, createSempChatThread));
  const projectRun = await run({ projectItemId });
  const chatRun = await run({ projectItemId, threadId: chatThreadId });
  const company = await inTenant(() =>
    chokePoint.createItem({
      databaseId: companies.id,
      properties: { name: `Leak company ${randomUUID().slice(0, 8)}` },
    }),
  );
  const visibleHeartbeatId = createdHeartbeatId(
    await inTenant(() =>
      createHeartbeatCreateTool(pool)(projectRun.id, {
        projectItemId,
        name: "Visible heartbeat",
        task: "Look around",
        rule: { kind: "dailyTime", at: "10:00" },
      }),
    ),
    "visible heartbeat",
  );
  return {
    tenantId,
    userId,
    adminPool,
    pool,
    chokePoint,
    people,
    files,
    projects,
    events,
    person,
    company,
    agent: { projectItemId, runId: projectRun.id, chatRunId: chatRun.id },
    visibleHeartbeatId,
  };
}

/** The first writable property of `type` of the database, or `null`. */
async function userProperty(
  world: AppModuleLeakWorld,
  databaseId: string,
  types: readonly string[],
): Promise<PropertyRow | null> {
  const properties = await runInTenant(world.tenantId, () => world.chokePoint.listProperties(databaseId));
  return properties.find((property) => property.owner === "user" && types.includes(property.type)) ?? null;
}

async function newBlob(world: AppModuleLeakWorld): Promise<string> {
  const blob = await runInTenant(world.tenantId, () =>
    withTransaction(world.pool, async (client) =>
      createBlob(client, {
        mimeType: "image/png",
        byteSize: IMAGE_BYTES,
        storageKey: await tenantBlobStorageKey(client, `blobs/${randomUUID()}`),
      }),
    ),
  );
  return blob.id;
}

/**
 * Writes the data of one app module through the production paths while it is on: an item of its database with a text
 * and an image, a trashed item, the page of the item with a block and a subpage with a block, a Person related to the
 * item and to the system project, a Files item linked to the item only (live, and trashed) with the pages below it, a
 * heartbeat that watches the database, a pending proposal card, an Inbox type where one may target the database, and
 * the notifications of an automation problem that recovered once and failed again. Nothing is written for a database
 * the app module does not own; it is the caller's world that decides which app modules are on.
 */
export async function seedAppModuleLeakData(world: AppModuleLeakWorld, key: AppModuleKey): Promise<AppModuleLeakData> {
  const { chokePoint, pool, tenantId } = world;
  const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(tenantId, fn);
  const entry = APP_MODULES.find((appModule) => appModule.key === key);
  if (!entry) throw new Error(`${key} is not an app module`);
  const databases = await inTenant(() =>
    withTransaction(pool, async (client) => {
      const found: DatabaseRow[] = [];
      for (const moduleId of entry.databaseModuleIds) {
        const database = await getDatabaseByModuleId(client, moduleId);
        if (!database) throw new Error(`The ${moduleId} database was not seeded`);
        found.push(database);
      }
      return found;
    }),
  );
  // Everything below hangs off the first database. A catalog entry with more than one is seeded by extending this
  // fixture, not by letting its other databases go unprobed.
  if (databases.length !== 1) {
    throw new Error(`${key} owns ${databases.length} databases; the leak fixture seeds exactly one per app module`);
  }
  const [database] = databases;
  const systemProjectId = database?.ownerProjectItemId;
  if (!database || !systemProjectId) throw new Error(`${key} owns no database with a system project`);
  const systemProject = await inTenant(() => chokePoint.findItem(systemProjectId));
  if (!systemProject) throw new Error(`The system project of ${key} is missing`);

  const suffix = randomUUID().slice(0, 8);
  const title = `Leak ${key} item ${suffix}`;
  const trashedTitle = `Leak ${key} trashed ${suffix}`;
  const pageText = `Leak ${key} page text ${suffix}`;
  const subpageTitle = `Leak ${key} subpage ${suffix}`;
  const trashedSubpageTitle = `Leak ${key} trashed subpage ${suffix}`;
  const subpageText = `Leak ${key} subpage text ${suffix}`;
  const filesTitle = `Leak ${key} scan ${suffix}`;
  const filesSubpageTitle = `Leak ${key} scan page ${suffix}`;
  const trashedFilesTitle = `Leak ${key} trashed scan ${suffix}`;
  const trashedSatelliteSubpageTitle = `Leak ${key} trashed scan page ${suffix}`;
  const cardTitle = `Leak ${key} card ${suffix}`;
  const archivedInlineName = `Leak ${key} inline notes ${suffix}`;
  const curatedName = `Leak ${key} curated ${suffix}`;
  const textProperty = await userProperty(world, database.id, ["text", "longText", "url"]);
  const imageProperty = await userProperty(world, database.id, ["image"]);
  const facetProperty = await userProperty(world, database.id, ["select"]);
  const facetChoices = z.tuple([z.object({ key: z.string() })], z.unknown()).safeParse(facetProperty?.config.options);
  if (!facetProperty || !facetChoices.success) throw new Error(`The ${key} database has no select choice`);
  const facetChoice = facetChoices.data[0].key;
  const text =
    textProperty === null
      ? null
      : textProperty.type === "url"
        ? `https://leak.example/${suffix}`
        : `Leak ${key} text ${suffix}`;
  const blobId = imageProperty === null ? null : await newBlob(world);
  const properties: Record<string, unknown> = { name: title, [facetProperty.key]: facetChoice };
  if (textProperty !== null) properties[textProperty.key] = text;
  if (imageProperty !== null && blobId !== null) {
    properties[imageProperty.key] = { blobId };
    // A cover the person set names where it came from, which the Library's write rules require.
    if (imageProperty.key === COVER_OVERRIDE_KEY) properties[COVER_SOURCE_KEY] = "userImage";
  }

  const item = await inTenant(() => chokePoint.createItem({ databaseId: database.id, properties }));
  // The failure the Library's metadata job stores for an item it could not enrich, which the system health report counts.
  await inTenant(() =>
    withTransaction(pool, async (client) => {
      await ensureItemAutomation(client, item.id);
      await markItemAutomationError(client, item.id, `Leak ${key} failure ${suffix}`, "providerFailed");
    }),
  );
  const trashedItem = await inTenant(() =>
    chokePoint.createItem({ databaseId: database.id, properties: { name: trashedTitle } }),
  );
  // A curated view lies in no database, so what it lists is read by the person as the views of the open databases are.
  const curatedView = await inTenant(() =>
    chokePoint.createView({ type: "list", name: curatedName, config: { membership: "manual" } }),
  );
  const addToCuratedView = (member: ItemRow) =>
    inTenant(() => chokePoint.addViewItem({ viewId: curatedView.id, itemId: member.id, actor: { type: "user" } }));
  for (const member of [item, trashedItem, world.person, systemProject]) await addToCuratedView(member);
  await inTenant(() => chokePoint.softDeleteItem(database.id, trashedItem.id));

  // An inline database the item owns, that the person archived: the trash lists it until the app module hides its host.
  const archivedInlineDatabase = await inTenant(async () => {
    const inline = await chokePoint.createDatabase({ name: archivedInlineName, parentItemId: item.id });
    return chokePoint.archiveDatabase(inline.id);
  });

  const docs = createDocStore(pool);
  const pageBlockId = randomUUID();
  await inTenant(() =>
    docs.putBlock(item.id, { id: pageBlockId, flavour: "paragraph", fields: { text: pageText } }, "user"),
  );
  const created = await inTenant(() =>
    withTransaction(pool, (client) =>
      createSubpageWithClient(client, { parent: { itemId: item.id }, title: subpageTitle }, "user"),
    ),
  );
  const subpageId = created.pages[0]?.pageItemId;
  if (!subpageId) throw new Error(`The subpage of the ${key} item was not created`);
  const subpageBlockId = randomUUID();
  await inTenant(() =>
    docs.putBlock(subpageId, { id: subpageBlockId, flavour: "paragraph", fields: { text: subpageText } }, "user"),
  );
  const subpage = await inTenant(() => chokePoint.findItem(subpageId));
  if (!subpage) throw new Error(`The subpage of the ${key} item is missing`);

  const trashedSubpageId = (
    await inTenant(() =>
      withTransaction(pool, (client) =>
        createSubpageWithClient(client, { parent: { itemId: item.id }, title: trashedSubpageTitle }, "user"),
      ),
    )
  ).pages[0]?.pageItemId;
  if (!trashedSubpageId) throw new Error(`The trashed subpage of the ${key} item was not created`);
  await inTenant(() => chokePoint.softDeleteItem(subpage.databaseId, trashedSubpageId));
  const trashedSubpage = await inTenant(() => chokePoint.findItemIncludingDeleted(trashedSubpageId));
  if (!trashedSubpage) throw new Error(`The trashed subpage of the ${key} item is missing`);

  // An inline database of another page of `hostItemId`, archived once the page is trashed with an item inside it that
  // holds a blob that only what the app module hides holds. It hangs under a trashed page, so that trashing the item
  // above does not cascade into a database that refuses writes.
  const seedBlobInlineDatabase = async (
    host: BlobInlineDatabase["host"],
    hostItemId: string,
  ): Promise<BlobInlineDatabase> => {
    const blobId = await newBlob(world);
    const itemTitle = `Leak ${key} inline attachment of the ${host} ${suffix}`;
    const name = `Leak ${key} inline of the trashed page of the ${host} ${suffix}`;
    const pageId = (
      await inTenant(() =>
        withTransaction(pool, (client) =>
          createSubpageWithClient(
            client,
            { parent: { itemId: hostItemId }, title: `Leak ${key} blob page of the ${host} ${suffix}` },
            "user",
          ),
        ),
      )
    ).pages[0]?.pageItemId;
    if (!pageId) throw new Error(`The blob page below the ${host} of ${key} was not created`);
    const database = await inTenant(async () => {
      const inline = await chokePoint.createDatabase({ name, parentItemId: pageId });
      await chokePoint.createProperty({ databaseId: inline.id, key: "name", name: "Name", type: "title" });
      await chokePoint.createProperty({ databaseId: inline.id, key: "attachment", name: "Attachment", type: "file" });
      return inline;
    });
    const item = await inTenant(() =>
      chokePoint.createItem({
        databaseId: database.id,
        properties: { name: itemTitle, attachment: { blobId } },
      }),
    );
    await inTenant(() => chokePoint.softDeleteItem(subpage.databaseId, pageId));
    await inTenant(() => chokePoint.archiveDatabase(database.id));
    return { host, pageId, database, name, item, itemTitle, blobId };
  };
  const blobInlineDatabases = [await seedBlobInlineDatabase("item", item.id)];

  // An archived inline database of the system project that still holds a live item. No row trashes the system project,
  // so no write refuses on it (an archived database that holds items refuses the trashing of its owner).
  const archivedWithItemName = `Leak ${key} archived notes with an item ${suffix}`;
  const archivedWithItemTitle = `Leak ${key} archived note ${suffix}`;
  const archivedInlineWithItem = await inTenant(async () => {
    const inline = await chokePoint.createDatabase({ name: archivedWithItemName, parentItemId: systemProject.id });
    await chokePoint.createProperty({ databaseId: inline.id, key: "name", name: "Name", type: "title" });
    const heldItem = await chokePoint.createItem({
      databaseId: inline.id,
      properties: { name: archivedWithItemTitle },
    });
    return {
      database: await chokePoint.archiveDatabase(inline.id),
      name: archivedWithItemName,
      item: heldItem,
      itemTitle: archivedWithItemTitle,
    };
  });

  const viewName = `Leak ${key} view ${suffix}`;
  const view = await inTenant(() => chokePoint.createView({ databaseId: database.id, type: "table", name: viewName }));
  const systemProjectRun = await inTenant(() =>
    createAgentRun(pool, { projectItemId: systemProject.id, triggeredBy: "user", task: "look around" }),
  );

  const relationKey = relationKeyOf(key);
  const relate = async (source: DatabaseRow, caller: ItemRow, target: ItemRow): Promise<PropertyRow> => {
    const property = await inTenant(() => chokePoint.getPropertyByKey(source.id, relationKey));
    if (!property) throw new Error(`${source.key ?? source.id} has no ${relationKey} property`);
    await inTenant(() =>
      chokePoint.createRelation({ relationPropertyId: property.id, callerItemId: caller.id, targetItemId: target.id }),
    );
    return property;
  };
  const relationProperty = await relate(world.people, world.person, item);
  const peopleProjects = await inTenant(() => chokePoint.getPropertyByKey(world.people.id, "projects"));
  if (!peopleProjects) throw new Error("People has no projects relation");
  await inTenant(() =>
    chokePoint.createRelation({
      relationPropertyId: peopleProjects.id,
      callerItemId: world.person.id,
      targetItemId: systemProject.id,
    }),
  );
  const rollupProperty = await inTenant(() => chokePoint.getPropertyByKey(world.people.id, rollupKeyOf(key)));
  const backProperty = await inTenant(() => chokePoint.getPropertyByKey(database.id, BACK_RELATION_KEY));
  if (!rollupProperty || !backProperty) throw new Error(`The relation properties of ${key} are missing`);
  await inTenant(() =>
    chokePoint.createRelation({
      relationPropertyId: backProperty.id,
      callerItemId: item.id,
      targetItemId: world.person.id,
    }),
  );
  await inTenant(() => recomputeRollupCell(pool, rollupProperty.id, world.person.id));

  const filesBlobId = await newBlob(world);
  const filesIdempotencyKey = `leak-${key}-scan-${suffix}`;
  const filesItem = await inTenant(() =>
    chokePoint.createItem({
      databaseId: world.files.id,
      idempotencyKey: filesIdempotencyKey,
      properties: { name: filesTitle, type: "png", file: { blobId: filesBlobId } },
    }),
  );
  await relate(world.files, filesItem, item);
  await addToCuratedView(filesItem);
  const satelliteSubpageId = (
    await inTenant(() =>
      withTransaction(pool, (client) =>
        createSubpageWithClient(client, { parent: { itemId: filesItem.id }, title: filesSubpageTitle }, "user"),
      ),
    )
  ).pages[0]?.pageItemId;
  if (!satelliteSubpageId) throw new Error(`The page below the Files item of ${key} was not created`);
  const trashedFilesItem = await inTenant(() =>
    chokePoint.createItem({ databaseId: world.files.id, properties: { name: trashedFilesTitle, type: "png" } }),
  );
  await relate(world.files, trashedFilesItem, item);
  await addToCuratedView(trashedFilesItem);
  await inTenant(() => chokePoint.softDeleteItem(world.files.id, trashedFilesItem.id));
  const trashedSatelliteSubpageId = (
    await inTenant(() =>
      withTransaction(pool, (client) =>
        createSubpageWithClient(
          client,
          { parent: { itemId: filesItem.id }, title: trashedSatelliteSubpageTitle },
          "user",
        ),
      ),
    )
  ).pages[0]?.pageItemId;
  if (!trashedSatelliteSubpageId) throw new Error(`The trashed page below the Files item of ${key} was not created`);
  await inTenant(() => chokePoint.softDeleteItem(subpage.databaseId, trashedSatelliteSubpageId));
  const trashedSatelliteSubpage = await inTenant(() => chokePoint.findItemIncludingDeleted(trashedSatelliteSubpageId));
  if (!trashedSatelliteSubpage) throw new Error(`The trashed page below the Files item of ${key} is missing`);
  blobInlineDatabases.push(await seedBlobInlineDatabase("satellite", filesItem.id));

  // Archived inline databases hosted by what the app module hides: a satellite, a page below one, and the item's page.
  const hostedInlineDatabases: AppModuleLeakData["hostedInlineDatabases"] = [];
  for (const [host, hostItemId] of [
    ["satellite", filesItem.id],
    ["pageUnderSatellite", satelliteSubpageId],
    ["pageUnderItem", subpage.id],
  ] as const) {
    const name = `Leak ${key} inline of ${host} ${suffix}`;
    const database = await inTenant(async () => {
      const inline = await chokePoint.createDatabase({ name, parentItemId: hostItemId });
      return chokePoint.archiveDatabase(inline.id);
    });
    hostedInlineDatabases.push({ host, database, name });
  }

  // Live inline databases hosted by the same things and by the item, each with an item and a block on its page. They
  // lie in no database of the app module, which is why a reader that only looks at the owner of the database reads them.
  const liveInlineDatabases: LiveInlineDatabase[] = [];
  for (const [host, hostItemId] of [
    ["item", item.id],
    ["satellite", filesItem.id],
    ["pageUnderSatellite", satelliteSubpageId],
    ["pageUnderItem", subpage.id],
  ] as const) {
    const name = `Leak ${key} live inline of ${host} ${suffix}`;
    const itemTitle = `Leak ${key} live inline item of ${host} ${suffix}`;
    const liveText = `Leak ${key} live inline page text of ${host} ${suffix}`;
    const liveDatabase = await inTenant(async () => {
      const inline = await chokePoint.createDatabase({ name, parentItemId: hostItemId });
      await chokePoint.createProperty({ databaseId: inline.id, key: "name", name: "Name", type: "title" });
      return inline;
    });
    const liveItem = await inTenant(() =>
      chokePoint.createItem({ databaseId: liveDatabase.id, properties: { name: itemTitle } }),
    );
    await inTenant(() =>
      docs.putBlock(liveItem.id, { id: randomUUID(), flavour: "paragraph", fields: { text: liveText } }, "user"),
    );
    liveInlineDatabases.push({
      host,
      hostItemId,
      database: liveDatabase,
      name,
      item: liveItem,
      itemTitle,
      pageText: liveText,
    });
  }

  // An Event of the system project, whose derived company leads through the project, which has a company of its own.
  const projectCompany = await inTenant(() => chokePoint.getPropertyByKey(world.projects.id, "company"));
  const eventProject = await inTenant(() => chokePoint.getPropertyByKey(world.events.id, "project"));
  if (!projectCompany || !eventProject)
    throw new Error("Projects or Events lack the relation the derived company needs");
  await inTenant(() =>
    chokePoint.createRelation({
      relationPropertyId: projectCompany.id,
      callerItemId: systemProject.id,
      targetItemId: world.company.id,
    }),
  );
  const event = await inTenant(() =>
    chokePoint.createItem({
      databaseId: world.events.id,
      properties: { name: `Leak ${key} event ${suffix}`, date: "2026-03-02" },
    }),
  );
  await inTenant(() =>
    chokePoint.createRelation({
      relationPropertyId: eventProject.id,
      callerItemId: event.id,
      targetItemId: systemProject.id,
    }),
  );

  // A Person whose only Project is the system project, and the links that name the app module's items as sources.
  const holder = await inTenant(() =>
    chokePoint.createItem({ databaseId: world.people.id, properties: { name: `Leak ${key} holder ${suffix}` } }),
  );
  await inTenant(() =>
    chokePoint.createRelation({
      relationPropertyId: peopleProjects.id,
      callerItemId: holder.id,
      targetItemId: systemProject.id,
    }),
  );
  const brokenLink = {
    ruleKey: "test",
    state: "broken",
    brokenBy: "user",
    brokenAt: new Date("2026-01-01T00:00:00Z"),
  } as const;
  await inTenant(() =>
    withTransaction(pool, async (client) => {
      await insertValueLink(client, {
        ...brokenLink,
        itemId: holder.id,
        propertyKey: "name",
        sources: [item, systemProject, filesItem].map((source) => ({
          kind: "item",
          sourceItemId: source.id,
          sourcePropertyKey: "name",
        })),
      });
      // A relink of this one follows the Person's edge into the database, which is a write into it.
      await insertValueLink(client, {
        ...brokenLink,
        itemId: holder.id,
        propertyKey: relationKey,
        sources: [{ kind: "item", sourceItemId: world.person.id, sourcePropertyKey: relationKey }],
      });
      // Links of the app module's own items, whose unlink and relink are writes into the app module.
      await insertValueLink(client, { ...brokenLink, itemId: item.id, propertyKey: "name", sources: [] });
      await insertValueLink(client, { ...brokenLink, itemId: filesItem.id, propertyKey: "name", sources: [] });
      // Active links of the same items, which an unlink would have to end.
      await insertValueLink(client, { ruleKey: "test", itemId: item.id, propertyKey: facetProperty.key, sources: [] });
      await insertValueLink(client, { ruleKey: "test", itemId: filesItem.id, propertyKey: "type", sources: [] });
    }),
  );

  const watchingHeartbeatId = createdHeartbeatId(
    await inTenant(() =>
      createHeartbeatCreateTool(pool)(world.agent.runId, {
        projectItemId: world.agent.projectItemId,
        name: `Watch ${key} ${suffix}`,
        task: "Look at what changed",
        rule: { kind: "onItemEvent", databaseId: database.id, event: "create" },
      }),
    ),
    `heartbeat of ${key}`,
  );
  // A daily heartbeat of the person's own in the system project, which no app module seeds.
  const systemHeartbeatId = (
    await inTenant(() =>
      withTransaction(pool, (client) =>
        createHeartbeat(client, {
          projectItemId: systemProject.id,
          name: `Check ${key} ${suffix}`,
          rule: { kind: "dailyTime", at: "09:00" },
          actionId: "core.agentRun",
          origin: "user",
        }),
      ),
    )
  ).id;
  const guidance = await seedGuidanceWithDriftFinding(world, systemProject.id, `${key} ${suffix}`);
  const heartbeatIds = (
    await world.adminPool.query<{ id: string }>(
      `SELECT id FROM project_heartbeats
        WHERE tenant_id = $1 AND (project_item_id = $2 OR action_config ->> 'databaseId' = $3
              OR lower(rule ->> 'databaseId') = $3)`,
      [tenantId, systemProject.id, database.id],
    )
  ).rows.map((row) => row.id);

  // The sweep selects by `next_fire_at`, and a test cannot wait for the day a heartbeat falls due.
  requireAffectedRows(
    await world.adminPool.query(
      "UPDATE project_heartbeats SET next_fire_at = now() - interval '1 minute' WHERE id = ANY($1::uuid[]) AND next_fire_at IS NOT NULL",
      [heartbeatIds],
    ),
    "the heartbeats made due",
  );

  const card = await createInboxCardThread(pool, tenantId, {
    target: database.id,
    properties: { name: cardTitle },
  });

  const openCard = await createInboxCardThread(pool, tenantId, {
    target: world.people.id,
    properties: { name: `Leak ${key} open card ${suffix}` },
  });

  // The source of a card split in two: a primary card into People and a sibling card into the database.
  const splitSource = await createInboxCardThread(pool, tenantId, {
    target: world.people.id,
    properties: { name: `Leak ${key} split card ${suffix}` },
  });
  const siblingCardId = await inTenant(() =>
    withTransaction(pool, async (client) => {
      const proposals = await getDatabaseByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
      if (!proposals) throw new Error("The proposals database was not seeded");
      const { siblings } = await splitInboxSourceWithClient(
        client,
        { processingProposalsDatabaseId: proposals.id },
        {
          proposalId: splitSource.cardId,
          subjectItemId: splitSource.sourceId,
          threadId: splitSource.threadId,
          messageId: splitSource.messageId,
          cards: [
            { entityKind: "database", target: world.people.id, properties: { name: `Leak ${key} split primary` } },
            { entityKind: "database", target: database.id, properties: { name: `Leak ${key} split sibling` } },
          ],
        },
      );
      const [sibling] = siblings;
      if (!sibling) throw new Error("The split made no sibling card");
      return sibling.id;
    }),
  );

  const pageCard = await createInboxCardThread(pool, tenantId, {
    entityKind: "pageContent",
    target: subpage.id,
    properties: { markdown: `Leak ${key} page card ${suffix}`, placement: "end" },
  });

  const satellitePageCard = await createInboxCardThread(pool, tenantId, {
    entityKind: "pageContent",
    target: satelliteSubpageId,
    properties: { markdown: `Leak ${key} satellite page card ${suffix}`, placement: "end" },
  });

  const inboxTypeId = await inTenant(() =>
    withTransaction(pool, async (client) => {
      const target = INBOX_TYPE_TARGET_DATABASES.find((moduleId) => moduleId === database.ownerModuleId);
      if (target === undefined) return null;
      const types = await getDatabaseByModuleId(client, INBOX_ITEM_TYPES_MODULE_ID);
      if (!types) throw new Error("The Inbox item types database was not seeded");
      const type = await createInboxTypeWithClient(client, {
        inboxItemTypesDatabaseId: types.id,
        name: `Leak ${key} type ${suffix}`,
        emoji: "📌",
        status: "active",
        processingMethod: "database",
        targetDatabase: target,
      });
      return type.id;
    }),
  );

  const notificationIds = await inTenant(() =>
    withTransaction(pool, async (client) => {
      const automationError = await writeNotification(client, {
        userId: world.userId,
        kind: "automation_error",
        linkHref: `?page=library-item&id=${item.id}`,
        sourceTable: "item_automation",
        sourceId: item.id,
        transitionInstance: randomUUID(),
      });
      const problem = {
        userId: world.userId,
        category: "automation",
        kind: "libraryAutomation",
        severity: "warning",
        sourceTable: "item_automation",
        sourceId: item.id,
        dedupeKey: automationProblemKey(database.id),
      } as const;
      // Recovered once and failing again, so the status lists a resolved problem and an active one. The first failure
      // named an item that was purged since, so only the database in the key of the problem closes it; the second names
      // the item.
      await raiseProblem(client, { ...problem, sourceId: randomUUID(), occurrenceKey: randomUUID() });
      await resolveProblem(client, { dedupeKey: problem.dedupeKey, resolutionKind: "recovered" });
      await raiseProblem(client, { ...problem, occurrenceKey: randomUUID() });
      return [automationError];
    }),
  );
  const problemNotifications = await world.adminPool.query<{ id: string }>(
    `SELECT n.id FROM notifications n JOIN semp_problems p ON n.kind = 'semp_problem' AND p.id::text = n.source_id
      WHERE n.tenant_id = $1 AND p.dedupe_key = $2`,
    [tenantId, automationProblemKey(database.id)],
  );
  notificationIds.push(...problemNotifications.rows.map((row) => row.id));

  const refs: SempMessageRef[] = [
    { kind: "item", itemId: item.id, databaseId: database.id },
    { kind: "block", itemId: item.id, blockId: pageBlockId },
    { kind: "item", itemId: subpage.id, databaseId: subpage.databaseId },
    { kind: "item", itemId: systemProject.id, databaseId: world.projects.id },
    { kind: "item", itemId: filesItem.id, databaseId: world.files.id },
  ];
  const sent = await inTenant(() =>
    withTransaction(pool, async (client) =>
      sendSempMessage(client, {
        text: `Look at ${key}`,
        context: await validateSempMessageRefs(client, refs),
        hasContext: true,
      }),
    ),
  );

  const replyRun = await inTenant(() =>
    createAgentRun(pool, { triggeredBy: "user", task: "answer", threadId: sent.threadId }),
  );
  const replyEvent = await inTenant(() => insertAgentRunEvent(pool, replyRun.id, "message", { text: "done" }));
  const changedItemIds = [item.id, filesItem.id, trashedItem.id, world.person.id];
  const changes: SempReplyChange[] = [
    { itemId: item.id, databaseId: database.id, change: "updated", changedKeys: ["name"] },
    { itemId: filesItem.id, databaseId: world.files.id, change: "created", changedKeys: ["name"] },
    { itemId: trashedItem.id, databaseId: database.id, change: "deleted", changedKeys: [] },
    { itemId: world.person.id, databaseId: world.people.id, change: "updated", changedKeys: ["name"] },
  ];
  const summary: SempReplySummary = { steps: [], durationMs: null, tokens: { input: 0, output: 0 }, changes };
  await inTenant(() =>
    withTransaction(pool, async (client) => {
      if (!(await claimSempMessage(client, sent.threadId, sent.assistantMessageId))) {
        throw new Error(`The reply of the ${key} message could not be claimed`);
      }
      await startSempMessageTurn(client, sent.assistantMessageId, replyRun.id, replyEvent.id);
      const finished = await finishSempMessageTurn(client, sent.assistantMessageId, {
        status: "done",
        text: `Changed ${key}`,
        lastEventId: replyEvent.id,
        summary,
      });
      if (!finished) throw new Error(`The reply of the ${key} message was not stored`);
    }),
  );

  const secrets = [
    ...databases.map((owned) => owned.id),
    archivedInlineDatabase.id,
    archivedInlineName,
    archivedInlineWithItem.database.id,
    archivedInlineWithItem.name,
    ...blobInlineDatabases.flatMap((blobInline) => [
      blobInline.blobId,
      blobInline.item.id,
      blobInline.itemTitle,
      blobInline.pageId,
      blobInline.database.id,
      blobInline.name,
    ]),
    ...hostedInlineDatabases.flatMap(({ database: hosted, name }) => [hosted.id, name]),
    systemProject.id,
    item.id,
    title,
    trashedItem.id,
    trashedTitle,
    pageText,
    subpageText,
    trashedSubpage.id,
    trashedSubpageTitle,
    view.id,
    viewName,
    relationProperty.id,
    backProperty.id,
    filesItem.id,
    filesTitle,
    trashedFilesItem.id,
    trashedFilesTitle,
    trashedSatelliteSubpage.id,
    trashedSatelliteSubpageTitle,
    filesBlobId,
    watchingHeartbeatId,
    ...heartbeatIds,
    ...Object.values(guidance),
    card.cardId,
    pageCard.cardId,
    satellitePageCard.cardId,
    siblingCardId,
    cardTitle,
    ...notificationIds,
    ...(text === null ? [] : [text]),
    ...(blobId === null ? [] : [blobId]),
    ...(inboxTypeId === null ? [] : [inboxTypeId]),
  ];
  return {
    appModule: key,
    database,
    databases,
    systemProject,
    item,
    title,
    facetKey: facetProperty.key,
    text,
    blobId,
    trashedItem,
    pageText,
    subpage,
    subpageTitle,
    subpageText,
    trashedSubpage,
    view,
    systemProjectRunId: systemProjectRun.id,
    curatedView,
    archivedInlineDatabase,
    archivedInlineName,
    blobInlineDatabases,
    archivedInlineWithItem,
    hostedInlineDatabases,
    liveInlineDatabases,
    relationProperty,
    backProperty,
    rollupProperty,
    filesItem,
    filesTitle,
    filesBlobId,
    filesIdempotencyKey,
    satelliteSubpageId,
    trashedFilesItem,
    trashedSatelliteSubpage,
    holder,
    event,
    watchingHeartbeatId,
    systemHeartbeatId,
    heartbeatIds,
    guidance,
    card,
    openCard,
    pageCard,
    satellitePageCard,
    siblingCardId,
    splitSource,
    inboxTypeId,
    notificationIds,
    semp: { threadId: sent.threadId, refs, replyMessageId: sent.assistantMessageId, changedItemIds },
    secrets: [...new Set(secrets)],
  };
}
