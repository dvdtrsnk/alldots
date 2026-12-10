import { randomUUID } from "node:crypto";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { getTestPool } from "@alldots/data/testSupport";
import { LocalFsBlobStorageWriter, loadFullModuleRegistry, type PasswordResetMailer } from "@alldots/data";
import { createDispatcher } from "../app.js";

const noopMailer: PasswordResetMailer = {
  async sendPasswordResetEmail() {},
};

interface Reply {
  status: number;
  body: string;
}

describe("request targets that Node's HTTP parser accepts and WHATWG URL rejects", () => {
  let pool: Pool;
  let server: Server;
  let port: number;
  const uncaught: Error[] = [];
  const recordUncaught = (error: Error): void => {
    uncaught.push(error);
  };

  beforeEach(async () => {
    pool ??= getTestPool();
    const dispatch = await createDispatcher(pool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      moduleRegistry: await loadFullModuleRegistry(),
      blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-blobs-${randomUUID()}`)),
      maxFileSizeBytes: 10 * 1024 * 1024,
    });
    server = createServer(dispatch);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    port = address.port;
    uncaught.length = 0;
    process.on("uncaughtException", recordUncaught);
  });

  afterEach(async () => {
    process.off("uncaughtException", recordUncaught);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  afterAll(async () => {
    await pool?.end();
  });

  /** Sends the target verbatim, which `fetch` would normalise away. */
  function send(method: string, path: string, headers: Record<string, string> = {}): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      });
      req.on("error", reject);
      req.end();
    });
  }

  const cases: Array<{ method: string; path: string; headers: Record<string, string> }> = [
    { method: "GET", path: "//", headers: {} },
    { method: "GET", path: "//api%2Fx", headers: {} },
    { method: "GET", path: "//[/x", headers: {} },
    { method: "GET", path: "http://x:99999/api/x", headers: {} },
    { method: "POST", path: "//api%2Fx", headers: { Origin: "https://evil.example" } },
  ];

  it.each(cases)(
    "answers $method $path with 400 validation_failed and keeps serving",
    async ({ method, path, headers }) => {
      const refused = await send(method, path, headers);

      expect(refused.status).toBe(400);
      expect(JSON.parse(refused.body)).toEqual({ error: { code: "validation_failed" } });
      const next = await send("GET", "/api/server-info");
      expect(next).toEqual({ status: 200, body: JSON.stringify({ product: "alldots" }) });
      expect(uncaught).toEqual([]);
    },
  );

  it("routes a well-formed target with a query as before", async () => {
    const reply = await send("GET", "/api/server-info?q=1");

    expect(reply).toEqual({ status: 200, body: JSON.stringify({ product: "alldots" }) });
  });
});
