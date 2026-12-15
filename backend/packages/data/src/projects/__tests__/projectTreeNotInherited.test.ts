import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES, registerTask, runOnce, type TaskList } from "@alldots/queue";
import { composeProjectAgentGuidanceMarkdown, type ProjectAgentGuidanceSections } from "@alldots/shared";
import { assertAgentDatabaseAccess, listProjectDatabaseAccess } from "../../agentGrants/agentDatabaseAccess.js";
import { setAgentDatabaseGrantForProjectSettings } from "../../agentGrants/agentDatabaseGrantsForProject.js";
import type { AgentDatabaseAccess } from "../../agentGrants/agentDatabaseGrantsStore.js";
import { createUser } from "../../auth/usersStore.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import type { RelatedCollectionRow } from "../../chokePoint/relatedContributors.js";
import type { RelatedResolver } from "../../chokePoint/relatedOps.js";
import { withTransaction } from "../../db/pool.js";
import type { DerivedValue } from "../../derived/derivedValueReads.js";
import { handleDerivedValuesInvalidateTask } from "../../derived/projectDerivedValueInvalidation.js";
import { ForbiddenError } from "../../errors.js";
import {
  createCollectionMetadataResolver,
  type CollectionMetadataResolver,
} from "../../manifest/collectionMetadata.js";
import { loadFullModuleRegistry } from "../../manifest/fullModuleRegistry.js";
import { getGrantedMcpAgentTools } from "../../mcp/mcpAgentTools.js";
import { listMcpToolGrantsForProject, setProjectMcpGrantForAgentPage } from "../../mcp/mcpAgentPageGrants.js";
import { upsertMcpToolRegistration } from "../../mcp/mcpToolRegistrationsStore.js";
import { getProjectAgentSummary } from "../../mcp/projectAgentSummary.js";
import {
  createProjectAgentGuidanceReadRouteHandler,
  createProjectAgentGuidanceSaveRouteHandler,
} from "../../projectAgentGuidance/projectAgentGuidanceRouteHandlers.js";
import { projectAgentGuidanceStore } from "../../projectAgentGuidanceStore.js";
import { setInvalidationHook, type InvalidationEvent } from "../../realtimeHook.js";
import { createProjectHeartbeatsRouteHandler } from "../../scheduler/projectHeartbeatsRoute.js";
import {
  createHeartbeat,
  getHeartbeatForProject,
  getHeartbeatVisibleToProjectRun,
  listHeartbeatsByProject,
  listHeartbeatsVisibleToProjectRun,
} from "../../scheduler/schedulerStore.js";
import { MCP_SERVERS_MODULE_ID } from "../../seed/mcpModuleKeys.js";
import { HEALTH_RECORDS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { getKeptDate } from "../projectKeptDateStore.js";

// A subproject takes nothing from its parent but its place in the tree, and a parent takes nothing from its
// subprojects. The guidance, heartbeat, grant and event-company tests build a parent with a child and a grandchild
// through production writes, give one of them the thing under test, and read the same thing back for all three through
// the function the feature itself reads it with: the owner must see its own data (the control) and the other two must
// see nothing of it. The status and deadline tests assert that nothing was written to any project but the one that
// changed.
// What the parent does read through its subtree (content) is in projectTreeRelated.test.ts and
// projectTreeSubtreeFilter.test.ts; the mail signals are in mail/__tests__/projectMailSignalsTree.test.ts.

// Seeding the system databases of one tenant is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 120_000;
const EVERY_FIVE_MINUTES = { kind: "interval", minutes: 5 } as const;
const EVENT_DAY = "2026-10-16";

/** The three projects of one scenario, from the root down: the child is under the parent, the grandchild under the child. */
const LEVELS = ["parent", "child", "grandchild"] as const;
type Level = (typeof LEVELS)[number];
type Family = Record<Level, string>;
type ByLevel<T> = Record<Level, T>;

let admin: Pool;
let pool: Pool;
let world: ProjectTreeWorld;
let userId: string;
/** The manifests' resolver with every collection listed, so the rows of a company can be read. */
let resolver: RelatedResolver;

/** A new tree of three projects. The tree is asserted, so no scenario can pass on three unrelated projects. */
async function newFamily(properties: Partial<ByLevel<Record<string, unknown>>> = {}): Promise<Family> {
  const parent = await world.newProject({ name: "Parent project", ...properties.parent });
  const child = await world.newProject({ name: "Child project", ...properties.child });
  const grandchild = await world.newProject({ name: "Grandchild project", ...properties.grandchild });
  await world.setParent(child, parent);
  await world.setParent(grandchild, child);
  expect(await world.parentOf(child), "the child is under the parent").toBe(parent);
  expect(await world.parentOf(grandchild), "the grandchild is under the child").toBe(child);
  return { parent, child, grandchild };
}

/** `read` for each project of the family, so one assertion compares the owner and the other two. */
async function readEach<T>(family: Family, read: (projectId: string) => Promise<T>): Promise<ByLevel<T>> {
  return {
    parent: await read(family.parent),
    child: await read(family.child),
    grandchild: await read(family.grandchild),
  };
}

/** What each level is expected to read: `own` for `owner`, `other` for the other two. */
function expectedFor<T>(owner: Level, own: T, other: T): ByLevel<T> {
  return {
    parent: owner === "parent" ? own : other,
    child: owner === "child" ? own : other,
    grandchild: owner === "grandchild" ? own : other,
  };
}

function inTransaction<T>(read: (client: PoolClient) => Promise<T>): Promise<T> {
  return world.run(() => withTransaction(pool, read));
}

describe("what a project does not inherit through the project tree", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data");
    await resetDatabase(admin);
    const tenantId = await createTestTenant(admin);
    world = await createProjectTreeWorld(pool, tenantId);
    userId = (await createUser(admin, { email: "owner@example.test", passwordHash: "hash", tenantId })).id;
    const manifestResolver: CollectionMetadataResolver = await createCollectionMetadataResolver(
      await loadFullModuleRegistry(),
    );
    resolver = {
      ...manifestResolver,
      relatedOrder(database) {
        const declared = manifestResolver.relatedOrder?.(database);
        return declared === undefined ? undefined : { order: declared.order, omit: [] };
      },
    };
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  describe("agent guidance (AGENT.md)", () => {
    const sectionsOf = (purpose: string): ProjectAgentGuidanceSections => ({
      purpose,
      allowed: "",
      notAllowed: "",
      generalInstructions: "",
    });
    const guidanceContext = (id: string, body: unknown) => ({
      params: { id },
      identity: { user: { id: userId } },
      body,
    });

    /** Saves through the route a person saves with; a second save of the same project needs its `updatedAt`. */
    async function saveGuidance(projectId: string, purpose: string): Promise<void> {
      const saved = await world.run(() =>
        createProjectAgentGuidanceSaveRouteHandler(pool)(
          guidanceContext(projectId, { sections: sectionsOf(purpose), expectedUpdatedAt: null }),
        ),
      );
      expect(saved.status).toBe(200);
    }

    interface GuidanceRead {
      /** What an agent run of the project puts into its prompt: the store read `agentSessionComposition` passes. */
      markdownOfRun: string | null;
      /** The purpose the project's agent page shows (`GET /api/projects/:id/agent-guidance`). */
      purposeOnPage: string;
      ownerOnPage: string | null;
      hasGuidance: boolean;
    }

    function readGuidance(projectId: string): Promise<GuidanceRead> {
      return world.run(async () => {
        const page = await createProjectAgentGuidanceReadRouteHandler(pool)(guidanceContext(projectId, null));
        const { markdown, hasGuidance } = await withTransaction(pool, async (client) => ({
          markdown: (await projectAgentGuidanceStore.load(client, projectId))?.markdown ?? null,
          hasGuidance: (await getProjectAgentSummary(client, projectId)).hasGuidance,
        }));
        return {
          markdownOfRun: markdown,
          purposeOnPage: page.body.sections.purpose,
          ownerOnPage: page.body.ownerUserId,
          hasGuidance,
        };
      });
    }

    const NO_GUIDANCE: GuidanceRead = { markdownOfRun: null, purposeOnPage: "", ownerOnPage: null, hasGuidance: false };
    const guidanceOf = (purpose: string): GuidanceRead => ({
      markdownOfRun: composeProjectAgentGuidanceMarkdown(sectionsOf(purpose)),
      purposeOnPage: purpose,
      ownerOnPage: userId,
      hasGuidance: true,
    });

    it.each(LEVELS)("guidance saved for the %s is read for that project and for no other", async (owner) => {
      const family = await newFamily();
      await saveGuidance(family[owner], `Guidance of the ${owner}`);

      expect(await readEach(family, readGuidance)).toEqual(
        expectedFor(owner, guidanceOf(`Guidance of the ${owner}`), NO_GUIDANCE),
      );
    });

    it("gives a project with guidance of its own that guidance alone, never a merge with the other project's", async () => {
      const family = await newFamily();
      await saveGuidance(family.parent, "Guidance of the parent");
      await saveGuidance(family.child, "Guidance of the child");

      expect(await readEach(family, readGuidance)).toEqual({
        parent: guidanceOf("Guidance of the parent"),
        child: guidanceOf("Guidance of the child"),
        grandchild: NO_GUIDANCE,
      });
    });

    it.each(LEVELS)("the drift heartbeat that saving guidance creates belongs to the %s alone", async (owner) => {
      const family = await newFamily();
      await saveGuidance(family[owner], `Guidance of the ${owner}`);

      const actions = await readEach(family, (projectId) =>
        inTransaction(async (client) => (await listHeartbeatsByProject(client, projectId)).map((row) => row.actionId)),
      );

      expect(actions).toEqual(expectedFor(owner, ["core.agentGuidanceDrift"], []));
    });
  });

  describe("heartbeats", () => {
    /** A heartbeat a person asked for, written the way the `heartbeat.create` tool writes it. */
    async function addHeartbeat(projectId: string, name: string): Promise<string> {
      const created = await inTransaction((client) =>
        createHeartbeat(client, {
          projectItemId: projectId,
          name,
          rule: EVERY_FIVE_MINUTES,
          actionId: "noop",
          origin: "user",
        }),
      );
      return created.id;
    }

    const routeRows = z.object({ rows: z.array(z.object({ name: z.string() })) });

    interface HeartbeatRead {
      stored: string[];
      /** The list of a run of the project (`resolveHeartbeatReadScope` gives it the `project` scope). */
      visibleToRun: string[];
      onProjectPage: string[];
      /** The heartbeat of the owner, looked up by id in the scope of this project. */
      byId: string | null;
      byIdForRun: string | null;
      enabledCount: number;
    }

    function readHeartbeats(heartbeatId: string): (projectId: string) => Promise<HeartbeatRead> {
      return async (projectId) => {
        const page = await world.run(() =>
          createProjectHeartbeatsRouteHandler(pool)({
            params: { id: projectId },
            identity: { user: { locale: "en" } },
          }),
        );
        return inTransaction(async (client) => ({
          stored: (await listHeartbeatsByProject(client, projectId)).map((row) => row.name),
          visibleToRun: (await listHeartbeatsVisibleToProjectRun(client, projectId)).map((row) => row.name),
          onProjectPage: routeRows.parse(page.body).rows.map((row) => row.name),
          byId: (await getHeartbeatForProject(client, projectId, heartbeatId))?.name ?? null,
          byIdForRun: (await getHeartbeatVisibleToProjectRun(client, projectId, heartbeatId))?.name ?? null,
          enabledCount: (await getProjectAgentSummary(client, projectId)).enabledHeartbeatCount,
        }));
      };
    }

    it.each(LEVELS)("a heartbeat of the %s is listed and found for that project and for no other", async (owner) => {
      const family = await newFamily();
      const name = `Heartbeat of the ${owner}`;
      const heartbeatId = await addHeartbeat(family[owner], name);

      expect(await readEach(family, readHeartbeats(heartbeatId))).toEqual(
        expectedFor<HeartbeatRead>(
          owner,
          {
            stored: [name],
            visibleToRun: [name],
            onProjectPage: [name],
            byId: name,
            byIdForRun: name,
            enabledCount: 1,
          },
          { stored: [], visibleToRun: [], onProjectPage: [], byId: null, byIdForRun: null, enabledCount: 0 },
        ),
      );
    });

    it("lists the heartbeats of a project with heartbeats of its own among its own alone", async () => {
      const family = await newFamily();
      const parentHeartbeat = await addHeartbeat(family.parent, "Heartbeat of the parent");
      await addHeartbeat(family.child, "Heartbeat of the child");

      const read = await readEach(family, readHeartbeats(parentHeartbeat));

      expect(read.parent).toMatchObject({ stored: ["Heartbeat of the parent"], enabledCount: 1 });
      expect(read.child).toMatchObject({ stored: ["Heartbeat of the child"], byId: null, enabledCount: 1 });
      expect(read.grandchild).toMatchObject({ stored: [], byId: null, enabledCount: 0 });
    });
  });

  describe("MCP tool grants", () => {
    /** A tool of a new, active MCP server. A grant is per tool and project, so each scenario has tools of its own. */
    async function newTool(): Promise<{ registrationId: string; toolName: string }> {
      // The MCP servers database is not client-visible, so the world's catalog of databases does not list it.
      const servers = await inTransaction((client) => getDatabaseByModuleId(client, MCP_SERVERS_MODULE_ID));
      if (servers === null) throw new Error("The MCP servers database was not seeded");
      const server = await world.run(() =>
        world.cp.createItem({ databaseId: servers.id, properties: { name: `Server ${randomUUID()}`, active: true } }),
      );
      const toolName = `tool_${randomUUID().slice(0, 8)}`;
      const registration = await inTransaction((client) =>
        upsertMcpToolRegistration(client, { mcpServerItemId: server.id, toolName, toolSchema: {} }),
      );
      return { registrationId: registration.id, toolName };
    }

    function grant(projectId: string, registrationId: string, granted: boolean): Promise<unknown> {
      return inTransaction((client) =>
        setProjectMcpGrantForAgentPage(client, {
          projectItemId: projectId,
          mcpToolRegistrationId: registrationId,
          granted,
        }),
      );
    }

    interface McpRead {
      /** The tools an agent run of the project is given. */
      toolsOfRun: string[];
      /** The row of the tool in the project's grant list (`granted` is the stored decision, `effective` what counts). */
      listed: { granted: boolean; effective: boolean } | undefined;
      grantedToolCount: number;
    }

    function readMcp(registrationId: string): (projectId: string) => Promise<McpRead> {
      return (projectId) =>
        inTransaction(async (client) => {
          const row = (await listMcpToolGrantsForProject(client, projectId, "en")).find(
            (entry) => entry.mcpToolRegistrationId === registrationId,
          );
          return {
            toolsOfRun: (await getGrantedMcpAgentTools(client, projectId)).map((tool) => tool.name),
            listed: row === undefined ? undefined : { granted: row.granted, effective: row.effective },
            grantedToolCount: (await getProjectAgentSummary(client, projectId)).grantedToolCount,
          };
        });
    }

    it.each(LEVELS)("a tool granted to the %s is granted to that project and to no other", async (owner) => {
      const family = await newFamily();
      const { registrationId, toolName } = await newTool();
      await grant(family[owner], registrationId, true);

      expect(await readEach(family, readMcp(registrationId))).toEqual(
        expectedFor<McpRead>(
          owner,
          { toolsOfRun: [toolName], listed: { granted: true, effective: true }, grantedToolCount: 1 },
          { toolsOfRun: [], listed: { granted: false, effective: false }, grantedToolCount: 0 },
        ),
      );
    });

    it("keeps a tool granted to the child and revoked for the parent granted to the child alone", async () => {
      const family = await newFamily();
      const { registrationId, toolName } = await newTool();
      await grant(family.parent, registrationId, false);
      await grant(family.child, registrationId, true);

      expect(await readEach(family, readMcp(registrationId))).toEqual({
        parent: { toolsOfRun: [], listed: { granted: false, effective: false }, grantedToolCount: 0 },
        child: { toolsOfRun: [toolName], listed: { granted: true, effective: true }, grantedToolCount: 1 },
        grandchild: { toolsOfRun: [], listed: { granted: false, effective: false }, grantedToolCount: 0 },
      });
    });
  });

  describe("database grants", () => {
    async function setAccess(projectId: string, databaseId: string, access: AgentDatabaseAccess): Promise<void> {
      await inTransaction((client) =>
        setAgentDatabaseGrantForProjectSettings(client, { projectItemId: projectId, databaseId, access }),
      );
    }

    /** `assertAgentDatabaseAccess` is the check every agent read and write of a database passes through. */
    function outcomeOf(
      projectId: string,
      databaseId: string,
      access: "read" | "write",
    ): Promise<"allowed" | "forbidden"> {
      return inTransaction(async (client) => {
        try {
          await assertAgentDatabaseAccess(client, { agentProjectItemId: projectId, databaseId, access });
          return "allowed";
        } catch (error) {
          if (error instanceof ForbiddenError) return "forbidden";
          throw error;
        }
      });
    }

    async function listedAccess(projectId: string, databaseId: string): Promise<AgentDatabaseAccess | undefined> {
      const rows = await inTransaction((client) => listProjectDatabaseAccess(client, projectId));
      return rows.find((row) => row.databaseId === databaseId)?.access;
    }

    interface AccessRead {
      read: "allowed" | "forbidden";
      write: "allowed" | "forbidden";
      listed: AgentDatabaseAccess | undefined;
    }

    function readAccess(databaseId: string): (projectId: string) => Promise<AccessRead> {
      return async (projectId) => ({
        read: await outcomeOf(projectId, databaseId, "read"),
        write: await outcomeOf(projectId, databaseId, "write"),
        listed: await listedAccess(projectId, databaseId),
      });
    }

    it.each(LEVELS)(
      "write access to a sensitive database granted to the %s opens it to that project alone",
      async (owner) => {
        const family = await newFamily();
        const healthRecords = world.databaseId(HEALTH_RECORDS_MODULE_ID);
        const record = await world.run(() =>
          world.cp.createItem({ databaseId: healthRecords, properties: { name: "Private diagnosis" } }),
        );
        await setAccess(family[owner], healthRecords, "write");

        expect(await readEach(family, readAccess(healthRecords))).toEqual(
          expectedFor<AccessRead>(
            owner,
            { read: "allowed", write: "allowed", listed: "write" },
            { read: "forbidden", write: "forbidden", listed: "none" },
          ),
        );
        // The same decision at the read of a record, as an agent run of each project makes it.
        const found = await readEach(family, (projectId) =>
          world.run(async () => {
            try {
              return (await world.cp.findItem(record.id, undefined, projectId))?.id ?? null;
            } catch (error) {
              if (error instanceof ForbiddenError) return "forbidden";
              throw error;
            }
          }),
        );
        expect(found).toEqual(expectedFor<string | null>(owner, record.id, "forbidden"));
      },
    );

    it("keeps read access to a sensitive database granted to the parent from opening it for writing or to the child", async () => {
      const family = await newFamily();
      const healthRecords = world.databaseId(HEALTH_RECORDS_MODULE_ID);
      await setAccess(family.parent, healthRecords, "read");

      expect(await readEach(family, readAccess(healthRecords))).toEqual({
        parent: { read: "allowed", write: "forbidden", listed: "read" },
        child: { read: "forbidden", write: "forbidden", listed: "none" },
        grandchild: { read: "forbidden", write: "forbidden", listed: "none" },
      });
    });

    it.each(LEVELS)(
      "a decision of none on a user-created database for the %s closes it to that project alone",
      async (owner) => {
        const family = await newFamily();
        const database = await world.run(async () => {
          const created = await world.cp.createDatabase({ name: `Notes ${randomUUID()}` });
          await world.cp.createProperty({ databaseId: created.id, key: "name", name: "Name", type: "title" });
          return created;
        });
        await setAccess(family[owner], database.id, "none");

        expect(await readEach(family, readAccess(database.id))).toEqual(
          expectedFor<AccessRead>(
            owner,
            { read: "forbidden", write: "forbidden", listed: "none" },
            { read: "allowed", write: "allowed", listed: "write" },
          ),
        );
      },
    );
  });

  describe("the company of an event", () => {
    async function newCompany(name: string): Promise<string> {
      const company = await world.run(() =>
        world.cp.createItem({ databaseId: world.databaseId("companies"), properties: { name } }),
      );
      return company.id;
    }

    /** An event of each project of the family, each related to its own project and to no company. */
    async function newEvents(family: Family): Promise<Family> {
      const eventOf = (level: Level) =>
        world.newLinkedItem("events", "project", family[level], { name: `Event of the ${level}`, date: EVENT_DAY });
      return {
        parent: await eventOf("parent"),
        child: await eventOf("child"),
        grandchild: await eventOf("grandchild"),
      };
    }

    /** The company an event shows, derived through its project (`getDerivedValuesForItems`). */
    async function derivedCompany(eventId: string): Promise<DerivedValue | undefined> {
      return (await world.run(() => world.cp.getDerivedValuesForItems([eventId]))).get(eventId)?.company;
    }

    function derivedEach(events: Family): Promise<ByLevel<DerivedValue | undefined>> {
      return readEach(events, derivedCompany);
    }

    it.each(LEVELS)(
      "a company of the %s is the company of the events of that project and of no other",
      async (owner) => {
        const family = await newFamily();
        const events = await newEvents(family);
        const company = await newCompany("Company X");
        await world.link("projects", "company", family[owner], company);

        expect(await derivedEach(events)).toEqual(
          expectedFor<DerivedValue | undefined>(
            owner,
            { values: [{ id: company, title: "Company X" }], via: "project", projectIds: [family[owner]] },
            undefined,
          ),
        );
      },
    );

    it("gives the event of the parent and the event of the child the company of their own project when the two differ", async () => {
      const family = await newFamily();
      const events = await newEvents(family);
      const parentCompany = await newCompany("Company of the parent");
      const childCompany = await newCompany("Company of the child");
      await world.link("projects", "company", family.parent, parentCompany);
      await world.link("projects", "company", family.child, childCompany);

      expect(await derivedEach(events)).toEqual({
        parent: {
          values: [{ id: parentCompany, title: "Company of the parent" }],
          via: "project",
          projectIds: [family.parent],
        },
        child: {
          values: [{ id: childCompany, title: "Company of the child" }],
          via: "project",
          projectIds: [family.child],
        },
        grandchild: undefined,
      });
    });

    /** What `GET /api/items/:id/related` of the company lists for `databaseKey`: ids selected by the row's filter. */
    async function relatedOfCompany(companyId: string, databaseKey: string): Promise<string[]> {
      const rows: RelatedCollectionRow[] | null = await world.run(() =>
        world.cp.listRelatedCollections(companyId, resolver),
      );
      const row = rows?.find((entry) => entry.databaseKey === databaseKey);
      if (row === undefined) return [];
      if (row.filter === null) throw new Error("The row has no filter");
      const filter = row.filter;
      const page = await world.run(() => world.cp.queryDatabaseItems(row.databaseId, { filter, limit: 500 }));
      expect(row.count, "the count of the row").toBe(page.items.length);
      return page.items.map((item) => item.id).sort();
    }

    it.each(LEVELS)(
      "the tasks and events a company lists are those of the %s alone, through its project",
      async (owner) => {
        const family = await newFamily();
        const events = await newEvents(family);
        const tasks: Family = {
          parent: await world.newLinkedItem("tasks", "project", family.parent),
          child: await world.newLinkedItem("tasks", "project", family.child),
          grandchild: await world.newLinkedItem("tasks", "project", family.grandchild),
        };
        const company = await newCompany("Company X");
        await world.link("projects", "company", family[owner], company);

        expect(await relatedOfCompany(company, "tasks")).toEqual([tasks[owner]]);
        expect(await relatedOfCompany(company, "events")).toEqual([events[owner]]);
      },
    );

    const fanOutPayload = z.object({ projectItemId: z.uuid() });

    /** The derived-value fan-out task: the production handler, and the project each run of it was queued for. */
    function derivedValueTaskList(ranFor: string[]): TaskList {
      const name = CORE_TASK_NAMES.DERIVED_VALUES_INVALIDATE;
      return {
        [name]: registerTask(name, async (payload) => {
          ranFor.push(fanOutPayload.parse(payload).projectItemId);
          await handleDerivedValuesInvalidateTask(pool, payload);
        }),
      };
    }

    /**
     * Runs the queued derived-value fan-outs until none is left and returns what they announced, with the project each
     * ran for. A pass runs the jobs available when it starts, and the queue holds back a job of a lane until the one
     * before it is released, so the passes repeat until one runs nothing.
     */
    async function drainDerivedValueFanOuts(): Promise<{ ranFor: string[]; announced: InvalidationEvent[] }> {
      const ranFor: string[] = [];
      const announced: InvalidationEvent[] = [];
      setInvalidationHook((event) => {
        announced.push(event);
      });
      try {
        for (let ran = -1; ran < ranFor.length;) {
          ran = ranFor.length;
          await runOnce({ pgPool: admin, taskList: derivedValueTaskList(ranFor) });
        }
      } finally {
        setInvalidationHook(() => {});
      }
      return { ranFor, announced };
    }

    it.each(LEVELS)(
      "changing the company of the %s queues a fan-out for that project and announces its events alone",
      async (owner) => {
        const family = await newFamily();
        const events = await newEvents(family);
        const company = await newCompany("Company X");
        // Fan-outs queued by the scenarios above must not be told apart from the one under test.
        await drainDerivedValueFanOuts();
        await world.link("projects", "company", family[owner], company);

        const { ranFor, announced } = await drainDerivedValueFanOuts();

        expect(ranFor).toEqual([family[owner]]);
        expect(announced.map((event) => event.scope)).toEqual(["item"]);
        expect(announced.flatMap((event) => (event.scope === "item" ? [event.itemId] : []))).toEqual([events[owner]]);
      },
    );
  });

  describe("status and deadline", () => {
    const patch = (projectId: string, propertiesPatch: Record<string, unknown>) =>
      world.run(() =>
        world.cp.updateItem({ databaseId: world.projectsDatabaseId, itemId: projectId, propertiesPatch }),
      );

    async function stored(projectId: string) {
      const item = await world.run(() => world.cp.getItem(world.projectsDatabaseId, projectId));
      if (item === null) throw new Error(`Project ${projectId} is gone`);
      return item;
    }

    /** The version and every property of a project: a write to it moves at least one of the two. */
    async function snapshot(projectId: string) {
      const { version, properties } = await stored(projectId);
      return { version, properties };
    }

    const keptDateOf = (projectId: string) => inTransaction((client) => getKeptDate(client, projectId));

    const DEADLINE = { parent: "2026-12-31", child: "2026-06-30", grandchild: "2026-03-31" } as const;

    /** A tree of three projects in progress, each with a deadline of its own. */
    function datedFamily(): Promise<Family> {
      return newFamily({
        parent: { status: "inProgress", date: DEADLINE.parent },
        child: { status: "inProgress", date: DEADLINE.child },
        grandchild: { status: "inProgress", date: DEADLINE.grandchild },
      });
    }

    it("leaves the deadline, status and version of the parent and of the grandchild as they were when the child's deadline moves", async () => {
      const family = await datedFamily();
      const before = await readEach(family, snapshot);

      const updated = await patch(family.child, { date: "2026-07-15" });

      expect(updated.properties.date, "the child's own deadline moved").toBe("2026-07-15");
      expect(await snapshot(family.parent)).toEqual(before.parent);
      expect(await snapshot(family.grandchild)).toEqual(before.grandchild);
      expect((await stored(family.parent)).properties).toMatchObject({ status: "inProgress", date: DEADLINE.parent });
    });

    it("leaves the deadline, status and version of the child and of the grandchild as they were when the parent's deadline moves", async () => {
      const family = await datedFamily();
      const before = await readEach(family, snapshot);

      const updated = await patch(family.parent, { date: "2027-01-31" });

      expect(updated.properties.date, "the parent's own deadline moved").toBe("2027-01-31");
      expect(await snapshot(family.child)).toEqual(before.child);
      expect(await snapshot(family.grandchild)).toEqual(before.grandchild);
    });

    it("leaves the parent and the child as they were when the deadline of the grandchild is removed", async () => {
      const family = await datedFamily();
      const before = await readEach(family, snapshot);

      const updated = await patch(family.grandchild, { date: null });

      expect(updated.properties.date, "the grandchild's own deadline is gone").toBeNull();
      expect(await snapshot(family.parent)).toEqual(before.parent);
      expect(await snapshot(family.child)).toEqual(before.child);
    });

    it("keeps the deadline of the parent and its kept date when the child becomes long-term", async () => {
      const family = await datedFamily();
      const parentBefore = await snapshot(family.parent);
      const grandchildBefore = await snapshot(family.grandchild);

      const updated = await patch(family.child, { status: "longTerm" });

      expect(updated.properties, "a long-term project has no deadline of its own").toMatchObject({
        status: "longTerm",
        date: null,
      });
      expect(await keptDateOf(family.child), "the child's deadline is kept aside for its return").toBe(DEADLINE.child);
      expect(await snapshot(family.parent)).toEqual(parentBefore);
      expect(await snapshot(family.grandchild)).toEqual(grandchildBefore);
      expect(await keptDateOf(family.parent), "the parent has nothing kept aside").toBeNull();
      expect(await keptDateOf(family.grandchild), "the grandchild has nothing kept aside").toBeNull();
    });

    it("keeps the deadlines of the child and the grandchild when the parent becomes long-term", async () => {
      const family = await datedFamily();
      const childBefore = await snapshot(family.child);
      const grandchildBefore = await snapshot(family.grandchild);

      const updated = await patch(family.parent, { status: "longTerm" });

      expect(updated.properties, "a long-term project has no deadline of its own").toMatchObject({
        status: "longTerm",
        date: null,
      });
      expect(await keptDateOf(family.parent), "the parent's deadline is kept aside for its return").toBe(
        DEADLINE.parent,
      );
      expect(await snapshot(family.child)).toEqual(childBefore);
      expect(await snapshot(family.grandchild)).toEqual(grandchildBefore);
      expect(await keptDateOf(family.child), "the child has nothing kept aside").toBeNull();
      expect(await keptDateOf(family.grandchild), "the grandchild has nothing kept aside").toBeNull();
    });

    it("keeps the parent in progress, and as it was, when every project below it is closed", async () => {
      const parent = await world.newProject({ name: "Parent project", status: "inProgress", date: DEADLINE.parent });
      const first = await world.newProject({ name: "First child project", status: "inProgress" });
      const second = await world.newProject({ name: "Second child project", status: "inProgress" });
      const grandchild = await world.newProject({ name: "Grandchild project", status: "inProgress" });
      await world.setParent(first, parent);
      await world.setParent(second, parent);
      await world.setParent(grandchild, second);
      const parentBefore = await snapshot(parent);

      const closed = [
        await patch(grandchild, { status: "done" }),
        await patch(second, { status: "archived" }),
        await patch(first, { status: "done" }),
      ];

      expect(
        closed.map((project) => project.properties.status),
        "every project below the parent is closed",
      ).toEqual(["done", "archived", "done"]);
      expect(await snapshot(parent)).toEqual(parentBefore);
      const { status, completedAt } = (await stored(parent)).properties;
      expect({ status, completedAt: completedAt ?? null }).toEqual({ status: "inProgress", completedAt: null });
    });

    it.each(["nest", "move", "clear"] as const)(
      "writes neither status nor deadline to the child or to a parent when the child is put in the tree by a %s",
      async (change) => {
        const oldParent = await world.newProject({ name: "Old parent project", status: "done", date: DEADLINE.parent });
        const newParent = await world.newProject({
          name: "New parent project",
          status: "archived",
          date: DEADLINE.child,
        });
        const child = await world.newProject({
          name: "Child project",
          status: "inProgress",
          date: DEADLINE.grandchild,
        });
        if (change !== "nest") await world.setParent(child, oldParent);
        const projects = [oldParent, child, newParent];
        const before = await Promise.all(projects.map(snapshot));

        const expectedParent = { nest: oldParent, move: newParent, clear: null }[change];
        await world.setParent(child, expectedParent);

        expect(await world.parentOf(child), "the tree changed").toBe(expectedParent);
        // The child keeps its own status and deadline whatever it is put under, and neither parent is written.
        expect(await Promise.all(projects.map(snapshot))).toEqual(before);
        expect((await stored(child)).properties).toMatchObject({ status: "inProgress", date: DEADLINE.grandchild });
      },
    );
  });
});
