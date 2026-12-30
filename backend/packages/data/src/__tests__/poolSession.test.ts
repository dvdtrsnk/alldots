import { afterAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { runAsSystem } from "@alldots/shared";
import { createPool, type CreatePoolOptions } from "../db/pool.js";

const pools: Pool[] = [];

function pool(options?: CreatePoolOptions): Pool {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set — is vitest's globalSetup wired up?");
  const created = createPool(url, options);
  pools.push(created);
  return created;
}

afterAll(async () => {
  await Promise.all(pools.map((created) => created.end()));
});

describe("createPool sessions", () => {
  it.each([
    ["a plain pool", {}],
    ["a pool with the role option", { role: "alldots_data" }],
  ] satisfies Array<[string, CreatePoolOptions]>)("run with JIT compilation off on %s", async (_label, options) => {
    const sessions = pool(options);
    const result = await runAsSystem("test", () => sessions.query<{ jit: string }>("SHOW jit"));
    expect(result.rows[0]?.jit).toBe("off");
  });

  it("report a checkout that timed out as ETIMEDOUT, which the job queue retries", async () => {
    const sessions = pool({ max: 1 });
    await runAsSystem("test", async () => {
      const held = await sessions.connect();
      try {
        await expect(sessions.connect()).rejects.toMatchObject({ code: "ETIMEDOUT" });
      } finally {
        held.release();
      }
    });
  }, 20_000);
});
