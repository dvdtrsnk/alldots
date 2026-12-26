import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { setAgentDatabaseGrant } from "../agentGrants/agentDatabaseGrantsAdminStore.js";
import { softDeleteItem } from "../chokePoint/itemsStore.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { getRelationDefinitionByPropertyId, listRelationsForItem, otherSide } from "../chokePoint/relationsStore.js";
import { insertValueLink } from "../chokePoint/valueLinksStore.js";
import { createView } from "../chokePoint/viewsStore.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { requireAffectedRows, withTransaction } from "../db/pool.js";
import { insertItemOrigins } from "../inbox/itemOriginsStore.js";
import { createAlldotsTickAction } from "../inbox/inboxTickAction.js";
import { createInboxItemWithClient } from "../inbox/inboxStore.js";
import { createInboxTypeWithClient } from "../inbox/inboxTypesStore.js";
import { getOrCreateJournalItem } from "../journal/journalStore.js";
import { replaceProjectMailSignals } from "../mail/projectMailSignalsStore.js";
import { upsertKeptDate } from "../projects/projectKeptDateStore.js";
import { recomputeRollupCell } from "../rollup/recompute.js";
import { setSelfPersonId } from "../selfPerson.js";
import { addTaskRecurrenceSkippedDates } from "../tasks/taskRecurrenceStore.js";
import { createTaskHostEventPutRouteHandler } from "../tasks/taskHostEventRouteHandlers.js";
import type { ProjectTreeWorld } from "./projectTreeFixtures.js";
import { writePageTextBlocks } from "./pageFixtures.js";
import { createSeriesOccurrence, startTaskSeries } from "./taskSeriesFixtures.js";

/** Planted where a move must not reach: found nowhere in the space afterwards. */
export const PRIVATE_TEXTS = {
  trashedTask: "PRIVATE trashed task",
  trashedRow: "PRIVATE trashed row",
  area: "PRIVATE area",
  phonesOfOwner: "PRIVATE own phone",
  contactOfOwner: "PRIVATE own contact",
  companyOfOwner: "PRIVATE own company",
  colleague: "PRIVATE colleague of a person",
  mail: "PRIVATE mail of a person",
  diary: "PRIVATE diary",
  foreignProject: "PRIVATE foreign project",
  foreignSubtask: "PRIVATE subtask of a foreign project",
  healthRecord: "PRIVATE health record",
  mailThread: "PRIVATE mail thread",
  stayingDatabase: "PRIVATE staying database",
  stayingColumn: "PRIVATE staying column",
  mailKeyword: "PRIVATE mail keyword",
  event: "PRIVATE event",
  eventDay: "2019-04-05",
} as const;

export type FullProject = Awaited<ReturnType<typeof createFullProject>>;

/**
 * A project with everything a move without files, pages, events, recordings and an agent carries, and around it what has
 * to stay, all of it through production writes: two worlds filled by it hold twins of the same keys and names.
 */
