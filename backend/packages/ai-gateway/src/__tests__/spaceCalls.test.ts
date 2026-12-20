import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import {
  createUser,
  ForbiddenError,
  notifyInvalidation,
  recordTokenGatewayCall,
  setInvalidationHook,
  setInvalidationPublisher,
  transferSpaceOwnership,
  type InvalidationEvent,
} from "@alldots/data";
import {
  createRuntimeRolePool,
  createTestSpace,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setTenantAiBudget,
} from "@alldots/data/testSupport";
import { currentTenantScope, runAsSystem, runInTenant } from "@alldots/shared";
import { BudgetExceededError, complete, reserveAudioStreamChunk, transcribe } from "../gateway.js";
import type { GatewayCallContext } from "../types.js";

/**
 * A call made in a space is accounted in the personal tenant of the space's active owner: its budget check, its
 * `ai_gateway_calls` row and the refusal announcement all belong to that tenant. Calls run on the gateway's own
 * `alldots_side` role, which cannot read `tenant_memberships`.
 */

const GLOBAL_CAPS = { dailyCapUsd: 1_000_000, monthlyCapUsd: 10_000_000 };

let admin: Pool;
let side: Pool;
let data: Pool;
let announced: { tenantId: string | null; event: InvalidationEvent }[];

beforeAll(async () => {
  admin = getTestPool();
  side = await createRuntimeRolePool(admin, "alldots_side");
  data = await createRuntimeRolePool(admin, "alldots_data");
});

beforeEach(async () => {
  await resetDatabase(admin);
  announced = [];
  setInvalidationHook((event) => {
    const scope = currentTenantScope();
    announced.push({ tenantId: scope?.kind === "tenant" ? scope.tenantId : null, event });
  });
});

afterEach(() => {
  setInvalidationHook(() => {});
  setInvalidationPublisher(async (event) => notifyInvalidation(event));
});

afterAll(async () => {
  const results = await Promise.allSettled([side?.end(), data?.end(), admin?.end()]);
  const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
  if (errors.length) throw new AggregateError(errors, "Space call test pool cleanup failed", { cause: errors[0] });
});

interface Owner {
  userId: string;
  tenantId: string;
}

/** A user of their own personal tenant, with the given caps and no other state. */
async function ownerWithBudget(caps: { dailyCapUsd?: number | null } = {}): Promise<Owner> {
  const tenantId = await createTestTenant(admin);
  const user = await createUser(admin, { email: `${randomUUID()}@example.test`, passwordHash: "unused", tenantId });
  await setTenantAiBudget(admin, tenantId, caps);
  return { userId: user.id, tenantId };
}

/** A space owned by a user with the given caps; the space itself has no budget row. */
async function spaceOf(owner: Owner): Promise<string> {
  return (await createTestSpace(admin, { ownerUserId: owner.userId })).tenantId;
}

function ctx(overrides: Partial<GatewayCallContext> = {}): GatewayCallContext {
  return {
    provider: "anthropic",
    model: "space-call-test",
    estimatedCostUsd: 0.01,
    globalCaps: GLOBAL_CAPS,
    ...overrides,
  };
}

function tokenCallIn(tenantId: string, costUsd = 0.01): Promise<unknown> {
  return runInTenant(tenantId, () =>
    complete(side, ctx({ estimatedCostUsd: costUsd }), async () => ({ inputTokens: 1, outputTokens: 1, costUsd })),
  );
}

interface CallRow {
  tenant_id: string;
  status: string;
  cost_usd: string;
  input_tokens: number | null;
  audio_seconds: string | null;
  agent_run_id: string | null;
  semp_message_id: string | null;
  project_item_id: string | null;
}

async function callRows(): Promise<CallRow[]> {
  const { rows } = await admin.query<CallRow>(
    `SELECT tenant_id, status, cost_usd, input_tokens, audio_seconds, agent_run_id, semp_message_id, project_item_id
     FROM ai_gateway_calls ORDER BY id`,
  );
  return rows;
}

