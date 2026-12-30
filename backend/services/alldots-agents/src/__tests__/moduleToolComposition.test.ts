import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import {
  CORE_AGENT_RUN_ACTION_ID,
  createAlldotsTickAction,
  createAgentRun,
  createHeartbeat,
  loadFullModuleRegistry,
  moduleAgentTools,
  resolveModuleAgentToolsForRun,
  sendSempMessage,
  setAgentDatabaseGrantForProjectSettings,
  withTransaction,
  type AgentRunRow,
} from "@alldots/data";
import {
  createInboxItemWithClient,
  createRuntimeRolePool,
  getTestPool,
  resetDatabase,
} from "@alldots/data/testSupport";
import { enableAppModulesForTest } from "@alldots/data/testSupport/appModuleFixtures";
import {
  createMoveFixtureIngest,
  createMoveFixtureMailbox,
  moveFixtureThreadOf,
} from "@alldots/data/testSupport/mailThreadMoveFixtures";
import type { ShareOwner } from "@alldots/data/testSupport/projectTransferFixtures";
import { createTranscriptRecord } from "@alldots/data/testSupport/transcriptFixtures";
import type { ModuleRegistry } from "@alldots/module-registry";
import { runInTenant } from "@alldots/shared";
import {
  chat,
  createItemIn,
  databaseIdOf,
  isMarked,
  join,
  newPerson,
  projectAgentRun,
  share,
  type Call,
} from "./sharedProjectWorld.js";

/** The module tools as a session composes them, which is where a factory meets the arguments it is called with. */

const DAY = "2027-03-10";
const TITLE = "Recorded walk";
const SPOKEN = "Prune the pear tree";

let admin: Pool;
let pool: Pool;
let registry: ModuleRegistry;
/** Shares a project. */
let owner: ShareOwner;
let editor: ShareOwner;
/** Shares nothing and is in nothing shared. */
let loner: ShareOwner;
let spaceId: string;
let sharedProjectId: string;

interface Answers {
  results: string[];
  errors: boolean[];
}

async function newRecording(tenantId: string): Promise<string> {
  const databaseId = await databaseIdOf(pool, tenantId, "transcripts");
  const item = await runInTenant(tenantId, () =>
    createTranscriptRecord(pool, databaseId, {
      name: TITLE,
      segments: [{ speaker: "A", text: SPOKEN, startsAt: 0, endsAt: 2 }],
    }),
  );
  return item.id;
}

const transcriptCalls = (transcriptId: string): Call[] => [
  { name: "transcript_get", args: { transcriptId } },
  { name: "transcript_segment_get", args: { transcriptId, fromIndex: 0, toIndex: 0 } },
];

function expectRecording({ results, errors }: Answers): void {
  expect(errors).toEqual([false, false]);
  expect(results[0]).toContain(TITLE);
  expect(results[1]).toContain(SPOKEN);
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  registry = await loadFullModuleRegistry();
  // One at a time: concurrent provisioning deadlocks on the catalog locks of the seed.
  owner = await newPerson(admin, pool);
  editor = await newPerson(admin, pool);
  loner = await newPerson(admin, pool);
  // Every app module starts off, and a recording of a closed one is not there.
  for (const person of [owner, loner]) await runInTenant(person.tenantId, () => enableAppModulesForTest(pool));
  sharedProjectId = await createItemIn(pool, owner.tenantId, "projects", { name: "Orchard" });
  spaceId = await share(pool, owner, sharedProjectId);
  await join(admin, spaceId, editor.userId, "editor");
}, 300_000);

afterAll(async () => {
  await pool?.end();
  await admin?.end();
});

describe("the transcript tools of a run in the tenant of the recording", () => {
  it.each([
    ["a person without a shared project", () => loner],
    ["a person with a shared project", () => owner],
  ])("answer a personal chat of %s", async (_name, person) => {
    const transcriptId = await newRecording(person().tenantId);

    expectRecording(await chat(pool, registry, person(), transcriptCalls(transcriptId)));
  });

  it("answer the agent of a personal project", async () => {
    const projectItemId = await createItemIn(pool, loner.tenantId, "projects", { name: "Cellar" });
    const transcriptId = await newRecording(loner.tenantId);

    expectRecording(await projectAgentRun(pool, registry, { ...loner, projectItemId }, transcriptCalls(transcriptId)));
  });

  it("answer the agent of a shared project", async () => {
    const transcriptId = await newRecording(spaceId);

    expectRecording(
      await projectAgentRun(
        pool,
        registry,
        { userId: owner.userId, tenantId: spaceId, projectItemId: sharedProjectId },
        transcriptCalls(transcriptId),
      ),
    );
  });

  it("answer a member's chat about a recording of a shared project as shared text", async () => {
    const transcriptId = await newRecording(spaceId);

    const turn = await chat(pool, registry, editor, transcriptCalls(transcriptId));

    expectRecording(turn);
    expect(turn.results.map(isMarked)).toEqual([true, true]);
  });
});

/** The answer of one call of a read tool about something that is there, and what that answer names. */
type ReadCase = () => Promise<Answers & { expected: string }>;

