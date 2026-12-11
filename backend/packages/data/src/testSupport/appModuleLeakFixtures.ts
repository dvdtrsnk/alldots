import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { runInTenant, type SempMessageRef } from "@alldots/shared";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import { APP_MODULES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createUser } from "../auth/usersStore.js";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { requireAffectedRows, withTransaction } from "../db/pool.js";
import { createDocStore } from "../docs/docStore.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { COVER_OVERRIDE_KEY, COVER_SOURCE_KEY } from "../library/libraryModuleContract.js";
import { recomputeRollupCell } from "../rollup/recompute.js";
import { createInboxTypeWithClient } from "../inbox/inboxTypesStore.js";
import { INBOX_TYPE_TARGET_DATABASES } from "../inbox/inboxTypeTargets.js";
import { writeNotification } from "../notifications/notify.js";
import { createHeartbeatCreateTool } from "../scheduler/heartbeatWriteAgentTools.js";
import { createHeartbeat } from "../scheduler/schedulerStore.js";
import { FILES_MODULE_ID, PEOPLE_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { INBOX_ITEM_TYPES_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { validateSempMessageRefs } from "../semp/sempMessageRefs.js";
import { raiseProblem, resolveProblem } from "../semp/sempProblemsStore.js";
import { createSempChatThread, sendSempMessage } from "../sempThreads/sempThreadsStore.js";
import { automationProblemKey } from "../semp/sourceProblemKeys.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import type { DatabaseRow, ItemRow, PropertyRow, ViewRow } from "../types.js";
import { setAppModulesForTest } from "./appModuleFixtures.js";
import { createInboxCardThread, type InboxCardThread } from "./inboxCardThreadFixtures.js";
import { createTestProjectItem } from "./projectFixtures.js";
import { createTestTenant } from "./tenantFixtures.js";

const IMAGE_BYTES = 5;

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
  /** A Person that every app module's item and system project is related to, and so is the agent's project. */
  person: ItemRow;
  /** A Project that owns no database, with the run of an agent that works in it and a chat run that works in none. */
  agent: { projectItemId: string; runId: string; chatRunId: string };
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
  /** A Pages item below the item, and the text of a block of its page. */
  subpage: ItemRow;
  subpageText: string;
  /** A subpage of the item that was trashed on its own. */
  trashedSubpage: ItemRow;
  /** A table view of the database, and a run of an agent that works in its system project. */
  view: ViewRow;
  systemProjectRunId: string;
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
  /** A Pages item below the Files item. It is no secret: like the item's subpage, it answers a point read as before. */
  satelliteSubpageId: string;
  /** A Files item linked to the item only that was trashed. */
  trashedFilesItem: ItemRow;
  /** A page below the Files item that was trashed on its own. */
  trashedSatelliteSubpage: ItemRow;
  /** An `onItemEvent` heartbeat that watches the database, and every heartbeat that belongs to the app module. */
  watchingHeartbeatId: string;
  heartbeatIds: string[];
  /** A pending proposal card that writes into the database. */
  card: InboxCardThread;
  /** An Inbox type that targets the database; `null` when no Inbox type may. */
  inboxTypeId: string | null;
  /** The notifications of the automation problem of the item, which was resolved once and raised again. */
  notificationIds: string[];
  /** A chat thread whose only message carries these references to the app module's items. */
  semp: { threadId: string; refs: SempMessageRef[] };
  /**
   * Ids, titles and texts that no surface may reveal while the app module is off. The live subpage's id and title are
   * not among them: an item of the Pages database answers a point read as it did before, only its page is closed.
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
  const appModuleDatabases = new Map<AppModuleKey, DatabaseRow>();
  for (const { key } of APP_MODULES) appModuleDatabases.set(key, await database(key));
  requireAffectedRows(
    await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = ANY($1::uuid[])", [
      [people.id, files.id, ...[...appModuleDatabases.values()].map((owned) => owned.id)],
    ]),
    "the unlock of the databases that get relation properties",
  );
  for (const { key } of APP_MODULES) {
    const target = appModuleDatabases.get(key)!;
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
  return {
    tenantId,
    userId,
    adminPool,
    pool,
    chokePoint,
    people,
    files,
    projects,
    person,
    agent: { projectItemId, runId: projectRun.id, chatRunId: chatRun.id },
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
  const database = databases[0];
  if (!database?.ownerProjectItemId) throw new Error(`${key} owns no database with a system project`);
  const systemProject = await inTenant(() => chokePoint.findItem(database.ownerProjectItemId!));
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
  const textProperty = await userProperty(world, database.id, ["text", "longText", "url"]);
  const imageProperty = await userProperty(world, database.id, ["image"]);
  const facetProperty = await userProperty(world, database.id, ["select"]);
  const options = facetProperty?.config.options;
  const facetChoice = Array.isArray(options) ? (options[0] as { key?: unknown } | undefined)?.key : undefined;
  if (!facetProperty || typeof facetChoice !== "string") throw new Error(`The ${key} database has no select choice`);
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
  const trashedItem = await inTenant(() =>
    chokePoint.createItem({ databaseId: database.id, properties: { name: trashedTitle } }),
  );
  await inTenant(() => chokePoint.softDeleteItem(database.id, trashedItem.id));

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

  const created_ = await inTenant(() =>
    createHeartbeatCreateTool(pool)(world.agent.runId, {
      projectItemId: world.agent.projectItemId,
      name: `Watch ${key} ${suffix}`,
      task: "Look at what changed",
      rule: { kind: "onItemEvent", databaseId: database.id, event: "create" },
    }),
  );
  const watchingHeartbeatId = (JSON.parse(created_.result) as { heartbeatId?: string }).heartbeatId;
  if (created_.error || !watchingHeartbeatId) throw new Error(`The heartbeat of ${key} was not created`);
  // A daily heartbeat of the person's own in the system project, which no app module seeds.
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
  );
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
      // Recovered once and failing again, so the status lists a resolved problem and an active one.
      await raiseProblem(client, { ...problem, occurrenceKey: randomUUID() });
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

  const secrets = [
    ...databases.map((owned) => owned.id),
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
    card.cardId,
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
    subpageText,
    trashedSubpage,
    view,
    systemProjectRunId: systemProjectRun.id,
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
    watchingHeartbeatId,
    heartbeatIds,
    card,
    inboxTypeId,
    notificationIds,
    semp: { threadId: sent.threadId, refs },
    secrets: [...new Set(secrets)],
  };
}