async function refusalOf(call: Promise<unknown>): Promise<unknown> {
  const err: unknown = await call.then(
    () => null,
    (e: unknown) => e,
  );
  if (err === null) throw new Error("expected the call to be refused");
  return err;
}

async function expectBudgetRefusal(call: Promise<unknown>): Promise<void> {
  const err = await refusalOf(call);
  expect(err).toBeInstanceOf(BudgetExceededError);
  expect(err instanceof Error && err.message).toBe("AI budget exceeded");
}

const announcedFor = (tenantId: string): InvalidationEvent[] =>
  announced.filter((entry) => entry.tenantId === tenantId).map((entry) => entry.event);

describe("every reservation path charges a space's call to its owner", () => {
  type Path = (tenantId: string, fails: boolean) => Promise<unknown>;

  const PATHS: [string, Path][] = [
    [
      "a token call",
      (tenantId, fails) =>
        runInTenant(tenantId, () =>
          complete(
            side,
            ctx({ agentRunId: randomUUID(), sempMessageId: randomUUID(), projectItemId: randomUUID() }),
            async () => {
              if (fails) throw new Error("provider down");
              return { inputTokens: 10, outputTokens: 5, costUsd: 0.02 };
            },
          ),
        ),
    ],
    [
      "an audio call",
      (tenantId, fails) =>
        runInTenant(tenantId, () =>
          transcribe(side, ctx({ provider: "deepinfra" }), async () => {
            if (fails) throw new Error("provider down");
            return { audioSeconds: 30, costUsd: 0.02 };
          }),
        ),
    ],
    [
      "an audio stream chunk",
      async (tenantId, fails) => {
        const chunk = await runInTenant(tenantId, () => reserveAudioStreamChunk(side, ctx({ provider: "deepinfra" })));
        await runInTenant(tenantId, () => (fails ? chunk.fail() : chunk.settle(30, 0.02)));
      },
    ],
  ];

  it.each(PATHS)("%s settles as one row of the owner's personal tenant and none of the space", async (_name, path) => {
    const owner = await ownerWithBudget();
    const spaceId = await spaceOf(owner);

    await path(spaceId, false);

    const rows = await callRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenant_id: owner.tenantId,
      status: "settled",
      cost_usd: "0.02",
      agent_run_id: null,
      semp_message_id: null,
      project_item_id: null,
    });
  });

  it.each(PATHS)("%s that fails is marked failed in the owner's personal tenant", async (_name, path) => {
    const owner = await ownerWithBudget();
    const spaceId = await spaceOf(owner);

    await path(spaceId, true).catch(() => undefined);

    const rows = await callRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tenant_id: owner.tenantId, status: "failed", cost_usd: "0" });
  });

  it("keeps the personal tenant's own call in its own tenant", async () => {
    const owner = await ownerWithBudget();

    await tokenCallIn(owner.tenantId);

    expect(await callRows()).toMatchObject([{ tenant_id: owner.tenantId, status: "settled" }]);
  });
});

describe("the owner's caps cover the personal tenant and its spaces together", () => {
  it("refuses the next call from either once their calls together reach the daily cap, and announces to the owner", async () => {
    const owner = await ownerWithBudget({ dailyCapUsd: 0.05 });
    const spaceId = await spaceOf(owner);
    await runInTenant(owner.tenantId, () =>
      recordTokenGatewayCall(side, {
        provider: "anthropic",
        model: "space-call-test",
        inputTokens: 1,
        outputTokens: 1,
        costUsd: 0.03,
      }),
    );
    await tokenCallIn(spaceId, 0.02);
    const before = await callRows();

    await expectBudgetRefusal(tokenCallIn(spaceId));
    await expectBudgetRefusal(tokenCallIn(owner.tenantId));

    expect(await callRows()).toHaveLength(before.length);
    expect(announcedFor(owner.tenantId)).toEqual([{ scope: "sempStatus" }]);
    expect(announcedFor(spaceId)).toEqual([]);
  });

  it("refuses a space's call and announces to the owner when the owner has no budget row", async () => {
    const owner = await ownerWithBudget();
    await admin.query("DELETE FROM tenant_ai_budgets WHERE tenant_id = $1", [owner.tenantId]);
    const spaceId = await spaceOf(owner);

    await expectBudgetRefusal(tokenCallIn(spaceId));

    expect(await callRows()).toEqual([]);
    expect(announcedFor(owner.tenantId)).toEqual([{ scope: "sempStatus" }]);
  });

  it("admits a space's call while the owner is below the cap", async () => {
    const owner = await ownerWithBudget({ dailyCapUsd: 1 });
    const spaceId = await spaceOf(owner);

    await tokenCallIn(spaceId);

    expect(await callRows()).toHaveLength(1);
    expect(announced).toEqual([]);
  });
});