async function ownerProjectOf(tenantId: string, moduleId: string): Promise<string> {
  const databaseId = await databaseIdOf(pool, tenantId, moduleId);
  const { rows } = await admin.query<{ owner_project_item_id: string | null }>(
    "SELECT owner_project_item_id FROM databases WHERE id = $1",
    [databaseId],
  );
  const projectItemId = rows[0]?.owner_project_item_id;
  if (!projectItemId) throw new Error(`Missing the project of ${moduleId}`);
  return projectItemId;
}

async function moduleAgentCall(moduleId: string, call: Call, expected: string) {
  const projectItemId = await ownerProjectOf(loner.tenantId, moduleId);
  return { ...(await projectAgentRun(pool, registry, { ...loner, projectItemId }, [call])), expected };
}

async function chatCall(call: Call, expected: string, threadId?: string) {
  return { ...(await chat(pool, registry, loner, [call], threadId ? { threadId } : {})), expected };
}

async function receivedMail(): Promise<{ threadId: string; subject: string }> {
  const subject = "Pear order";
  return runInTenant(loner.tenantId, async () => {
    const mailbox = await createMoveFixtureMailbox(pool, {
      name: "Mine",
      kind: "gmail",
      ownAddress: "mine@example.test",
    });
    const ingest = createMoveFixtureIngest(pool, {
      writeStream: () => Promise.reject(new Error("The message has no attachment")),
      delete: () => Promise.resolve(),
      readStream: () => {
        throw new Error("The message has no attachment");
      },
    });
    const emailId = await ingest({ id: "<pear@example.test>", day: 1, mailbox, folders: ["inbox"], subject });
    return { threadId: await moveFixtureThreadOf(pool, emailId), subject };
  });
}

async function heartbeatOfNewProject(): Promise<{ projectItemId: string; heartbeatId: string }> {
  const projectItemId = await createItemIn(pool, loner.tenantId, "projects", { name: "Greenhouse" });
  const heartbeat = await runInTenant(loner.tenantId, () =>
    withTransaction(pool, (client) =>
      createHeartbeat(client, {
        projectItemId,
        name: "Water the seedlings",
        rule: { kind: "interval", minutes: 5 },
        actionId: CORE_AGENT_RUN_ACTION_ID,
        actionConfig: { task: "work" },
      }),
    ),
  );
  return { projectItemId, heartbeatId: heartbeat.id };
}

/** A chat thread about a proposal card, made by the tick from a captured inbox item. */
async function threadAboutProposal(): Promise<{ threadId: string; proposalId: string }> {
  return runInTenant(
    loner.tenantId,
    async () => {
      const inboxDatabaseId = await databaseIdOf(pool, loner.tenantId, "inbox");
      const source = await withTransaction(pool, (client) =>
        createInboxItemWithClient(client, { inboxDatabaseId, date: DAY, time: "12:00", text: "" }),
      );
      const proposalsId = await databaseIdOf(pool, loner.tenantId, "processingProposals");
      const tick = createAlldotsTickAction(pool, () => Promise.reject(new Error("Unexpected model computation")));
      await tick(
        {
          inboxDatabaseId,
          inboxItemTypesDatabaseId: await databaseIdOf(pool, loner.tenantId, "inboxItemTypes"),
          processingProposalsDatabaseId: proposalsId,
        },
        { heartbeatId: source.id, projectItemId: await ownerProjectOf(loner.tenantId, "inbox"), itemId: source.id },
      );
      const { rows } = await admin.query<{ id: string }>(
        "SELECT id FROM items WHERE database_id = $1 AND deleted_at IS NULL",
        [proposalsId],
      );
      const proposalId = rows[0]?.id;
      if (!proposalId) throw new Error("Missing the proposal card");
      const sent = await withTransaction(pool, (client) =>
        sendSempMessage(client, {
          subject: { inboxItemId: source.id, proposalId },
          text: "Question",
          context: [],
          hasContext: false,
        }),
      );
      return { threadId: sent.threadId, proposalId };
    },
    loner.userId,
  );
}

const transcriptCase = (name: string, extra: Record<string, number>, expected: string): ReadCase => {
  return async () => {
    const transcriptId = await newRecording(loner.tenantId);
    return chatCall({ name, args: { transcriptId, ...extra } }, expected);
  };
};

/** Sleep is sensitive: the agent of its own project reads it only with a grant. */
async function grantSleep(): Promise<void> {
  const projectItemId = await ownerProjectOf(loner.tenantId, "sleepNights");
  for (const moduleId of ["sleepNights", "sleepPlans", "sleepSettings"]) {
    const databaseId = await databaseIdOf(pool, loner.tenantId, moduleId);
    await runInTenant(loner.tenantId, () =>
      withTransaction(pool, (client) =>
        setAgentDatabaseGrantForProjectSettings(client, { projectItemId, databaseId, access: "read" }),
      ),
    );
  }
}

