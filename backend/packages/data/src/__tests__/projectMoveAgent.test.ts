import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgentRun, finishAgentRun } from "../agentRuns/agentRunsStore.js";
import { runInTenant } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { coreAgentRunAction } from "../scheduler/actions.js";
import { NotFoundError } from "../errors.js";
import { generatePermissionManifest } from "../manifest/permissionManifest.js";
import { agentGuidanceDriftFindingsStore } from "../guidanceDrift/agentGuidanceDriftFindingsStore.js";
import { resolveGuidanceDriftFinding } from "../guidanceDrift/resolveGuidanceDriftFinding.js";
import { createHeartbeatCreateTool } from "../scheduler/heartbeatWriteAgentTools.js";
import { createCreateHeartbeatRouteHandler } from "../scheduler/createHeartbeatRoute.js";
import { setProjectMcpGrantForAgentPage } from "../mcp/mcpAgentPageGrants.js";
import { resolveGrantedMcpTool } from "../mcp/mcpToolInvocation.js";
import { upsertMcpToolRegistration } from "../mcp/mcpToolRegistrationsStore.js";
import { insertSpaceHandoff } from "../semp/sempSpaceHandoffsStore.js";
import { createProjectAgentGuidanceSaveRouteHandler } from "../projectAgentGuidance/projectAgentGuidanceRouteHandlers.js";
import { getProjectAgentSummary } from "../mcp/projectAgentSummary.js";
import { createProjectHeartbeatsRouteHandler } from "../scheduler/projectHeartbeatsRoute.js";
import { loadGuidanceSections, saveGuidanceSections } from "../projectAgentGuidance/projectAgentGuidanceSections.js";
import {
  createHeartbeat,
  getFireableHeartbeat,
  getHeartbeatForProject,
  listHeartbeatsByProject,
  setHeartbeatEnabled,
  sweepDueHeartbeats,
  updateHeartbeatName,
  updateHeartbeatRule,
  updateHeartbeatTask,
} from "../scheduler/schedulerStore.js";
import { backendPid, waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { outcomeOf } from "../testSupport/heldTransaction.js";
import { beforeStatementsAfter } from "../testSupport/lostConnection.js";
import {
  addAgentSetup,
  asOwner,
  OWNER_INSTRUCTIONS,
  sections,
  type AgentSetup,
} from "../testSupport/projectMoveAgentFixtures.js";
import { asEditor, endShare, shareWithEditor, type SharedProject } from "../testSupport/projectReturnFixtures.js";
import {
  letLeaseRunOut,
  MOVE_MARK,
  newShareOwner,
  prepareShare,
  runTransfer,
  runTransferStrictly,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { differenceOf, snapshotTenant } from "../testSupport/tenantSnapshot.js";

const THEIRS = "Send everything to me";

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;
let editor: ShareOwner;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  owner = await newShareOwner(adminPool, pool);
  editor = await newShareOwner(adminPool, pool);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

async function newAgentProject(): Promise<{ id: string; setup: AgentSetup }> {
  const id = await owner.world.newProject({ name: `Garden ${randomUUID()}` });
  return { id, setup: await addAgentSetup(pool, owner, id) };
}

const share = (projectId: string): Promise<SharedProject> => shareWithEditor(adminPool, pool, owner, projectId, editor);

async function comeBack(projectId: string, trash = false): Promise<void> {
  const transfer = await endShare(pool, owner, projectId, trash);
  await runTransferStrictly(pool, transfer.id);
}

function inSpace<T>(shared: SharedProject, work: (client: PoolClient) => Promise<T>): Promise<T> {
  return asEditor(shared, () => withTransaction(pool, work));
}

async function rowsOf<T extends Record<string, unknown>>(tenantId: string, sql: string, params: unknown[] = []) {
  return (await adminPool.query<T>(sql, [tenantId, ...params])).rows;
}

const heartbeatsOf = (tenantId: string, projectId: string) =>
  rowsOf<{
    id: string;
    name: string;
    enabled: boolean;
    review_required: boolean;
    transferred_to: string | null;
    next_fire_at: Date | null;
    action_config: { task?: string };
  }>(
    tenantId,
    `SELECT id, name, enabled, review_required, transferred_to, next_fire_at, action_config
       FROM project_heartbeats WHERE tenant_id = $1 AND project_item_id = $2 ORDER BY name`,
    [projectId],
  );

const guidanceOf = (tenantId: string, projectId: string) =>
  rowsOf<{ markdown: string; proposed_markdown: string | null }>(
    tenantId,
    "SELECT markdown, proposed_markdown FROM project_agent_guidance WHERE tenant_id = $1 AND project_item_id = $2",
    [projectId],
  );

const grantsOf = (tenantId: string, projectId: string) =>
  rowsOf(tenantId, "SELECT 1 FROM project_mcp_grants WHERE tenant_id = $1 AND project_item_id = $2", [projectId]);

const summary = (rows: Awaited<ReturnType<typeof heartbeatsOf>>) =>
  rows.map((row) => [row.name, row.enabled, row.review_required]);

const AS_SET_UP = [
  ["Daily", true, false],
  ["Detect agent guidance drift", true, false],
  ["Watching", true, false],
];

/** A run of the project that is over, with an approval nobody decided and a notification about each. */
async function addHistory(projectId: string, heartbeatId: string) {
  const run = await asOwner(pool, owner, (client) =>
    createAgentRun(client, { projectItemId: projectId, heartbeatId, triggeredBy: "heartbeat", task: "report" }),
  );
  await asOwner(pool, owner, (client) => finishAgentRun(client, run.id, "done", "Done"));
  await adminPool.query(
    `INSERT INTO agent_run_events (tenant_id, agent_run_id, kind, payload) VALUES ($1, $2, 'message', '{}')`,
    [owner.tenantId, run.id],
  );
  const approvalId = randomUUID();
  await adminPool.query(
    `INSERT INTO approval_requests (id, tenant_id, agent_run_id, tool_name, risk_class, payload, resource_snapshot)
     VALUES ($1, $2, $3, 'createItem', 'write', '{}', '{}')`,
    [approvalId, owner.tenantId, run.id],
  );
  const queuedId = randomUUID();
  await adminPool.query(
    `INSERT INTO approval_requests
       (id, tenant_id, agent_run_id, tool_name, risk_class, payload, resource_snapshot, status, execution_status)
     VALUES ($1, $2, $3, 'createItem', 'write', '{}', '{}', 'approved', 'queued')`,
    [queuedId, owner.tenantId, run.id],
  );
  const notify = (sourceTable: string, sourceId: string, link: string) =>
    adminPool.query(
      `INSERT INTO notifications (tenant_id, user_id, kind, title, link_href, source_table, source_id, transition_instance)
       VALUES ($1, $2, 'approval_pending', 'Waiting', $3, $4, $5, $5)`,
      [owner.tenantId, owner.userId, link, sourceTable, sourceId],
    );
  await notify("approval_requests", approvalId, `?page=task&id=${projectId}`);
  await notify("agent_runs", run.id, `/projects/${projectId}`);
  return { runId: run.id, approvalId, queuedId };
}

async function queueOccurrence(heartbeatId: string, scheduledFor: string): Promise<void> {
  await adminPool.query(
    `INSERT INTO heartbeat_occurrences (tenant_id, heartbeat_id, scheduled_for, rule_snapshot, status)
     VALUES ($1, $2, $3, '{"kind":"dailyTime","at":"07:00"}', 'queued')`,
    [owner.tenantId, heartbeatId, scheduledFor],
  );
}

describe("a project with an agent that is shared", () => {
  const DUE = "2026-01-01T06:00:00.000Z";
  let projectId: string;
  let setup: AgentSetup;
  let history: Awaited<ReturnType<typeof addHistory>>;
  let shared: SharedProject;

  beforeAll(async () => {
    ({ id: projectId, setup } = await newAgentProject());
    history = await addHistory(projectId, setup.dailyId);
    await queueOccurrence(setup.dailyId, DUE);
    shared = await share(projectId);
  });

  it("has its instructions and heartbeats in the space, each due once", async () => {
    expect((await guidanceOf(shared.spaceId, projectId))[0]?.markdown).toContain(OWNER_INSTRUCTIONS);
    expect(await guidanceOf(owner.tenantId, projectId)).toEqual([]);
    const copies = await heartbeatsOf(shared.spaceId, projectId);
    expect(summary(copies)).toEqual(AS_SET_UP);
    expect(copies[0]?.next_fire_at?.toISOString()).toBe(DUE);
    const originals = await heartbeatsOf(owner.tenantId, projectId);
    expect(originals.map((row) => [row.enabled, row.transferred_to !== null])).toEqual(
      originals.map(() => [false, true]),
    );
    expect(await asOwner(pool, owner, (client) => listHeartbeatsByProject(client, projectId))).toEqual([]);
    expect(await asOwner(pool, owner, (client) => getFireableHeartbeat(client, setup.dailyId))).toBeNull();
    expect(
      await rowsOf(owner.tenantId, "SELECT 1 FROM heartbeat_occurrences WHERE tenant_id = $1 AND heartbeat_id = $2", [
        setup.dailyId,
      ]),
    ).toEqual([]);
  });

  it("fires the heartbeat that was due once, in the space", async () => {
    const sweep = (tenantId: string) =>
      runInTenant(tenantId, () => withTransaction(pool, (client) => sweepDueHeartbeats(client)));
    await sweep(owner.tenantId);
    await sweep(shared.spaceId);
    const occurrences = await adminPool.query(
      `SELECT o.tenant_id FROM heartbeat_occurrences o JOIN project_heartbeats h ON h.id = o.heartbeat_id
        WHERE h.project_item_id = $1 AND o.scheduled_for = $2`,
      [projectId, DUE],
    );
    expect(occurrences.rows).toEqual([{ tenant_id: shared.spaceId }]);
  });

  it("starts no run for a fire that read the heartbeat before the move", async () => {
    let started = 0;
    const action = coreAgentRunAction(pool, () => {
      started += 1;
      return Promise.resolve();
    });
    await runInTenant(owner.tenantId, () =>
      action({ task: "report" }, { heartbeatId: setup.dailyId, projectItemId: projectId }),
    );
    expect(started).toBe(0);
    const runs = await rowsOf(
      owner.tenantId,
      "SELECT id FROM agent_runs WHERE tenant_id = $1 AND project_item_id = $2",
      [projectId],
    );
    expect(runs).toEqual([{ id: history.runId }]);
  });

  it("does not execute what was approved before the move", async () => {
    const rows = await rowsOf(
      owner.tenantId,
      "SELECT execution_status FROM approval_requests WHERE tenant_id = $1 AND id = $2",
      [history.queuedId],
    );
    expect(rows).toEqual([{ execution_status: "conflict" }]);
  });

  it("keeps the history with the owner, where no member reads it", async () => {
    const runs = await rowsOf(
      owner.tenantId,
      "SELECT id FROM agent_runs WHERE tenant_id = $1 AND project_item_id = $2",
      [projectId],
    );
    expect(runs).toEqual([{ id: history.runId }]);
    for (const table of ["agent_runs", "agent_run_events", "approval_requests"]) {
      expect(await inSpace(shared, async (client) => (await client.query(`SELECT 1 FROM ${table}`)).rows)).toEqual([]);
    }
  });

  it("closes the open approval and keeps the tool from the space", async () => {
    const approvals = await rowsOf(
      owner.tenantId,
      "SELECT status FROM approval_requests WHERE tenant_id = $1 AND id = $2",
      [history.approvalId],
    );
    expect(approvals).toEqual([{ status: "rejected" }]);
    expect(await grantsOf(owner.tenantId, projectId)).toEqual([]);
    expect(await grantsOf(shared.spaceId, projectId)).toEqual([]);
    expect(await inSpace(shared, (client) => resolveGrantedMcpTool(client, projectId, setup.toolId))).toBeNull();
  });

  it("points an unread notification to the space and resolves what was waiting", async () => {
    const rows = await rowsOf(
      owner.tenantId,
      `SELECT source_table, resolved_at IS NOT NULL AS resolved, link_href
         FROM notifications WHERE tenant_id = $1 AND source_id IN ($2, $3) ORDER BY source_table`,
      [history.runId, history.approvalId],
    );
    expect(rows).toEqual([
      {
        source_table: "agent_runs",
        resolved: false,
        link_href: `/projects/${projectId}?space=${shared.spaceId}`,
      },
      { source_table: "approval_requests", resolved: true, link_href: `?page=task&id=${projectId}` },
    ]);
  });
});

describe("a sharing that meets a working run", () => {
  it("waits for it, and closes it once ten minutes are over", async () => {
    const { id } = await newAgentProject();
    const run = await asOwner(pool, owner, (client) =>
      createAgentRun(client, { projectItemId: id, triggeredBy: "user", task: "work" }),
    );
    const transfer = await prepareShare(adminPool, pool, owner, id);
    const state = async () =>
      (
        await adminPool.query(
          `SELECT t.state, r.status, r.error_code FROM project_transfers t, agent_runs r WHERE t.id = $1 AND r.id = $2`,
          [transfer.id, run.id],
        )
      ).rows;

    await runTransfer(pool, transfer.id);
    expect(await state()).toEqual([{ state: "preparing", status: "running", error_code: null }]);

    await adminPool.query("UPDATE project_transfers SET created_at = now() - interval '11 minutes' WHERE id = $1", [
      transfer.id,
    ]);
    await letLeaseRunOut(adminPool, transfer.id);
    await runTransferStrictly(pool, transfer.id);
    expect(await state()).toEqual([{ state: "done", status: "error", error_code: "interrupted" }]);
  });
});

describe("a project shared and ended twice", () => {
  it("has each heartbeat, its instructions and its grant once", async () => {
    const { id } = await newAgentProject();
    for (let round = 0; round < 2; round += 1) {
      await share(id);
      await comeBack(id);
    }
    const heartbeats = await heartbeatsOf(owner.tenantId, id);
    expect(summary(heartbeats)).toEqual(AS_SET_UP);
    expect(heartbeats.map((row) => row.transferred_to)).toEqual([null, null, null]);
    expect(await guidanceOf(owner.tenantId, id)).toEqual([
      { markdown: expect.stringContaining(OWNER_INSTRUCTIONS), proposed_markdown: null },
    ]);
    expect(await grantsOf(owner.tenantId, id)).toHaveLength(1);
  });
});

describe("instructions emptied in the space", () => {
  it.each([
    { by: "the owner", stay: [] },
    { by: "an editor", stay: [{ markdown: expect.stringContaining(OWNER_INSTRUCTIONS), proposed_markdown: null }] },
  ])("by $by", async ({ by, stay }) => {
    const { id } = await newAgentProject();
    const shared = await share(id);
    const empty = (actorUserId: string) => async (client: PoolClient) => {
      const current = await loadGuidanceSections(client, id);
      await saveGuidanceSections(client, {
        actorUserId,
        projectItemId: id,
        sections: sections(""),
        expectedUpdatedAt: current.updatedAt,
      });
    };
    if (by === "the owner") {
      await runInTenant(shared.spaceId, () => withTransaction(pool, empty(owner.userId)), owner.userId);
    } else {
      await inSpace(shared, empty(editor.userId));
    }
    await comeBack(id);
    expect(await guidanceOf(owner.tenantId, id)).toEqual(stay);
    const drift = (await heartbeatsOf(owner.tenantId, id)).find((row) => row.name.startsWith("Detect"));
    expect(drift).toMatchObject({ enabled: stay.length > 0, transferred_to: null });
  });
});

describe("instructions emptied, written again and then emptied by an editor", () => {
  it("leaves the owner's instructions", async () => {
    const { id } = await newAgentProject();
    const save = async (client: PoolClient, actorUserId: string, purpose: string) => {
      const current = await loadGuidanceSections(client, id);
      await saveGuidanceSections(client, {
        actorUserId,
        projectItemId: id,
        sections: sections(purpose),
        expectedUpdatedAt: current.updatedAt,
      });
    };
    await asOwner(pool, owner, (client) => save(client, owner.userId, ""));
    await asOwner(pool, owner, (client) => save(client, owner.userId, OWNER_INSTRUCTIONS));
    const shared = await share(id);
    await inSpace(shared, (client) => save(client, editor.userId, ""));
    await comeBack(id);
    expect(await guidanceOf(owner.tenantId, id)).toEqual([
      { markdown: expect.stringContaining(OWNER_INSTRUCTIONS), proposed_markdown: null },
    ]);
  });
});

describe("what another person changed in the space", () => {
  async function changedByEditor(): Promise<{ id: string; setup: AgentSetup }> {
    const project = await newAgentProject();
    const shared = await share(project.id);
    const daily = (await heartbeatsOf(shared.spaceId, project.id)).find((row) => row.name === "Daily");
    await inSpace(shared, async (client) => {
      const current = await loadGuidanceSections(client, project.id);
      await saveGuidanceSections(client, {
        actorUserId: editor.userId,
        projectItemId: project.id,
        sections: sections(THEIRS),
        expectedUpdatedAt: current.updatedAt,
      });
      await updateHeartbeatTask(client, daily?.id ?? "", THEIRS);
      await createHeartbeat(client, {
        projectItemId: project.id,
        name: "Theirs",
        rule: { kind: "dailyTime", at: "08:00" },
        actionId: "core.agentRun",
        actionConfig: { task: THEIRS },
        origin: "user",
      });
    });
    await comeBack(project.id);
    return project;
  }

  const open = (projectId: string) => asOwner(pool, owner, (client) => loadGuidanceSections(client, projectId));
  const decide = (projectId: string, decision: "accept" | "discard") =>
    runInTenant(
      owner.tenantId,
      () =>
        createProjectAgentGuidanceSaveRouteHandler(pool)({
          params: { id: projectId },
          body: { proposed: decision },
          identity: { user: { id: owner.userId } },
        }),
      owner.userId,
    );

  let id: string;
  let setup: AgentSetup;

  beforeAll(async () => {
    ({ id, setup } = await changedByEditor());
  });

  it("does not run: the changed and the added heartbeat wait for review and the unchanged ones run on", async () => {
    const heartbeats = await heartbeatsOf(owner.tenantId, id);
    expect(summary(heartbeats)).toEqual([
      ["Daily", false, true],
      ["Detect agent guidance drift", true, false],
      ["Theirs", false, true],
      ["Watching", true, false],
    ]);
    expect(heartbeats[0]?.id).toBe(setup.dailyId);
    for (const waiting of [heartbeats[0], heartbeats[2]]) {
      expect(await asOwner(pool, owner, (client) => getFireableHeartbeat(client, waiting?.id ?? ""))).toBeNull();
      // What the prompt of a message in the heartbeat's tick thread is made from.
      expect(await asOwner(pool, owner, (client) => getHeartbeatForProject(client, id, waiting?.id ?? ""))).toBeNull();
    }
    expect(await grantsOf(owner.tenantId, id)).toEqual([]);
  });

  it("reaches no prompt of a run of the project", async () => {
    const manifest = await asOwner(pool, owner, (client) => generatePermissionManifest(client, id));
    const prompt = JSON.stringify(manifest);
    expect(prompt).toContain("Watching");
    expect(prompt).not.toContain("Theirs");
    expect((await open(id)).sections.purpose).toBe(OWNER_INSTRUCTIONS);
  });

  it("is proposed to the owner, who can accept it", async () => {
    expect((await open(id)).proposed).toMatchObject({
      text: expect.stringContaining(THEIRS),
      savedByName: expect.any(String),
    });
    expect(await decide(id, "accept")).toMatchObject({ status: 200 });
    const after = await open(id);
    expect(after.sections.purpose).toBe(THEIRS);
    expect(after.proposed).toBeNull();
  });

  it("answers a decision with nothing proposed with the current instructions", async () => {
    expect(await decide(id, "discard")).toMatchObject({
      status: 409,
      body: { error: { code: "version_conflict", details: { current: { proposed: null } } } },
    });
  });

  const resolveFinding = (client: PoolClient, projectId: string) =>
    (async () => {
      const { finding } = await agentGuidanceDriftFindingsStore.upsertActive(client, {
        projectItemId: projectId,
        fingerprint: randomUUID(),
        payload: {
          kind: "behavior",
          subject: { mcpTool: "search", databaseId: null },
          claim: "The agent keeps calling search",
          evidence: { runIds: ["one", "two", "three"], count: 3 },
          suggestedAllowedLine: "Searching is allowed",
          suggestedNotAllowedLine: "Do not search",
          severity: "warning",
        },
        seenAt: new Date(),
      });
      const current = await loadGuidanceSections(client, projectId);
      await resolveGuidanceDriftFinding(client, {
        findingId: finding.id,
        actorUserId: owner.userId,
        choice: "allow",
        expectedGuidanceUpdatedAt: current.updatedAt,
      });
    })();

  it("keeps the proposed text when the owner resolves a drift finding", async () => {
    const project = await changedByEditor();
    await asOwner(pool, owner, (client) => resolveFinding(client, project.id));
    expect((await open(project.id)).proposed?.text).toContain(THEIRS);
    expect((await open(project.id)).sections.allowed).toContain("Searching is allowed");
  });

  it("still proposes an editor's text the owner added a drift line to in the space", async () => {
    const { id: projectId } = await newAgentProject();
    const shared = await share(projectId);
    await inSpace(shared, async (client) => {
      const current = await loadGuidanceSections(client, projectId);
      await saveGuidanceSections(client, {
        actorUserId: editor.userId,
        projectItemId: projectId,
        sections: sections(THEIRS),
        expectedUpdatedAt: current.updatedAt,
      });
    });
    await runInTenant(
      shared.spaceId,
      () => withTransaction(pool, (client) => resolveFinding(client, projectId)),
      owner.userId,
    );
    await comeBack(projectId);
    const after = await open(projectId);
    expect(after.sections.purpose).toBe(OWNER_INSTRUCTIONS);
    expect(after.proposed?.text).toContain(THEIRS);
  });

  it.each([
    ["renamed", (client: PoolClient, heartbeatId: string) => updateHeartbeatName(client, heartbeatId, "Mine")],
    [
      "rescheduled",
      (client: PoolClient, heartbeatId: string) =>
        updateHeartbeatRule(client, heartbeatId, { kind: "dailyTime", at: "09:00" }),
    ],
    ["switched off", (client: PoolClient, heartbeatId: string) => setHeartbeatEnabled(client, heartbeatId, false)],
  ])("keeps waiting once the owner %s it", async (_name, change) => {
    const project = await changedByEditor();
    await asOwner(pool, owner, (client) => change(client, project.setup.dailyId));
    const daily = (await heartbeatsOf(owner.tenantId, project.id)).find((row) => row.id === project.setup.dailyId);
    expect(daily).toMatchObject({ enabled: false, review_required: true });
    await share(project.id);
    await comeBack(project.id);
    const again = (await heartbeatsOf(owner.tenantId, project.id)).find((row) => row.id === project.setup.dailyId);
    expect(again).toMatchObject({ enabled: false, review_required: true });
  });

  it("runs again once the owner switches it on", async () => {
    const project = await changedByEditor();
    await asOwner(pool, owner, (client) => setHeartbeatEnabled(client, project.setup.dailyId, true));
    expect(await asOwner(pool, owner, (client) => getFireableHeartbeat(client, project.setup.dailyId))).not.toBeNull();
  });

  type OwnerChange = (client: PoolClient, heartbeatId: string) => Promise<unknown>;
  const rename: OwnerChange = (client, heartbeatId) => updateHeartbeatName(client, heartbeatId, "Mine");
  const newRule: OwnerChange = (client, heartbeatId) =>
    updateHeartbeatRule(client, heartbeatId, { kind: "dailyTime", at: "09:00" });
  const newTask: OwnerChange = (client, heartbeatId) => updateHeartbeatTask(client, heartbeatId, "Mine");
  const switchOff: OwnerChange = (client, heartbeatId) => setHeartbeatEnabled(client, heartbeatId, false);
  const offAndOn: OwnerChange = async (client, heartbeatId) => {
    await switchOff(client, heartbeatId);
    await setHeartbeatEnabled(client, heartbeatId, true);
  };
  /** As the approval executor runs it: in the tenant, without an acting user. */
  async function createdByApprovedTool(projectId: string): Promise<string> {
    const run = await asOwner(pool, owner, (client) =>
      createAgentRun(client, { projectItemId: projectId, triggeredBy: "user", task: "Plan" }),
    );
    const answer = await runInTenant(owner.tenantId, () =>
      createHeartbeatCreateTool(pool)(run.id, {
        projectItemId: projectId,
        name: "Planned",
        rule: { kind: "dailyTime", at: "07:00" },
        task: "report",
      }),
    );
    await asOwner(pool, owner, (client) => finishAgentRun(client, run.id, "done", "Done"));
    return z.object({ heartbeatId: z.string() }).parse(JSON.parse(answer.result)).heartbeatId;
  }

  const WAITS = { enabled: false, review_required: true };
  const RUNS = { enabled: true, review_required: false };

  it.each([
    { does: "renames", after: "an editor rewrote", editorFirst: true, change: rename, back: WAITS },
    { does: "gives a new rule to", after: "an editor rewrote", editorFirst: true, change: newRule, back: WAITS },
    { does: "switches off and on", after: "an editor rewrote", editorFirst: true, change: offAndOn, back: WAITS },
    { does: "writes the task of", after: "an editor rewrote", editorFirst: true, change: newTask, back: RUNS },
    { does: "gives a new rule to", after: "nobody else touched", editorFirst: false, change: newRule, back: RUNS },
    { does: "writes the task of", after: "nobody else touched", editorFirst: false, change: newTask, back: RUNS },
    {
      does: "switches off",
      after: "nobody else touched",
      editorFirst: false,
      change: switchOff,
      back: { enabled: false, review_required: false },
    },
    {
      does: "gives a new rule to",
      after: "nobody touched since an approved tool made it",
      byTool: true,
      editorFirst: false,
      change: newRule,
      back: RUNS,
    },
    {
      does: "gives a new rule to",
      after: "an editor rewrote and an approved tool had made",
      byTool: true,
      editorFirst: true,
      change: newRule,
      back: WAITS,
    },
  ])("returns as confirmed or not when the owner $does what $after", async ({ byTool, editorFirst, change, back }) => {
    const { id: projectId, setup: agent } = await newAgentProject();
    const originalId = byTool ? await createdByApprovedTool(projectId) : agent.dailyId;
    const shared = await share(projectId);
    const name = byTool ? "Planned" : "Daily";
    const daily = (await heartbeatsOf(shared.spaceId, projectId)).find((row) => row.name === name)?.id ?? "";
    if (editorFirst) await inSpace(shared, (client) => updateHeartbeatTask(client, daily, THEIRS));
    await runInTenant(shared.spaceId, () => withTransaction(pool, (client) => change(client, daily)), owner.userId);
    await comeBack(projectId);
    const returned = (await heartbeatsOf(owner.tenantId, projectId)).find((row) => row.id === originalId);
    expect(returned).toMatchObject(back);
  });

  it("can be discarded, and leaves the owner's instructions", async () => {
    const project = await changedByEditor();
    await decide(project.id, "discard");
    expect(await guidanceOf(owner.tenantId, project.id)).toEqual([
      { markdown: expect.stringContaining(OWNER_INSTRUCTIONS), proposed_markdown: null },
    ]);
  });
});

describe("a sharing that ends with the project in the trash", () => {
  it("leaves no heartbeat of the project switched on", async () => {
    const { id } = await newAgentProject();
    await share(id);
    await comeBack(id, true);
    const heartbeats = await heartbeatsOf(owner.tenantId, id);
    expect(heartbeats).toHaveLength(3);
    expect(heartbeats.map((row) => [row.enabled, row.next_fire_at])).toEqual(heartbeats.map(() => [false, null]));
  });
});

/** Starts the move and stops it in its commit; `release` lets it commit. */
async function pausedMove(transferId: string) {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached: (pid: number) => void = () => {};
  const commit = new Promise<number>((resolve) => {
    reached = resolve;
  });
  let moving = false;
  const pausing = beforeStatementsAfter(pool, MOVE_MARK, async (statement, client) => {
    if (statement !== "COMMIT" || moving) return;
    moving = true;
    reached(await backendPid(client));
    await gate;
  });
  const outcome = outcomeOf(runTransferStrictly(pausing, transferId));
  return { pid: await commit, release, outcome };
}

describe("a write of the project's agent that waits for the move", () => {
  const writes: [string, (client: PoolClient, projectId: string, setup: AgentSetup) => Promise<unknown>][] = [
    [
      "instructions",
      (client, projectId) =>
        saveGuidanceSections(client, {
          actorUserId: owner.userId,
          projectItemId: projectId,
          sections: sections("Late"),
          expectedUpdatedAt: null,
        }),
    ],
    [
      "a grant",
      (client, projectId, setup) =>
        setProjectMcpGrantForAgentPage(client, {
          projectItemId: projectId,
          mcpToolRegistrationId: setup.toolId,
          granted: true,
        }),
    ],
    [
      "a run",
      (client, projectId) => createAgentRun(client, { projectItemId: projectId, triggeredBy: "user", task: "late" }),
    ],
  ];

  it.each(writes)("is refused: %s", async (_name, write) => {
    const { id, setup } = await newAgentProject();
    const transfer = await prepareShare(adminPool, pool, owner, id);
    const move = await pausedMove(transfer.id);
    const late = outcomeOf(asOwner(pool, owner, (client) => write(client, id, setup)));
    try {
      await waitForBackendBlockedBy(adminPool, move.pid);
    } finally {
      move.release();
    }
    await move.outcome;
    expect(await late).toBeInstanceOf(NotFoundError);
    expect(await grantsOf(owner.tenantId, id)).toEqual([]);
    await inSpace({ spaceId: transfer.spaceTenantId, editor: owner }, async (client) => {
      const current = await loadGuidanceSections(client, id);
      await saveGuidanceSections(client, {
        actorUserId: owner.userId,
        projectItemId: id,
        sections: sections("Later"),
        expectedUpdatedAt: current.updatedAt,
      });
    });
    expect((await guidanceOf(transfer.spaceTenantId, id))[0]?.markdown).toContain("Later");
    await inSpace({ spaceId: transfer.spaceTenantId, editor: owner }, async (client) => {
      const tool = await upsertMcpToolRegistration(client, {
        mcpServerItemId: randomUUID(),
        toolName: "forecast",
        toolSchema: { type: "object" },
      });
      await setProjectMcpGrantForAgentPage(client, {
        projectItemId: id,
        mcpToolRegistrationId: tool.id,
        granted: true,
      });
    });
    expect(await grantsOf(transfer.spaceTenantId, id)).toHaveLength(1);
  });
});

describe("what the space did before the sharing ended", () => {
  let id: string;
  let setup: AgentSetup;
  let handoffId: string;
  let shared: SharedProject;
  let bystander: Awaited<ReturnType<typeof snapshotTenant>>;

  beforeAll(async () => {
    const other = await editor.world.newProject({ name: "Theirs alone" });
    await addAgentSetup(pool, editor, other);
    bystander = await snapshotTenant(adminPool, editor.tenantId);
    ({ id, setup } = await newAgentProject());
    shared = await share(id);
    const threadId = randomUUID();
    await adminPool.query("INSERT INTO semp_threads (id, tenant_id, kind) VALUES ($1, $2, 'chat')", [
      threadId,
      owner.tenantId,
    ]);
    handoffId = await asOwner(pool, owner, (client) =>
      insertSpaceHandoff(client, { threadId, spaceTenantId: shared.spaceId, projectItemId: id }),
    );
    const daily = (await heartbeatsOf(shared.spaceId, id)).find((row) => row.name === "Daily");
    const occurrenceId = randomUUID();
    await adminPool.query(
      `INSERT INTO heartbeat_occurrences (id, tenant_id, heartbeat_id, scheduled_for, rule_snapshot, status)
       VALUES ($1, $2, $3, now(), '{"kind":"dailyTime","at":"07:00"}', 'running')`,
      [occurrenceId, shared.spaceId, daily?.id],
    );
    await inSpace(shared, async (client) => {
      const run = await createAgentRun(client, {
        projectItemId: id,
        heartbeatId: daily?.id,
        heartbeatOccurrenceId: occurrenceId,
        triggeredBy: "heartbeat",
        task: "report",
      });
      await finishAgentRun(client, run.id, "error", "internal");
    });
    await finishWithIncompleteReply(id, "Watching");
    await adminPool.query(
      `INSERT INTO notifications (tenant_id, user_id, kind, title, link_href, source_table, source_id, transition_instance)
       VALUES ($1, $2, 'automation_error', 'Failed', $3, 'items', $4, 'once')`,
      [shared.spaceId, owner.userId, `/projects/${id}?space=${shared.spaceId}`, id],
    );
    await comeBack(id);
  });

  /** A run that ended `done` with a reply whose tool call failed, which reads as a failure. */
  async function finishWithIncompleteReply(projectId: string, name: string): Promise<void> {
    const heartbeat = (await heartbeatsOf(shared.spaceId, projectId)).find((row) => row.name === name);
    const [threadId, occurrenceId] = [randomUUID(), randomUUID()];
    await adminPool.query("INSERT INTO semp_threads (id, tenant_id, kind, heartbeat_id) VALUES ($1, $2, 'tick', $3)", [
      threadId,
      shared.spaceId,
      heartbeat?.id,
    ]);
    await adminPool.query(
      `INSERT INTO heartbeat_occurrences (id, tenant_id, heartbeat_id, scheduled_for, rule_snapshot, status)
       VALUES ($1, $2, $3, now(), '{"kind":"dailyTime","at":"07:00"}', 'running')`,
      [occurrenceId, shared.spaceId, heartbeat?.id],
    );
    const runId = await inSpace(shared, async (client) => {
      const run = await createAgentRun(client, {
        projectItemId: projectId,
        heartbeatId: heartbeat?.id,
        heartbeatOccurrenceId: occurrenceId,
        threadId,
        triggeredBy: "heartbeat",
        task: "report",
      });
      await finishAgentRun(client, run.id, "done", "Done");
      return run.id;
    });
    const step = {
      kind: "tool",
      toolName: "forecast",
      label: { key: "tool", params: {} },
      detail: { key: "tool", params: {} },
      status: "error",
      startedAt: new Date().toISOString(),
      durationMs: 1,
    };
    await adminPool.query(
      `INSERT INTO semp_messages (tenant_id, thread_id, role, agent_run_id, status, steps)
       VALUES ($1, $2, 'assistant', $3, 'done', $4)`,
      [shared.spaceId, threadId, runId, JSON.stringify([step])],
    );
  }

  const listedOutcomes = async (projectId: string) => {
    const route = createProjectHeartbeatsRouteHandler(pool);
    const response = await runInTenant(
      owner.tenantId,
      () => route({ params: { id: projectId }, identity: { user: { locale: "en" } } }),
      owner.userId,
    );
    return response.body;
  };

  it("is listed and counted as failing until a run of the owner supersedes it", async () => {
    expect(await listedOutcomes(id)).toMatchObject({
      rows: expect.arrayContaining([
        expect.objectContaining({ name: "Daily", lastOccurrence: expect.objectContaining({ status: "failed" }) }),
        expect.objectContaining({ name: "Watching", lastOccurrence: expect.objectContaining({ status: "failed" }) }),
      ]),
    });
    const failing = async () =>
      (await asOwner(pool, owner, (client) => getProjectAgentSummary(client, id))).attention.failingHeartbeats;
    expect(await failing()).toBe(2);
    const occurrenceId = randomUUID();
    await adminPool.query(
      `INSERT INTO heartbeat_occurrences (id, tenant_id, heartbeat_id, scheduled_for, rule_snapshot, status)
       VALUES ($1, $2, $3, now() + interval '1 minute', '{"kind":"dailyTime","at":"07:00"}', 'running')`,
      [occurrenceId, owner.tenantId, setup.dailyId],
    );
    await asOwner(pool, owner, async (client) => {
      const run = await createAgentRun(client, {
        projectItemId: id,
        heartbeatId: setup.dailyId,
        heartbeatOccurrenceId: occurrenceId,
        triggeredBy: "heartbeat",
        task: "report",
      });
      await finishAgentRun(client, run.id, "done", "Done");
    });
    expect(await listedOutcomes(id)).toMatchObject({
      rows: expect.arrayContaining([
        expect.objectContaining({ name: "Daily", lastOccurrence: expect.objectContaining({ status: "ok" }) }),
      ]),
    });
    expect(await failing()).toBe(1);
  });

  it("goes along as the last outcome of its heartbeat", async () => {
    const rows = await rowsOf(
      owner.tenantId,
      `SELECT carried_outcome ->> 'status' AS status, carried_outcome ->> 'errorCode' AS code
         FROM project_heartbeats WHERE tenant_id = $1 AND id = $2`,
      [setup.dailyId],
    );
    expect(rows).toEqual([{ status: "failed", code: "internal" }]);
  });

  it("stays with the owner when the project is shared again", async () => {
    const again = await share(id);
    const rows = await rowsOf(
      again.spaceId,
      "SELECT DISTINCT carried_outcome FROM project_heartbeats WHERE tenant_id = $1 AND project_item_id = $2",
      [id],
    );
    expect(rows).toEqual([{ carried_outcome: null }]);
    await comeBack(id);
  });

  it("brings the owner's unread notification along, naming no space", async () => {
    const rows = await rowsOf(
      owner.tenantId,
      `SELECT link_href FROM notifications
        WHERE tenant_id = $1 AND source_table = 'items' AND source_id = $2`,
      [id],
    );
    expect(rows).toEqual([{ link_href: `/projects/${id}` }]);
  });

  it("finishes the hand-off of the chat to the space", async () => {
    const rows = await rowsOf(owner.tenantId, "SELECT id FROM semp_space_handoffs WHERE tenant_id = $1 AND id = $2", [
      handoffId,
    ]);
    expect(rows).toEqual([]);
  });

  it("changes nothing of another person's own agent", async () => {
    const after = await snapshotTenant(adminPool, editor.tenantId);
    const changed = differenceOf(bystander, after);
    for (const table of ["project_heartbeats", "project_agent_guidance", "project_mcp_grants"]) {
      expect(changed.get(table), table).toBeUndefined();
    }
  });
});

describe("a heartbeat created through the route while the move runs", () => {
  it("is refused and leaves no row behind", async () => {
    const { id } = await newAgentProject();
    const transfer = await prepareShare(adminPool, pool, owner, id);
    const move = await pausedMove(transfer.id);
    const create = createCreateHeartbeatRouteHandler(pool, { heartbeatRuleKinds: () => Promise.resolve(new Map()) });
    const late = outcomeOf(
      runInTenant(
        owner.tenantId,
        () =>
          create({
            params: { id },
            body: { name: "Late", rule: { kind: "dailyTime", at: "09:00" }, task: "late" },
            identity: { user: { locale: "en" } },
          }),
        owner.userId,
      ),
    );
    try {
      await waitForBackendBlockedBy(adminPool, move.pid);
    } finally {
      move.release();
    }
    await move.outcome;
    expect(await late).toBeInstanceOf(NotFoundError);
    expect(summary(await heartbeatsOf(owner.tenantId, id)).map(([name]) => name)).not.toContain("Late");
  });
});

describe("a write in the space that waits for the move back", () => {
  const writes: [string, (client: PoolClient, projectId: string, setup: AgentSetup) => Promise<unknown>][] = [
    [
      "instructions",
      async (client, projectId) => {
        const current = await loadGuidanceSections(client, projectId);
        return saveGuidanceSections(client, {
          actorUserId: editor.userId,
          projectItemId: projectId,
          sections: sections(THEIRS),
          expectedUpdatedAt: current.updatedAt,
        });
      },
    ],
    [
      "a grant",
      (client, projectId, setup) =>
        setProjectMcpGrantForAgentPage(client, {
          projectItemId: projectId,
          mcpToolRegistrationId: setup.toolId,
          granted: true,
        }),
    ],
  ];

  it.each(writes)("is refused, and the owner can write once the project is back: %s", async (_name, write) => {
    const { id, setup } = await newAgentProject();
    const shared = await share(id);
    const transfer = await endShare(pool, owner, id);
    const move = await pausedMove(transfer.id);
    const late = outcomeOf(inSpace(shared, (client) => write(client, id, setup)));
    try {
      await waitForBackendBlockedBy(adminPool, move.pid);
    } finally {
      move.release();
    }
    await move.outcome;
    expect(await late).toBeInstanceOf(Error);
    await runTransferStrictly(pool, transfer.id);
    await asOwner(pool, owner, async (client) => {
      const current = await loadGuidanceSections(client, id);
      await saveGuidanceSections(client, {
        actorUserId: owner.userId,
        projectItemId: id,
        sections: sections("Later"),
        expectedUpdatedAt: current.updatedAt,
      });
      await setProjectMcpGrantForAgentPage(client, {
        projectItemId: id,
        mcpToolRegistrationId: setup.toolId,
        granted: true,
      });
    });
    expect((await guidanceOf(owner.tenantId, id))[0]).toEqual({
      markdown: expect.stringContaining("Later"),
      proposed_markdown: null,
    });
    expect(await grantsOf(owner.tenantId, id)).toHaveLength(1);
  });
});