describe("the payer at the time of the reservation", () => {
  async function transferTo(spaceId: string, from: Owner, to: Owner): Promise<void> {
    // The membership is the state a second member joining leaves; `transferSpaceOwnership` is the production write.
    await admin.query(
      "INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, 'editor', 'active')",
      [spaceId, to.userId],
    );
    await runAsSystem("test", () =>
      transferSpaceOwnership(data, { spaceId, actorUserId: from.userId, newOwnerUserId: to.userId }),
    );
  }

  it("charges the new owner's personal tenant after the ownership moved", async () => {
    const previous = await ownerWithBudget();
    const next = await ownerWithBudget();
    const spaceId = await spaceOf(previous);
    await tokenCallIn(spaceId);

    await transferTo(spaceId, previous, next);
    await tokenCallIn(spaceId);

    expect((await callRows()).map((row) => row.tenant_id)).toEqual([previous.tenantId, next.tenantId]);
  });

  it("leaves a call reserved before the transfer with the previous owner, also when it settles after", async () => {
    const previous = await ownerWithBudget();
    const next = await ownerWithBudget();
    const spaceId = await spaceOf(previous);
    const chunk = await runInTenant(spaceId, () => reserveAudioStreamChunk(side, ctx({ provider: "deepinfra" })));

    await transferTo(spaceId, previous, next);
    await runInTenant(spaceId, () => chunk.settle(30, 0.02));

    expect(await callRows()).toMatchObject([{ tenant_id: previous.tenantId, status: "settled", cost_usd: "0.02" }]);
  });

  it("refuses a space whose owner is gone, without a row and without an announcement", async () => {
    const owner = await ownerWithBudget();
    const spaceId = await spaceOf(owner);
    await admin.query("UPDATE tenant_memberships SET state = 'removed' WHERE tenant_id = $1", [spaceId]);
    let invoked = false;

    await expectBudgetRefusal(
      runInTenant(spaceId, () =>
        complete(side, ctx(), async () => {
          invoked = true;
          return { inputTokens: 1, outputTokens: 1, costUsd: 0.01 };
        }),
      ),
    );

    expect(invoked).toBe(false);
    expect(await callRows()).toEqual([]);
    expect(announced).toEqual([]);
  });

  it("refuses a space whose owner's personal tenant is inactive", async () => {
    const owner = await ownerWithBudget();
    const spaceId = await spaceOf(owner);
    await admin.query("UPDATE tenants SET status = 'suspended' WHERE id = $1", [owner.tenantId]);

    const err = await refusalOf(tokenCallIn(spaceId));

    expect(err).toBeInstanceOf(ForbiddenError);
    expect(await callRows()).toEqual([]);
  });

  it("refuses an inactive space although its owner has a budget", async () => {
    const owner = await ownerWithBudget();
    const spaceId = await spaceOf(owner);
    await admin.query("UPDATE tenants SET status = 'suspended' WHERE id = $1", [spaceId]);

    const err = await refusalOf(tokenCallIn(spaceId));

    expect(err).toBeInstanceOf(ForbiddenError);
    expect(await callRows()).toEqual([]);
  });
});