const READ_TOOLS: Record<string, ReadCase> = {
  "transcript.get": transcriptCase("transcript_get", {}, TITLE),
  "transcript.segment.get": transcriptCase("transcript_segment_get", { fromIndex: 0, toIndex: 0 }, SPOKEN),
  "calendar.timeline": async () => {
    await createItemIn(pool, loner.tenantId, "events", { name: "Grafting", date: DAY });
    return moduleAgentCall("calendars", { name: "calendar_timeline", args: { from: DAY, to: DAY } }, "Grafting");
  },
  // A card's thread offers no module tool to its session, and the tool answers on no other thread, so the run of the
  // thread is given its composed tools here.
  "inbox.proposal.get": async () => {
    const { threadId, proposalId } = await threadAboutProposal();
    const projectItemId = await ownerProjectOf(loner.tenantId, "inbox");
    const answer = await runInTenant(
      loner.tenantId,
      async () => {
        const run = await createAgentRun(pool, { projectItemId, threadId, triggeredBy: "user", task: "Go on" });
        const tools = await resolveModuleAgentToolsForRun(pool, registry, run.id, projectItemId);
        const tool = tools.find((candidate) => candidate.name === "inbox.proposal.get");
        if (!tool) throw new Error("The run is not offered inbox.proposal.get");
        return tool.invoke({ proposalId });
      },
      loner.userId,
    );
    return { results: [answer.result], errors: [answer.error], expected: "needsClarification" };
  },
  sleepNightsGet: async () => {
    await createItemIn(pool, loner.tenantId, "sleepNights", { night: DAY, bedTime: "23:45" });
    await grantSleep();
    return moduleAgentCall("sleepNights", { name: "sleepNightsGet", args: { from: DAY, to: DAY } }, "23:45");
  },
  "mail.thread.get": async () => {
    const { threadId, subject } = await receivedMail();
    return moduleAgentCall("emails", { name: "mail_thread_get", args: { threadId } }, subject);
  },
  "mail.search": async () => {
    const { subject } = await receivedMail();
    return moduleAgentCall("emails", { name: "mail_search", args: { query: "Pear" } }, subject);
  },
  "heartbeat.list": async () => {
    const { projectItemId } = await heartbeatOfNewProject();
    const run = await projectAgentRun(pool, registry, { ...loner, projectItemId }, [
      { name: "heartbeat_list", args: {} },
    ]);
    return { ...run, expected: "Water the seedlings" };
  },
  "heartbeat.history": async () => {
    const { projectItemId, heartbeatId } = await heartbeatOfNewProject();
    const past = await runInTenant(
      loner.tenantId,
      () => createAgentRun(pool, { projectItemId, heartbeatId, triggeredBy: "heartbeat", task: "work" }),
      loner.userId,
    );
    const run = await projectAgentRun(pool, registry, { ...loner, projectItemId }, [
      { name: "heartbeat_history", args: { heartbeatId } },
    ]);
    return { ...run, expected: past.id };
  },
  "project.agentRun.get": async () => {
    const started = await chat(pool, registry, owner, [
      { name: "project_agentRun_start", args: { projectItemId: sharedProjectId, task: "Count the trees" } },
    ]);
    const turn = await chat(pool, registry, owner, [{ name: "project_agentRun_get", args: {} }], {
      threadId: started.threadId,
    });
    return { ...turn, expected: "Orchard" };
  },
};

describe("every read tool of the registry, composed for a run", () => {
  it("has a case", async () => {
    const definitions = await registry.getAgentToolDefinitions(new Set(await registry.getCapabilities()), {
      includeApprovalGated: true,
    });
    const read = definitions.filter((definition) => definition.riskClass === "read").map(({ name }) => name);

    expect(Object.keys(READ_TOOLS).sort()).toEqual(read.sort());
  });

  it.each(Object.entries(READ_TOOLS))("%s answers", async (_name, run) => {
    const { results, errors, expected } = await run();

    expect(results).toHaveLength(1);
    expect(results[0]).not.toContain("Module tool failed.");
    expect(results[0]).toContain(expected);
    expect(errors).toEqual([false]);
  });
});

/**
 * Never called: the build of the package checks that these do not compile. Each `@ts-expect-error` fails the build once
 * its line is accepted.
 */
export function refusedDeclarations(): void {
  const tool = { name: "probe", argumentSchemaExport: "probeArgsSchema", approval: "none" as const };
  const answer = () => () => Promise.resolve({ result: "", error: false });
  const carried = (_pool: Pool, _carried?: Pick<AgentRunRow, "id" | "projectItemId">) => answer();
  const limited = (_pool: Pool, _options: { maxFileSizeBytes?: number } = {}) => answer();

  // @ts-expect-error a factory whose second parameter is a carried run
  moduleAgentTools({ carried }, [{ ...tool, handlerExport: "carried" }]);
  // @ts-expect-error a factory whose second parameter is a set of options
  moduleAgentTools({ limited }, [{ ...tool, handlerExport: "limited" }]);
  // @ts-expect-error a handler that is none of the given factories
  moduleAgentTools({ answer }, [{ ...tool, handlerExport: "other" }]);
}