export async function createFullProject(pool: Pool, world: ProjectTreeWorld) {
  const { cp } = world;
  const run = <T>(fn: () => Promise<T>): Promise<T> => world.run(fn);
  const inTransaction = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> => run(() => withTransaction(pool, fn));
  const item = async (databaseId: string, properties: Record<string, unknown>, options?: { idempotencyKey?: string }) =>
    (await run(() => cp.createItem({ databaseId, properties, ...options }))).id;
  const projects = world.projectsDatabaseId;
  const tasks = world.databaseId("tasks");
  const people = world.databaseId("people");

  // The projects: root > sub > deep, and one in the trash with a task only it leads to.
  const areaProperty = await run(() => cp.getPropertyByKey(projects, "tags"));
  if (!areaProperty) throw new Error("Projects has no areas");
  const area = await run(() => cp.addPropertyOption(areaProperty.id, { label: PRIVATE_TEXTS.area }));
  const root = await item(projects, {
    name: "Garden",
    tags: [area.key],
    pinned: true,
    pinnedOrder: 2.5,
    date: "2027-03-01",
  });
  const sub = await item(projects, { name: "Beds" });
  await world.setParent(sub, root);
  const foreignProject = await item(projects, { name: PRIVATE_TEXTS.foreignProject });
  const parentProject = await item(projects, { name: PRIVATE_TEXTS.foreignProject });
  await world.setParent(root, parentProject);
  const deep = await item(projects, { name: "Herbs", status: "longTerm" });
  await world.setParent(deep, sub);
  const trashedSub = await item(projects, { name: PRIVATE_TEXTS.trashedTask });
  await world.setParent(trashedSub, root);
  const taskOfTrashedSub = await world.newLinkedItem("tasks", "project", trashedSub, {
    name: PRIVATE_TEXTS.trashedTask,
  });
  await world.trash(trashedSub);
  await inTransaction((client) => upsertKeptDate(client, deep, "2027-05-05"));

  // The tasks: with a subtask, a subtask of its own project, and one in the trash.
  const task = await item(
    tasks,
    { name: "Dig", date: "2027-01-10", timeFrom: "09:00", notifications: true, manualOrder: 3, flagged: true },
    { idempotencyKey: `dig-${world.tenantId}` },
  );
  await world.link("tasks", "project", task, sub);
  const subtask = await world.newLinkedItem("tasks", "parent", task, { name: "Sharpen the spade" });
  const foreignTask = await world.newLinkedItem("tasks", "project", foreignProject, {
    name: PRIVATE_TEXTS.foreignProject,
  });
  const foreignSubtask = await world.newLinkedItem("tasks", "parent", task, { name: PRIVATE_TEXTS.foreignSubtask });
  await world.link("tasks", "project", foreignSubtask, foreignProject);
  const trashedTask = await world.newLinkedItem("tasks", "project", root, { name: PRIVATE_TEXTS.trashedTask });
  await run(() => cp.softDeleteItem(tasks, trashedTask));

  // A series: its current task, a stored later day, one that was cancelled and one that is of another project.
  const seriesTask = await world.newLinkedItem("tasks", "project", root, {
    name: "Water",
    date: "2027-01-04",
    notifications: true,
  });
  const seriesId = await run(() =>
    startTaskSeries(pool, {
      databaseId: tasks,
      itemId: seriesTask,
      mode: "fixed",
      rule: { kind: "days", interval: 1 },
    }),
  );
  const occurrence = (occurrenceDate: string) =>
    run(() => createSeriesOccurrence(pool, { databaseId: tasks, seriesId, occurrenceDate, status: "notDone" }));
  const storedDay = await occurrence("2027-01-06");
  const cancelledDay = await occurrence("2027-01-07");
  // The trash of one day alone: a delete through the choke point takes the whole series.
  await inTransaction(async (client) => {
    await softDeleteItem(client, tasks, cancelledDay);
    await addTaskRecurrenceSkippedDates(client, seriesId, ["2027-01-05"]);
  });
  const foreignDay = await occurrence("2027-01-08");
  await world.link("tasks", "project", foreignDay, foreignProject);

  // A series of another project with one stored day in this one.
  const foreignSeriesTask = await world.newLinkedItem("tasks", "project", foreignProject, {
    name: "Feed the birds",
    date: "2027-01-04",
  });
  const foreignSeriesId = await run(() =>
    startTaskSeries(pool, {
      databaseId: tasks,
      itemId: foreignSeriesTask,
      mode: "fixed",
      rule: { kind: "days", interval: 1 },
    }),
  );
  const dayOfForeignSeries = await run(() =>
    createSeriesOccurrence(pool, {
      databaseId: tasks,
      seriesId: foreignSeriesId,
      occurrenceDate: "2027-01-05",
      status: "notDone",
    }),
  );
  await world.link("tasks", "project", dayOfForeignSeries, sub);

  // A past event of the owner that a task of the project was put into.
  const event = await item(world.databaseId("events"), {
    name: PRIVATE_TEXTS.event,
    date: PRIVATE_TEXTS.eventDay,
    timeFrom: "10:00",
    timeTo: "11:00",
  });
  const identity = { user: { id: randomUUID() } };
  const putIntoEvent = createTaskHostEventPutRouteHandler(pool);
  await run(() => putIntoEvent({ params: { id: subtask, eventId: event }, body: {}, identity }));

  // The contacts.
  const contactProperty = await run(() => cp.getPropertyByKey(people, "contact"));
  if (!contactProperty) throw new Error("People has no contact");
  const signal = await run(() => cp.addPropertyOption(contactProperty.id, { label: "Signal" }));
  const ownContact = await run(() => cp.addPropertyOption(contactProperty.id, { label: PRIVATE_TEXTS.contactOfOwner }));
  const person = await item(people, {
    name: "Petra Green",
    phones: "+420 111 222 333",
    contact: signal.key,
    emails: "petra@green.example",
    relationship: "therapist",
    birthday: "1951-02-03",
    birthdayYearKnown: true,
  });
  await run(() => writePageTextBlocks(pool, person, ["Notes on Petra"]));
  await world.link("projects", "people", root, person);
  await world.link("tasks", "people", task, person);
  const self = await item(people, {
    name: "Me",
    phones: PRIVATE_TEXTS.phonesOfOwner,
    contact: ownContact.key,
  });
  await inTransaction((client) => setSelfPersonId(client, self));
  await world.link("tasks", "people", subtask, self);
  const company = await item(world.databaseId("companies"), {
    name: "Seeds Ltd",
    ico: "12345678",
    web: "https://seeds.example",
  });
  await world.link("projects", "company", root, company);
  // The person's company goes along, and nobody else of it; a project and a mail of the person stay.
  const employer = await item(world.databaseId("companies"), { name: "Green Therapy", web: "https://green.example" });
  const colleague = await item(people, { name: PRIVATE_TEXTS.colleague });
  const ownCompany = await item(world.databaseId("companies"), { name: PRIVATE_TEXTS.companyOfOwner });
  await world.link("people", "companies", person, employer);
  await world.link("people", "companies", colleague, employer);
  await world.link("people", "companies", self, ownCompany);
  await world.link("projects", "people", foreignProject, person);
  await inTransaction(async (client) => {
    const contacted = await client.query(
      `UPDATE items SET properties = properties || '{"lastContact":"2026-12-01"}' WHERE id = $1`,
      [person],
    );
    requireAffectedRows(contacted, "the last contact of the person");
    const sent = await client.query(
      `WITH mail AS (
         INSERT INTO items (database_id, properties)
         SELECT id, jsonb_build_object('subject', $1::text) FROM databases WHERE owner_module_id = 'emails' RETURNING id
       )
       INSERT INTO item_relations (relation_definition_id, item_a, item_b)
       SELECT rd.id, mail.id, $2 FROM mail
         JOIN databases d ON d.owner_module_id = 'emails'
         JOIN properties p ON p.database_id = d.id AND p.key = 'senderPeople'
         JOIN relation_definitions rd ON rd.property_id_a = p.id`,
      [PRIVATE_TEXTS.mail, person],
    );
    requireAffectedRows(sent, "the mail of the person");
  });

  // What stays at the other end of an edge.
  const healthRecord = await item(world.databaseId("healthRecords"), { name: PRIVATE_TEXTS.healthRecord });
  // Linked to a task alone: a record linked to the project itself is shown to the space.
  await world.link("tasks", "healthRecords", task, healthRecord);
  const mailThread = await inTransaction(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO items (database_id, properties)
       SELECT id, jsonb_build_object('name', $1::text) FROM databases WHERE owner_module_id = 'threads' RETURNING id`,
      [PRIVATE_TEXTS.mailThread],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error("The thread was not stored");
    return id;
  });
  const threads = await run(async () =>
    (await cp.listDatabases()).find((database) => database.ownerModuleId === "threads"),
  );
  const threadProjects = threads && (await run(() => cp.getPropertyByKey(threads.id, "project")));
  if (!threadProjects) throw new Error("Threads has no projects");
  const linkThread = { relationPropertyId: threadProjects.id, callerItemId: mailThread, targetItemId: root };
  await run(() => cp.createRelation(linkThread));
  const diary = await inTransaction(async (client) => {
    const day = await getOrCreateJournalItem(
      client,
      world.databaseId("journal"),
      "day",
      new Date("2027-01-10T12:00:00Z"),
      "Europe/Prague",
    );
    const named = await client.query(
      "UPDATE items SET properties = properties || jsonb_build_object('name', $2::text) WHERE id = $1",
      [day.id, PRIVATE_TEXTS.diary],
    );
    requireAffectedRows(named, "the title of the diary entry");
    return day.id;
  });
  await world.link("journal", "project", diary, root);

  // A database that stays and one in the project, with a column to each other and one to a system database.
  const staying = await run(() => cp.createDatabase({ name: PRIVATE_TEXTS.stayingDatabase }));
  await run(() => cp.createProperty({ databaseId: staying.id, key: "name", name: "Name", type: "title" }));
  const stayingRow = await item(staying.id, { name: PRIVATE_TEXTS.stayingDatabase });
  const plants = await run(() => cp.createDatabase({ name: "Plants", parentItemId: sub }));
  await run(() => cp.createProperty({ databaseId: plants.id, key: "name", name: "Name", type: "title" }));
  await run(() => cp.createProperty({ databaseId: plants.id, key: "height", name: "Height", type: "number" }));
  const kind = await run(() => cp.createProperty({ databaseId: plants.id, key: "kind", name: "Kind", type: "select" }));
  const herb = await run(() => cp.addPropertyOption(kind.id, { label: "Herb" }));
  const relation = async (
    key: string,
    targetDatabaseId: string,
    name: string,
    inverse?: { key: string; name: string },
  ) =>
    (await run(() => cp.createRelationProperty({ sourceDatabaseId: plants.id, key, name, targetDatabaseId, inverse })))
      .property;
  const plantTasks = await relation("care", tasks, "Care");
  const neighbors = await relation("neighbors", plants.id, "Neighbors", { key: "neighborOf", name: "Neighbor of" });
  const plantStaying = await relation("stock", staying.id, PRIVATE_TEXTS.stayingColumn, {
    key: "plants",
    name: "Plants",
  });
  const tallest = await run(() =>
    cp.createProperty({
      databaseId: plants.id,
      key: "neighborHeight",
      name: "Neighbor height",
      type: "rollup",
      config: { relationPropertyKey: "neighbors", aggregation: "count" },
    }),
  );
  // What the database that stays counts over its columns to the project: the paired one, which leaves, and its own.
  const stayingTasks = (
    await run(() =>
      cp.createRelationProperty({ sourceDatabaseId: staying.id, key: "work", name: "Work", targetDatabaseId: tasks }),
    )
  ).property;
  const countOf = (relationPropertyKey: string, key = `${relationPropertyKey}Count`) =>
    run(() =>
      cp.createProperty({
        databaseId: staying.id,
        key,
        name: "Count",
        type: "rollup",
        config: { relationPropertyKey, aggregation: "count" },
      }),
    );
  const plantsCount = await countOf("plants");
  const plantsTotal = await countOf("plants", "plantsTotal");
  const workCount = await countOf("work");
  const basil = await item(plants.id, { name: "Basil", height: 30, kind: herb.key });
  const mint = await item(plants.id, { name: "Mint", height: 50 });
  const trashedRow = await item(plants.id, { name: PRIVATE_TEXTS.trashedRow });
  await run(() => cp.softDeleteItem(plants.id, trashedRow));
  const relate = (relationPropertyId: string, callerItemId: string, targetItemId: string) =>
    run(() => cp.createRelation({ relationPropertyId, callerItemId, targetItemId }));
  await relate(plantTasks.id, basil, task);
  await relate(neighbors.id, basil, mint);
  await relate(plantStaying.id, basil, stayingRow);
  await relate(stayingTasks.id, stayingRow, task);
  await relate(stayingTasks.id, stayingRow, foreignTask);
  for (const { id } of [plantsCount, plantsTotal, workCount])
    await run(() => recomputeRollupCell(pool, id, stayingRow));
  const view = await run(() =>
    cp.createView({ databaseId: plants.id, type: "table", name: "All plants", config: { sort: [], filters: null } }),
  );
  const named = (id: string) => ({ type: "relation_contains", property: "care", value: id });
  const filteredView = await inTransaction((client) =>
    createView(
      client,
      {
        databaseId: plants.id,
        type: "table",
        name: "Plants in care",
        createdBy: "ai_agent",
        creatorProjectItemId: foreignProject,
        config: {
          sort: [{ property: "stock", direction: "asc" }],
          filter: {
            type: "and",
            nodes: [
              named(task),
              named(foreignTask),
              { type: "or", nodes: [{ type: "relation_is_not_empty", property: "stock" }] },
            ],
          },
        },
      },
      createViewTypeRegistry(),
    ),
  );

  // Side rows.
  await inTransaction(async (client) => {
    await insertItemOrigins(client, [task], {
      proposalId: randomUUID(),
      inboxItemId: null,
      sourceTranscriptId: null,
      capturedAt: null,
      captureChannel: "inbox",
      captureTimeBasis: "unknown",
    });
    await replaceProjectMailSignals(client, root, {
      domains: [],
      addresses: [],
      keywords: [PRIVATE_TEXTS.mailKeyword],
    });
    await setAgentDatabaseGrant(client, { projectItemId: root, databaseId: plants.id, access: "write" });
    await setAgentDatabaseGrant(client, { projectItemId: root, databaseId: staying.id, access: "read" });
    // A moved task that got its company from the project, and a foreign one that got its from the moved project.
    await insertValueLink(client, {
      itemId: task,
      propertyKey: "people",
      ruleKey: "test.inside",
      sources: [
        { kind: "item", sourceItemId: sub, sourcePropertyKey: "people" },
        { kind: "item", sourceItemId: foreignProject, sourcePropertyKey: "people" },
      ],
    });
    await insertValueLink(client, {
      itemId: foreignTask,
      propertyKey: "people",
      ruleKey: "test.outside",
      sources: [{ kind: "item", sourceItemId: root, sourcePropertyKey: "people" }],
    });
  });

  return {
    projects: { root, sub, deep, trashedSub, parent: parentProject, foreign: foreignProject },
    tasks: {
      task,
      subtask,
      seriesTask,
      storedDay,
      cancelledDay,
      foreignDay,
      foreignSeriesTask,
      dayOfForeignSeries,
      foreignSubtask,
      foreignTask,
      trashedTask,
      taskOfTrashedSub,
    },
    seriesId,
    contacts: { person, self, company, employer },
    signalKey: signal.key,
    staying: { healthRecord, mailThread, diary, event, colleague, ownCompany, row: stayingRow, databaseId: staying.id },
    stayingRollups: { plants: [plantsCount.id, plantsTotal.id], work: workCount.id },
    plants: {
      databaseId: plants.id,
      rows: { basil, mint, trashed: trashedRow },
      viewId: view.id,
      filteredViewId: filteredView.id,
      propertyIds: {
        kind: kind.id,
        care: plantTasks.id,
        neighbors: neighbors.id,
        stock: plantStaying.id,
        rollup: tallest.id,
      },
    },
    /** Every item that moves, sorted. */
    moved: [root, sub, deep, task, subtask, seriesTask, storedDay, dayOfForeignSeries, basil, mint].sort(),
  };
}

/** An open Inbox card that proposes a task for `projectId`. */
export async function createTaskCard(pool: Pool, world: ProjectTreeWorld, projectId: string): Promise<string> {
  const databaseIds = await world.run(async () => {
    const databases = await world.cp.listDatabases();
    return (moduleId: string): string => {
      const found = databases.find((database) => database.ownerModuleId === moduleId);
      if (!found) throw new Error(`Missing database of ${moduleId}`);
      return found.id;
    };
  });
  const inboxItemTypesDatabaseId = databaseIds("inboxItemTypes");
  const processingProposalsDatabaseId = databaseIds("processingProposals");
  const inboxDatabaseId = databaseIds("inbox");
  return world.run(async () => {
    const itemId = await withTransaction(pool, async (client) => {
      const type = await createInboxTypeWithClient(client, {
        inboxItemTypesDatabaseId,
        name: "Task",
        emoji: "☑️",
        processingMethod: "database",
        targetDatabase: "tasks",
      });
      const text = { date: "2026-08-28", time: "09:00", text: "Buy soil", type: type.id };
      return (await createInboxItemWithClient(client, { inboxDatabaseId, ...text })).id;
    });
    const tick = createAlldotsTickAction(pool, async () => ({
      properties: { name: "Buy soil" },
      relations: { project: [projectId] },
    }));
    await tick(
      { inboxDatabaseId, inboxItemTypesDatabaseId, processingProposalsDatabaseId },
      { heartbeatId: "heartbeat", projectItemId: "project", itemId },
    );
    return withTransaction(pool, async (client) => {
      const property = await getPropertyByKey(client, processingProposalsDatabaseId, "sourceInbox");
      const definition = property && (await getRelationDefinitionByPropertyId(client, property.id));
      const [edge] = definition ? await listRelationsForItem(client, definition.id, itemId) : [];
      if (!edge) throw new Error("The tick created no card");
      return otherSide(edge, itemId);
    });
  });
}
