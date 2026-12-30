import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { createAgentRun, listProjectAgentRuns } from "../agentRuns/agentRunsStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { createRelationWithClient } from "../chokePoint/relationOps.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { withTransaction } from "../db/pool.js";
import { getOrCreateJournalItem } from "../journal/journalStore.js";
import { createCollectionMetadataResolver } from "../manifest/collectionMetadata.js";
import { loadFullModuleRegistry } from "../manifest/fullModuleRegistry.js";
import { listMcpToolGrantsForProject, setProjectMcpGrantForAgentPage } from "../mcp/mcpAgentPageGrants.js";
import { setProjectMcpGrant } from "../mcp/mcpGrantsAdminStore.js";
import { upsertMcpToolRegistration } from "../mcp/mcpToolRegistrationsStore.js";
import { saveGuidanceSections } from "../projectAgentGuidance/projectAgentGuidanceSections.js";
import { moveItemToProject } from "../projectTransfer/moveItemToProject.js";
import { readSharingPreview, UNTOLD_DATABASE_KEYS, type SharingPreview } from "../projectTransfer/preview.js";
import { createHeartbeat, listHeartbeatsByProject } from "../scheduler/schedulerStore.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import { asOwner, sections } from "../testSupport/projectMoveAgentFixtures.js";
import { shareWithEditor } from "../testSupport/projectReturnFixtures.js";
import { newShareOwner, type ShareOwner } from "../testSupport/projectTransferFixtures.js";
import { changeSeriesDay, openSeriesDay } from "../testSupport/seriesDayFixture.js";
import {
  addChatWithTwoAnswers,
  addRetriedRun,
  addRunWithSupervisor,
  moduleDatabaseId,
  newMcpServer,
  proposeGuidance,
} from "../testSupport/sharingPreviewFixtures.js";
import { createSeriesOccurrence, startTaskSeries } from "../testSupport/taskSeriesFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

let adminPool: Pool;
let pool: Pool;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

interface Project {
  owner: ShareOwner;
  root: string;
  sub: string;
}

async function newProject(): Promise<Project> {
  const owner = await newShareOwner(adminPool, pool);
  await setAppModulesForTest(pool, owner.tenantId, { transcripts: true });
  const root = await owner.world.newProject({ name: "Garden" });
  const sub = await owner.world.newProject({ name: "Beds" });
  await owner.world.setParent(sub, root);
  return { owner, root, sub };
}

const preview = async ({ owner, root }: Project) => {
  const answer: SharingPreview = await runAsSystem("test", () => readSharingPreview(pool, owner.userId, root));
  if (!answer.contents) throw new Error(`The project cannot be shared: ${answer.blocked}`);
  return answer.contents;
};

const trash = ({ owner }: Project, databaseKey: string, itemId: string) =>
  owner.world.run(() => createChokePoint(pool).softDeleteItem(owner.world.databaseId(databaseKey), itemId));

/** Sum over the two projects of what `read` lists of each. */
async function listed({ owner, root, sub }: Project, read: (projectId: string) => Promise<unknown[]>) {
  let total = 0;
  for (const projectId of [root, sub]) total += (await owner.world.run(() => read(projectId))).length;
  return total;
}

const userDatabase = async (project: Project, name: string, parentItemId?: string) => {
  const { world } = project.owner;
  const { cp } = world;
  const database = await world.run(() => cp.createDatabase({ name, ...(parentItemId ? { parentItemId } : {}) }));
  await world.run(() => cp.createProperty({ databaseId: database.id, key: "name", name: "Name", type: "title" }));
  const row = (rowName: string) =>
    world.run(async () => (await cp.createItem({ databaseId: database.id, properties: { name: rowName } })).id);
  return { id: database.id, row };
};

const newPage = ({ owner }: Project, parentItemId: string, title: string) =>
  owner.world.run(async () => {
    const { pages } = await withTransaction(pool, (client) =>
      createSubpageWithClient(client, { parent: { itemId: parentItemId }, title }, "user"),
    );
    return pages[0]!.pageItemId;
  });

