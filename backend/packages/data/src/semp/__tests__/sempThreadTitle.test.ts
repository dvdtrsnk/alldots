import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { AiGatewayFailedError, runInTenant, type AiGatewayClientPort } from "@alldots/shared";

const warn = vi.fn();
vi.mock("@alldots/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@alldots/shared")>();
  return {
    ...actual,
    createLogger: (name: string) => (name === "semp-thread-title" ? { warn } : actual.createLogger(name)),
  };
});

const { createAgentRun } = await import("../../agentRuns/agentRunsStore.js");
const { insertAgentRunEvent } = await import("../../agentRuns/agentRunEventsStore.js");
const { createUser } = await import("../../auth/usersStore.js");
const { withTransaction } = await import("../../db/pool.js");
const { sendSempMessage } = await import("../../sempThreads/sempThreadsStore.js");
const { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } =
  await import("../../testSupport/testDb.js");
const { claimSempMessage, finishSempMessageTurn, startSempMessageTurn } = await import("../sempMessagesStore.js");
const { handleSempThreadTitle } = await import("../sempThreadTitle.js");

let admin: Pool;
let pool: Pool;
let tenant: string;

async function completedChat(): Promise<string> {
  return runInTenant(tenant, () =>
    withTransaction(pool, async (client) => {
      const turn = await sendSempMessage(client, { text: "My first question", context: [], hasContext: false });
      expect(await claimSempMessage(client, turn.threadId, turn.assistantMessageId)).toBe(true);
      const run = await createAgentRun(client, {
        triggeredBy: "user",
        unit: "session",
        task: "My first question",
        threadId: turn.threadId,
      });
      const event = await insertAgentRunEvent(client, run.id, "message", { kind: "message", text: "First answer" });
      await startSempMessageTurn(client, turn.assistantMessageId, run.id, event.id);
      expect(
        await finishSempMessageTurn(client, turn.assistantMessageId, {
          status: "done",
          text: "First answer",
          lastEventId: event.id,
        }),
      ).toBe(true);
      return turn.threadId;
    }),
  );
}

function failingGateway(error: Error): AiGatewayClientPort {
  return {
    complete: async () => {
      throw error;
    },
  };
}

describe("handleSempThreadTitle failure logging", () => {
  beforeAll(async () => {
    admin = getTestPool();
    await resetDatabase(admin);
    pool = await createRuntimeRolePool(admin, "alldots_data");
    tenant = await createTestTenant(admin);
    await createUser(admin, { tenantId: tenant, email: `${randomUUID()}@example.test`, passwordHash: "unused" });
  });

  beforeEach(() => warn.mockClear());

  afterAll(async () => {
    await pool?.end();
  });

  it.each([
    {
      name: "a gateway refusal",
      error: new AiGatewayFailedError("budget_exceeded"),
      logged: { errorName: "AiGatewayFailedError", reason: "budget_exceeded" },
    },
    {
      name: "a gateway timeout",
      error: new AiGatewayFailedError("timeout"),
      logged: { errorName: "AiGatewayFailedError", reason: "timeout" },
    },
    {
      name: "an unrelated error",
      error: new TypeError("secret user text"),
      logged: { errorName: "TypeError", reason: undefined },
    },
  ])("logs the failure class of $name without its message and leaves the title unset", async ({ error, logged }) => {
    const threadId = await completedChat();
    await runInTenant(tenant, () => handleSempThreadTitle(pool, threadId, failingGateway(error)));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith({ threadId, ...logged }, "Semp thread title generation failed");
    const { rows } = await runInTenant(tenant, () =>
      pool.query<{ title: string | null }>("SELECT title FROM semp_threads WHERE id = $1", [threadId]),
    );
    expect(rows).toEqual([{ title: null }]);
  });
});
