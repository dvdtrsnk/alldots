import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { runAsSystem } from "@alldots/shared";
import { createPool, withTransaction, type CreatePoolOptions } from "../db/pool.js";

const pools: Pool[] = [];

function pool(options?: CreatePoolOptions, url = process.env.TEST_DATABASE_URL): Pool {
  if (!url) throw new Error("TEST_DATABASE_URL is not set — is vitest's globalSetup wired up?");
  const created = createPool(url, options);
  pools.push(created);
  return created;
}

// Accepts connections and never answers, like a database too slow to finish the handshake.
const silentSockets: Socket[] = [];
const silentServer = createServer((socket) => silentSockets.push(socket));
let silentServerUrl = "";

beforeAll(async () => {
  silentServer.listen(0, "127.0.0.1");
  await once(silentServer, "listening");
  const address = silentServer.address();
  if (!address || typeof address === "string") throw new Error("The silent server has no port");
  silentServerUrl = `postgres://user:password@127.0.0.1:${address.port}/database`;
});

afterAll(async () => {
  await Promise.all(pools.map((created) => created.end()));
  for (const socket of silentSockets) socket.destroy();
  silentServer.close();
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

  const checkouts: Array<[string, (sessions: Pool) => Promise<unknown>]> = [
    ["connect()", (sessions) => sessions.connect()],
    [
      "connect(callback)",
      (sessions) =>
        new Promise<void>((resolve, reject) => {
          sessions.connect((error, _client, release) => {
            release();
            if (error) reject(error);
            else resolve();
          });
        }),
    ],
    ["query()", (sessions) => sessions.query("SELECT 1")],
    ["withTransaction", (sessions) => withTransaction(sessions, async () => undefined)],
  ];

  describe.each(checkouts)("report a timed-out %s as ETIMEDOUT, which the job queue retries", (_label, checkout) => {
    it("while waiting for a connection of a full pool", async () => {
      const sessions = pool({ max: 1 });
      await runAsSystem("test", async () => {
        const held = await sessions.connect();
        try {
          sessions.options.connectionTimeoutMillis = 100;
          await expect(checkout(sessions)).rejects.toMatchObject({ code: "ETIMEDOUT" });
        } finally {
          held.release();
        }
      });
    });

    it("while opening a new connection", async () => {
      const sessions = pool(undefined, silentServerUrl);
      sessions.options.connectionTimeoutMillis = 100;
      await runAsSystem("test", () => expect(checkout(sessions)).rejects.toMatchObject({ code: "ETIMEDOUT" }));
    });
  });
});
