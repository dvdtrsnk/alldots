import { request as httpRequest, type IncomingMessage, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";

interface HeldRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  json: unknown;
}

interface HeldAnswer {
  status: number;
  body: unknown;
}

/**
 * Sends a request without the last byte of its body, runs `whileHeld` once the server reads the body, then sends the
 * last byte and answers what came back. A route that checks its caller before it reads the body has passed that check
 * when `whileHeld` runs, and its handler has not started. The caller sends no other request to `server` until
 * `whileHeld` runs.
 */
async function answerAfterHolding(
  server: Server,
  held: HeldRequest,
  whileHeld: () => Promise<void>,
): Promise<HeldAnswer> {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
  const payload = JSON.stringify(held.json);
  const arrived = new Promise<IncomingMessage>((resolve) => {
    server.prependOnceListener("request", (incoming: IncomingMessage) => resolve(incoming));
  });
  let answered = false;
  const outgoing = httpRequest({
    host: "127.0.0.1",
    port: address.port,
    path: held.path,
    method: held.method,
    headers: {
      ...held.headers,
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(payload)),
    },
  });
  const answer = new Promise<HeldAnswer>((resolve, reject) => {
    outgoing.on("error", reject);
    outgoing.on("response", (response) => {
      answered = true;
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => {
        try {
          const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          resolve({ status: response.statusCode ?? 0, body });
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });
  });
  const hold = async (): Promise<void> => {
    outgoing.write(payload.slice(0, -1));
    const incoming = await arrived;
    await vi.waitFor(
      () => {
        if (!answered && incoming.listenerCount("data") + incoming.listenerCount("readable") === 0) {
          throw new Error("The server does not read the body yet");
        }
      },
      { timeout: 10_000, interval: 5 },
    );
    expect(answered, "the request was answered before its body was complete").toBe(false);
    await whileHeld();
    outgoing.end(payload.slice(-1));
  };
  try {
    const [settled] = await Promise.all([answer, hold()]);
    return settled;
  } finally {
    outgoing.destroy();
  }
}

/** One write request of a space's member, sent while its body is held open. */
export interface HeldWrite {
  method: string;
  /** The inner path without its `/api`, for example `/trash/restore`. */
  path: string;
  json: unknown;
  /** What the write would change, as it is stored. */
  stored: () => Promise<unknown>;
}

export interface HeldWriteCase {
  title: string;
  /** The status the write answers a member who may write. */
  status: number;
  arrange: () => Promise<HeldWrite>;
}

interface HeldWriteCaller {
  userId: string;
  headers: Record<string, string>;
}

interface HeldWriteSpace {
  server: Server;
  spaceId: string;
  owner: HeldWriteCaller;
  editor: HeldWriteCaller;
}

/**
 * Registers, for each write: the editor whom the owner makes a viewer while the request is held is refused and nothing
 * changes, and the owner and an editor whose role stays succeed. `current` is read when a test runs.
 */
export function describeWritesHeldThroughDemotion(
  current: () => HeldWriteSpace,
  cases: readonly HeldWriteCase[],
): void {
  describe("a write whose member's role changes while its body is still open", () => {
    async function setEditorRole(role: "editor" | "viewer"): Promise<void> {
      const { server, spaceId, owner, editor } = current();
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
      const url = `http://127.0.0.1:${address.port}/api/spaces/${spaceId}/members/${editor.userId}`;
      const response = await fetch(url, {
        method: "PATCH",
        headers: { ...owner.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      });
      expect(response.status).toBe(200);
    }

    function hold(who: "owner" | "editor", write: HeldWrite, whileHeld: () => Promise<void>): Promise<HeldAnswer> {
      const space = current();
      const path = `/api/spaces/${space.spaceId}/api${write.path}`;
      const { method, json } = write;
      return answerAfterHolding(space.server, { method, path, headers: space[who].headers, json }, whileHeld);
    }

    afterEach(async () => setEditorRole("editor"));

    it.each(cases)("$title: is refused with 403 space_read_only once the member is a viewer", async ({ arrange }) => {
      const write = await arrange();
      const before = await write.stored();

      const answer = await hold("editor", write, () => setEditorRole("viewer"));

      expect(answer).toEqual({ status: 403, body: { error: { code: "space_read_only" } } });
      expect(await write.stored()).toEqual(before);
    });

    it.each(cases.flatMap((entry) => (["owner", "editor"] as const).map((who) => ({ ...entry, who }))))(
      "$title: succeeds for the $who, whose role stays",
      async ({ arrange, status, who }) => {
        const write = await arrange();
        const before = await write.stored();

        const answer = await hold(who, write, () => Promise.resolve());

        expect(answer.status).toBe(status);
        expect(await write.stored()).not.toEqual(before);
      },
    );
  });
}
