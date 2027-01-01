import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { runAsSystem } from "@alldots/shared";
import { createPool } from "../db/pool.js";
import { MAX_PREPARED_PER_CONNECTION, MIN_PREPARED_LENGTH } from "../db/planReuse.js";

let pool: Pool;

/** `text` with a comment that makes it long enough to be prepared; `mark` makes it another statement. */
const long = (text: string, mark = ""): string => `${text} /* ${mark}${"x".repeat(MIN_PREPARED_LENGTH)} */`;

/** Runs `use` on a connection that has prepared nothing, and discards it. */
async function onFreshConnection(use: (client: PoolClient) => Promise<void>): Promise<void> {
  await runAsSystem("test", async () => {
    const client = await pool.connect();
    try {
      await use(client);
    } finally {
      client.release(true);
    }
  });
}

async function preparedCount(client: PoolClient): Promise<number> {
  const { rows } = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM pg_prepared_statements");
  return rows[0]?.count ?? -1;
}

describe("reuse of the plans of a connection", () => {
  beforeAll(() => {
    if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL is not set");
    pool = createPool(process.env.TEST_DATABASE_URL);
  });

  afterAll(() => pool.end());

  it("prepares a long read once and answers each call with its own values", async () => {
    await onFreshConnection(async (client) => {
      const text = long("SELECT $1::int + 1 AS n");
      for (const value of [1, 5, 9]) {
        expect((await client.query<{ n: number }>(text, [value])).rows).toEqual([{ n: value + 1 }]);
      }
      expect(await preparedCount(client)).toBe(1);
      expect((await client.query<{ n: number }>(long("WITH a AS (SELECT 1 AS n) SELECT n FROM a"))).rows).toEqual([
        { n: 1 },
      ]);
      expect(await preparedCount(client)).toBe(2);
    });
  });

  it("answers a caller that passes a callback", async () => {
    await onFreshConnection(async (client) => {
      const n = await new Promise((resolve, reject) => {
        client.query<{ n: number }>(long("SELECT $1::int AS n"), [3], (error, result) => {
          if (error) reject(error);
          else resolve(result.rows[0]?.n);
        });
      });
      expect(n).toBe(3);
      expect(await preparedCount(client)).toBe(1);
    });
  });

  it.each([
    ["a short read", "SELECT 1"],
    ["a long text of several statements", `${long("SELECT 1")}; SELECT 2`],
    ["a long write", long("CREATE TEMPORARY TABLE plan_reuse_probe (id int)")],
  ])("runs %s without preparing it", async (_label, text) => {
    await onFreshConnection(async (client) => {
      await client.query(text);
      expect(await preparedCount(client)).toBe(0);
    });
  });

  it("goes on answering after a failed statement of the same text", async () => {
    await onFreshConnection(async (client) => {
      const text = long("SELECT 1 / $1::int AS n");
      await expect(client.query(text, [0])).rejects.toMatchObject({ code: "22012" });
      expect((await client.query<{ n: number }>(text, [1])).rows).toEqual([{ n: 1 }]);
    });
  });

  it("prepares no more statements than a connection may keep, and still runs the others", async () => {
    await onFreshConnection(async (client) => {
      for (let index = 0; index < MAX_PREPARED_PER_CONNECTION + 5; index += 1) {
        const { rows } = await client.query<{ n: number }>(long("SELECT $1::int AS n", `${index} `), [index]);
        expect(rows).toEqual([{ n: index }]);
      }
      expect(await preparedCount(client)).toBe(MAX_PREPARED_PER_CONNECTION);
    });
  });
});
