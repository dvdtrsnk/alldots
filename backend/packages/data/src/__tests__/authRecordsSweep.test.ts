import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { runAsSystem } from "@alldots/shared";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createTestTenant } from "../testSupport/tenantFixtures.js";
import { handleAuthRecordsSweepTask } from "../auth/authRecordsSweep.js";
import { requestEmailChange, type EmailChangeMailer } from "../auth/emailChangeActions.js";
import { getFailureStreak, recordLoginAttempt } from "../auth/loginAttemptsStore.js";
import { createPasswordResetToken } from "../auth/passwordResetStore.js";
import { createSession, markSessionReauthenticated } from "../auth/sessionsStore.js";
import { generateOpaqueToken } from "../auth/token.js";
import { createUser } from "../auth/usersStore.js";
import { withTransaction } from "../db/pool.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

let adminPool: Pool;
let dataPool: Pool;

beforeAll(async () => {
  adminPool = getTestPool();
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
});

afterAll(async () => {
  await dataPool?.end();
  await adminPool?.end();
});

beforeEach(async () => {
  await resetDatabase(adminPool);
});

function sweep(pool: Pool = dataPool) {
  return runAsSystem("authRecordsSweep.test", () => handleAuthRecordsSweepTask(pool));
}

async function createAccount(): Promise<{ userId: string; sessionId: string }> {
  const user = await createUser(adminPool, {
    email: `${randomUUID()}@example.test`,
    passwordHash: null,
    tenantId: await createTestTenant(adminPool),
    role: "member",
  });
  const session = await createSession(adminPool, {
    userId: user.id,
    tokenHash: generateOpaqueToken().tokenHash,
    platform: "web",
    expiresAt: new Date(Date.now() + DAY_MS),
  });
  return { userId: user.id, sessionId: session.id };
}

describe("authRecordsSweep password reset tokens", () => {
  it("deletes tokens expired for over a day, consumed or not, and keeps the others", async () => {
    const { userId } = await createAccount();
    const issue = async (expiresInMs: number): Promise<string> =>
      (
        await createPasswordResetToken(adminPool, {
          userId,
          tokenHash: generateOpaqueToken().tokenHash,
          expiresAt: new Date(Date.now() + expiresInMs),
        })
      ).id;
    await issue(-2 * DAY_MS);
    const expiredConsumed = await issue(-3 * DAY_MS);
    await adminPool.query("UPDATE password_reset_tokens SET consumed_at = now() WHERE id = $1", [expiredConsumed]);
    const recentlyExpired = await issue(-HOUR_MS);
    const live = await issue(30 * 60_000);

    const result = await sweep();

    expect(result).toEqual({ passwordResetTokens: 2, emailChangeTokens: 0, loginAttempts: 0 });
    const { rows } = await adminPool.query<{ id: string }>("SELECT id FROM password_reset_tokens");
    expect(rows.map((row) => row.id).sort()).toEqual([recentlyExpired, live].sort());
  });
});

describe("authRecordsSweep email change tokens", () => {
  it("deletes tokens expired for over a day, superseded or not, and keeps the others", async () => {
    const mailer: EmailChangeMailer = {
      async sendEmailChangeConfirmation() {},
      async sendEmailChangedNotice() {},
    };
    const request = async (account: { userId: string; sessionId: string }): Promise<void> => {
      await runAsSystem("authRecordsSweep.test", async () => {
        await withTransaction(adminPool, (client) =>
          markSessionReauthenticated(client, { userId: account.userId, sessionId: account.sessionId }),
        );
        await requestEmailChange(adminPool, mailer, {
          userId: account.userId,
          newEmail: `${randomUUID()}@example.test`,
          appBaseUrl: "https://app.example.test",
          sessionId: account.sessionId,
        });
      });
    };
    const stale = await createAccount();
    const fresh = await createAccount();
    // A second request supersedes the first, which stays stored as consumed.
    await request(stale);
    await request(stale);
    await request(fresh);
    // Production writes tokens valid for thirty minutes; ageing the rows stands in for waiting them out.
    await adminPool.query("UPDATE email_change_tokens SET expires_at = now() - interval '2 days' WHERE user_id = $1", [
      stale.userId,
    ]);

    const result = await sweep();

    expect(result).toEqual({ passwordResetTokens: 0, emailChangeTokens: 2, loginAttempts: 0 });
    const { rows } = await adminPool.query<{ user_id: string }>("SELECT user_id FROM email_change_tokens");
    expect(rows).toEqual([{ user_id: fresh.userId }]);
  });
});