/** Relates a row of a user's database to an item of another through a column made for it. */
async function relateRow(project: Project, sourceDatabaseId: string, databaseId: string, key: string) {
  const { world } = project.owner;
  const { property } = await world.run(() =>
    world.cp.createRelationProperty({ sourceDatabaseId, key, name: key, targetDatabaseId: databaseId }),
  );
  return (rowId: string, targetItemId: string) =>
    world.run(() => world.cp.createRelation({ relationPropertyId: property.id, callerItemId: rowId, targetItemId }));
}

describe("a number of the preview of a share", () => {
  const listedNumbers: {
    name: string;
    make: (project: Project) => Promise<void>;
    read: (contents: Awaited<ReturnType<typeof preview>>) => unknown;
    expected: unknown;
    screen?: (project: Project) => Promise<number>;
  }[] = [
    {
      name: "heartbeats: the automations of a person, not the rows of the system",
      async make({ owner, root, sub }) {
        await asOwner(pool, owner, async (client) => {
          await createHeartbeat(client, {
            projectItemId: root,
            name: "Daily",
            rule: { kind: "dailyTime", at: "07:00" },
            actionId: "core.agentRun",
            actionConfig: { task: "report" },
            origin: "user",
          });
          await saveGuidanceSections(client, {
            actorUserId: owner.userId,
            projectItemId: sub,
            sections: sections("Water."),
            expectedUpdatedAt: null,
          });
        });
      },
      read: (contents) => contents.shared.heartbeats,
      expected: 1,
      screen: (project) =>
        listed(project, (projectId) =>
          withTransaction(pool, (client) => listHeartbeatsByProject(client, projectId, new Map(), "user")),
        ),
    },
    {
      name: "mcpTools: the tools the page shows switched on",
      async make({ owner, root, sub }) {
        const active = await newMcpServer(owner, "Weather");
        const trashed = await newMcpServer(owner, "Gone");
        const inactive = await newMcpServer(owner, "Asleep");
        const grant = (serverId: string, toolName: string, projectItemId: string) =>
          asOwner(pool, owner, async (client) => {
            const tool = await upsertMcpToolRegistration(client, {
              mcpServerItemId: serverId,
              toolName,
              toolSchema: { type: "object" },
            });
            await setProjectMcpGrant(client, { projectItemId, mcpToolRegistrationId: tool.id, granted: true });
            return tool.id;
          });
        await grant(active.id, "on", root);
        const off = await grant(active.id, "off", root);
        await asOwner(pool, owner, (client) =>
          setProjectMcpGrantForAgentPage(client, {
            projectItemId: root,
            mcpToolRegistrationId: off,
            granted: false,
          }),
        );
        await grant(active.id, "stale", sub);
        await asOwner(pool, owner, (client) =>
          upsertMcpToolRegistration(client, {
            mcpServerItemId: active.id,
            toolName: "stale",
            toolSchema: { type: "object" },
            active: false,
          }),
        );
        await grant(trashed.id, "trashed", root);
        await grant(inactive.id, "asleep", sub);
        await owner.world.run(async () => {
          await owner.world.cp.softDeleteItem(trashed.databaseId, trashed.id);
          await owner.world.cp.updateItem({
            databaseId: inactive.databaseId,
            itemId: inactive.id,
            propertiesPatch: { active: false },
          });
        });
      },
      read: (contents) => contents.staysYours.mcpTools,
      expected: 2,
      screen: (project) =>
        listed(project, async (projectId) =>
          (await withTransaction(pool, (client) => listMcpToolGrantsForProject(client, projectId, "en"))).filter(
            (tool) => tool.granted,
          ),
        ),
    },
    {
      name: "agentRuns: the rows of the list of runs",
      async make({ owner, root, sub }) {
        await addRetriedRun(pool, owner, root);
        await addChatWithTwoAnswers(pool, owner, sub);
        await addRunWithSupervisor(pool, owner, sub);
      },
      read: (contents) => contents.staysYours.agentRuns,
      expected: 4,
      screen: (project) =>
        listed(project, (projectItemId) =>
          withTransaction(pool, (client) =>
            listProjectAgentRuns(client, { projectItemId, actorUserId: project.owner.userId, limit: 100 }),
          ),
        ),
    },
    {
      name: "trashedItems: the rows of the trash that hang on the project",
      async make(project) {
        const { owner, root, sub } = project;
        const { world } = owner;
        await world.newLinkedItem("tasks", "project", root, { name: "Dig" });
        await trash(project, "tasks", await world.newLinkedItem("tasks", "project", root, { name: "Forgotten" }));

        const plan = await newPage(project, root, "Plan");
        const detail = await newPage(project, plan, "Detail");
        // Tasks and Pages take no column, so both pages are linked to a row that moves with the project as a task does.
        const links = await userDatabase(project, "Links", root);
        const relate = await relateRow(project, links.id, await moduleDatabaseId(owner, "pages"), "notes");
        const link = await links.row("Link");
        await relate(link, plan);
        await relate(link, detail);
        await world.run(async () => world.cp.softDeleteItem(await moduleDatabaseId(owner, "pages"), plan));

        const plants = await userDatabase(project, "Plants", root);
        const basil = await plants.row("Basil");
        await world.run(() => world.cp.softDeleteItem(plants.id, basil));

        const old = await userDatabase(project, "Old", sub);
        await old.row("Mint");
        const sage = await old.row("Sage");
        await world.run(async () => {
          await world.cp.softDeleteItem(old.id, sage);
          await world.cp.archiveDatabase(old.id);
        });

        const other = await world.newProject({ name: "Kitchen" });
        await trash(project, "tasks", await world.newLinkedItem("tasks", "project", other, { name: "Elsewhere" }));
      },
      read: (contents) => contents.staysYours.trashedItems,
      expected: 4,
    },
    {
      name: "links: only what a related list has",
      async make(project) {
        const { owner, root } = project;
        const { world } = owner;
        const home = await world.newProject({ name: "Home" });
        await world.setParent(root, home);

        const walk = await world.newLinkedItem("transcripts", "project", root, { name: "Walk" });
        const proposals = await moduleDatabaseId(owner, "processingProposals");
        const proposal = await world.run(async () => (await world.cp.createItem({ databaseId: proposals })).id);
        await world.run(() =>
          withTransaction(pool, async (client) => {
            const { rows } = await client.query<{ id: string }>(
              "SELECT id FROM properties WHERE database_id = $1 AND key = 'sourceTranscript'",
              [proposals],
            );
            await createRelationWithClient(
              client,
              { relationPropertyId: rows[0]!.id, callerItemId: proposal, targetItemId: walk },
              { ownerProcess: "processingProposals" },
            );
          }),
        );

        const task = await world.newLinkedItem("tasks", "project", root, { name: "Dig" });
        const old = await userDatabase(project, "Old");
        const relate = await relateRow(project, old.id, world.databaseId("tasks"), "work");
        await relate(await old.row("Mint"), task);
        await world.run(() => world.cp.archiveDatabase(old.id));

        const day = await world.run(() =>
          withTransaction(pool, (client) =>
            getOrCreateJournalItem(client, world.databaseId("journal"), "day", new Date("2027-03-01T12:00:00Z"), "UTC"),
          ),
        );
        await world.link("journal", "project", day.id, root);
      },
      read: (contents) => contents.staysYours.links.map(({ databaseKey, count }) => ({ databaseKey, count })),
      expected: [{ databaseKey: "journal", count: 1 }],
    },
    {
      name: "hasAgentInstructions: a written text",
      async make({ owner, sub }) {
        await asOwner(pool, owner, (client) =>
          saveGuidanceSections(client, {
            actorUserId: owner.userId,
            projectItemId: sub,
            sections: sections("Water."),
            expectedUpdatedAt: null,
          }),
        );
      },
      read: (contents) => contents.shared.hasAgentInstructions,
      expected: true,
    },
    {
      name: "hasAgentInstructions: not an empty text that holds a proposal",
      async make({ owner, sub }) {
        await asOwner(pool, owner, (client) =>
          saveGuidanceSections(client, {
            actorUserId: owner.userId,
            projectItemId: sub,
            sections: sections("Water."),
            expectedUpdatedAt: null,
          }),
        );
        await proposeGuidance(adminPool, sub);
      },
      read: (contents) => contents.shared.hasAgentInstructions,
      expected: false,
    },
    {
      name: "tasks: finished ones, subtasks and stored days of a series",
      async make(project) {
        const { owner, root, sub } = project;
        const { world } = owner;
        const task = await world.newLinkedItem("tasks", "project", root, { name: "Dig", date: "2027-03-01" });
        await world.newLinkedItem("tasks", "project", sub, { name: "Done", status: "done" });
        const subtask = await world.run(
          async () =>
            (await world.cp.createItem({ databaseId: world.databaseId("tasks"), properties: { name: "Step" } })).id,
        );
        await world.link("tasks", "subtasks", task, subtask);
        await world.run(async () => {
          const seriesId = await startTaskSeries(pool, {
            databaseId: world.databaseId("tasks"),
            itemId: task,
            mode: "fixed",
            rule: { kind: "days", interval: 1 },
          });
          await createSeriesOccurrence(pool, {
            databaseId: world.databaseId("tasks"),
            seriesId,
            occurrenceDate: "2027-02-28",
            status: "todo",
          });
        });
        await trash(project, "tasks", await world.newLinkedItem("tasks", "project", root, { name: "Forgotten" }));
      },
      read: (contents) => contents.shared.tasks,
      expected: 4,
    },
    {
      name: "events: a series with its changed day",
      async make(project) {
        const { owner, root } = project;
        const { world } = owner;
        const series = await world.newLinkedItem("events", "project", root, {
          name: "Standup",
          date: "2027-01-06",
          timeFrom: "08:00",
          recurrence: { kind: "weekdays", days: ["wed"] },
        });
        await runInTenant(owner.tenantId, async () => {
          const day = await openSeriesDay(pool, series, "2027-01-13", owner.userId);
          await changeSeriesDay(pool, day, { name: "Standup with tea" });
        });
        await trash(
          project,
          "events",
          await world.newLinkedItem("events", "project", root, { name: "Gone", date: "2027-01-07" }),
        );
      },
      read: (contents) => contents.shared.events,
      expected: 2,
    },
    {
      name: "pages: a page with its subpage",
      async make(project) {
        const { owner, root } = project;
        const plan = await newPage(project, root, "Plan");
        await newPage(project, plan, "Detail");
        const gone = await newPage(project, root, "Gone");
        const pagesId = await moduleDatabaseId(owner, "pages");
        await owner.world.run(() => createChokePoint(pool).softDeleteItem(pagesId, gone));
      },
      read: (contents) => contents.shared.pages,
      expected: 2,
    },
    {
      name: "files and recordings",
      async make(project) {
        const { owner, root } = project;
        const { world } = owner;
        await world.newLinkedItem("files", "projects", root, { name: "plan.txt" });
        const walk = await world.newLinkedItem("files", "projects", root, { name: "walk.m4a" });
        await world.run(() =>
          withTransaction(pool, (client) =>
            client.query("INSERT INTO recording_requests (file_item_id, project_item_id) VALUES ($1, $2)", [
              walk,
              root,
            ]),
          ),
        );
        await trash(project, "files", await world.newLinkedItem("files", "projects", root, { name: "old.txt" }));
      },
      read: (contents) => [contents.shared.files, contents.shared.recordings],
      expected: [1, 1],
    },
    {
      name: "transcripts",
      async make(project) {
        const { world } = project.owner;
        await world.newLinkedItem("transcripts", "project", project.root, { name: "Walk" });
        await trash(
          project,
          "transcripts",
          await world.newLinkedItem("transcripts", "project", project.sub, { name: "Gone" }),
        );
      },
      read: (contents) => contents.shared.transcripts,
      expected: 1,
    },
    {
      name: "databases: not an archived one",
      async make(project) {
        await userDatabase(project, "Plants", project.root);
        const old = await userDatabase(project, "Old", project.sub);
        await project.owner.world.run(() => project.owner.world.cp.archiveDatabase(old.id));
      },
      read: (contents) => contents.shared.databases,
      expected: 1,
    },
    {
      name: "healthRecords",
      async make(project) {
        const { world } = project.owner;
        await world.newLinkedItem("healthRecords", "projects", project.root, { name: "Knee" });
        await trash(
          project,
          "healthRecords",
          await world.newLinkedItem("healthRecords", "projects", project.sub, { name: "Gone" }),
        );
      },
      read: (contents) => contents.copied.healthRecords,
      expected: 1,
    },
  ];

  it.each(listedNumbers)("$name", async ({ make, read, expected, screen }) => {
    const project = await newProject();
    await make(project);

    expect(read(await preview(project))).toEqual(expected);
    if (screen) expect(await screen(project)).toBe(expected);
  });

  it("counts every run, beyond the largest page of the list", async () => {
    const project = await newProject();
    await asOwner(pool, project.owner, async (client) => {
      for (let i = 0; i < 101; i += 1) {
        await createAgentRun(client, { projectItemId: project.root, triggeredBy: "user", task: "Plan" });
      }
    });

    expect((await preview(project)).staysYours.agentRuns).toBe(101);
  });
});