describe("authRecordsSweep login attempts", () => {
  interface AttemptSpec {
    succeeded: boolean;
    ageDays: number;
  }

  async function seedPair(email: string, ip: string, attempts: readonly AttemptSpec[]): Promise<void> {
    for (const attempt of attempts) {
      const row = await recordLoginAttempt(adminPool, { email, ip, succeeded: attempt.succeeded });
      // Production stamps every attempt with now(); ageing the row stands in for waiting.
      await adminPool.query(
        "UPDATE login_attempts SET attempted_at = now() - make_interval(days => $2) WHERE id = $1",
        [row.id, attempt.ageDays],
      );
    }
  }

  async function attemptsOf(email: string, ip: string): Promise<number> {
    const { rows } = await adminPool.query<{ count: string }>(
      "SELECT count(*) FROM login_attempts WHERE email = $1 AND ip = $2",
      [email, ip],
    );
    return Number(rows[0]?.count);
  }

  const cases: ReadonlyArray<{ name: string; attempts: readonly AttemptSpec[]; kept: boolean }> = [
    {
      name: "a pair whose newest attempt is over 90 days old is deleted whole",
      attempts: [
        { succeeded: false, ageDays: 200 },
        { succeeded: true, ageDays: 150 },
        { succeeded: false, ageDays: 91 },
      ],
      kept: false,
    },
    {
      name: "a pair with an attempt inside 90 days keeps its old failures",
      attempts: [
        { succeeded: false, ageDays: 400 },
        { succeeded: false, ageDays: 300 },
        { succeeded: false, ageDays: 89 },
      ],
      kept: true,
    },
    {
      name: "a pair with a recent success keeps its old failures",
      attempts: [
        { succeeded: false, ageDays: 400 },
        { succeeded: true, ageDays: 1 },
      ],
      kept: true,
    },
  ];

  it.each(cases)("$name", async ({ attempts, kept }) => {
    const email = `${randomUUID()}@example.test`;
    await seedPair(email, "203.0.113.5", attempts);
    const streakBefore = await getFailureStreak(adminPool, email, "203.0.113.5");

    const result = await sweep();

    expect(result.loginAttempts).toBe(kept ? 0 : attempts.length);
    expect(await attemptsOf(email, "203.0.113.5")).toBe(kept ? attempts.length : 0);
    expect(await getFailureStreak(adminPool, email, "203.0.113.5")).toEqual(
      kept ? streakBefore : { count: 0, lastFailedAt: null },
    );
  });

  it("judges each email and IP pair on its own", async () => {
    const email = `${randomUUID()}@example.test`;
    const otherEmail = `${randomUUID()}@example.test`;
    await seedPair(email, "203.0.113.5", [{ succeeded: false, ageDays: 120 }]);
    await seedPair(email, "203.0.113.6", [{ succeeded: false, ageDays: 1 }]);
    await seedPair(otherEmail, "203.0.113.5", [{ succeeded: false, ageDays: 1 }]);

    await sweep();

    expect(await attemptsOf(email, "203.0.113.5")).toBe(0);
    expect(await attemptsOf(email, "203.0.113.6")).toBe(1);
    expect(await attemptsOf(otherEmail, "203.0.113.5")).toBe(1);
  });

  it("deletes every due row when they span several chunks", async () => {
    const rows = 1100;
    const inserts: Promise<unknown>[] = [];
    for (let i = 0; i < rows; i++) {
      inserts.push(
        recordLoginAttempt(adminPool, { email: `${randomUUID()}@example.test`, ip: "203.0.113.9", succeeded: false }),
      );
    }
    await Promise.all(inserts);
    await adminPool.query("UPDATE login_attempts SET attempted_at = now() - interval '120 days'");

    const result = await sweep();

    expect(result.loginAttempts).toBe(rows);
    const { rows: left } = await adminPool.query<{ count: string }>("SELECT count(*) FROM login_attempts");
    expect(left[0]?.count).toBe("0");
  });
});

describe("authRecordsSweep failure", () => {
  it("rejects when a chunk cannot be deleted", async () => {
    const { userId } = await createAccount();
    await createPasswordResetToken(adminPool, {
      userId,
      tokenHash: generateOpaqueToken().tokenHash,
      expiresAt: new Date(Date.now() - 2 * DAY_MS),
    });
    // `alldots_side` holds no privilege on the identity tables.
    const sidePool = await createRuntimeRolePool(adminPool, "alldots_side");
    try {
      await expect(sweep(sidePool)).rejects.toThrow(/permission denied/);
    } finally {
      await sidePool.end();
    }
    const { rows } = await adminPool.query("SELECT 1 FROM password_reset_tokens");
    expect(rows).toHaveLength(1);
  });
});