describe("the dry run of a move into a shared project", () => {
  it("counts the automations of a person alone", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const project = await owner.world.newProject({ name: "Shared" });
    await shareWithEditor(adminPool, pool, owner, project);
    const sub = await owner.world.newProject({ name: "Beds" });
    await asOwner(pool, owner, async (client) => {
      await createHeartbeat(client, {
        projectItemId: sub,
        name: "Daily",
        rule: { kind: "dailyTime", at: "07:00" },
        actionId: "core.agentRun",
        actionConfig: { task: "report" },
        origin: "user",
      });
      await saveGuidanceSections(client, {
        actorUserId: owner.userId,
        projectItemId: sub,
        sections: sections("Water."),
        expectedUpdatedAt: null,
      });
    });

    const answer = await runAsSystem("test", () =>
      moveItemToProject(pool, { userId: owner.userId, itemId: sub, projectId: project, dryRun: true }),
    );

    expect(answer).toMatchObject({ kind: "preview", contents: { shared: { heartbeats: 1 } } });
  });
});

describe("the links that are never told", () => {
  /** The databases whose items move with a project. */
  const MOVING = ["projects", "tasks", "pages", "events", "files", "transcripts"];

  it("have every system database that an item that moves can link to and no related list has", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const resolver = await createCollectionMetadataResolver(await loadFullModuleRegistry());
    const { rows } = await adminPool.query<{ moving: string; key: string }>(
      `SELECT source.owner_module_id AS moving, coalesce(target.key, target.owner_module_id) AS key
         FROM relation_definitions definition
         JOIN properties side ON side.id IN (definition.property_id_a, definition.property_id_b)
         JOIN databases own ON own.id = side.database_id
         JOIN databases other ON other.id = (side.config ->> 'targetDatabaseId')::uuid
         CROSS JOIN LATERAL (VALUES (own.id, other.id), (other.id, own.id)) AS pair(source_id, target_id)
         JOIN databases source ON source.id = pair.source_id
         JOIN databases target ON target.id = pair.target_id
        WHERE definition.tenant_id = $1 AND target.system`,
      [owner.tenantId],
    );
    const unlisted = rows
      .filter(({ moving }) => MOVING.includes(moving))
      .map(({ key }) => key)
      .filter((key) => key !== "threads" && !resolver.resolve({ key, system: true }).clientVisible);

    expect(unlisted).toContain("processingProposals");
    expect(UNTOLD_DATABASE_KEYS).toEqual(expect.arrayContaining([...new Set(unlisted)]));
  });
});
