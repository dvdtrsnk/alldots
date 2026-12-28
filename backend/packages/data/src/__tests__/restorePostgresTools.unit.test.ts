import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RestorePostgresTools } from "../tenancy/restorePostgresTools.js";

const CONTAINER = "c".repeat(64);
const EXEC = "e".repeat(64);
const DATABASE = `alldots_restore_${"a".repeat(32)}`;
const SELECTION = "1; 2 3 TABLE DATA public tenant_keys postgres";
const START_DEADLINE_MS = 10_000;

type ExecState = (response: ServerResponse) => void;

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

/** A Docker daemon whose exec is created but never starts: the start request is refused with 409. */
function fakeDocker(inspectExec: ExecState, onInspect: () => void): Server {
  return createServer((request: IncomingMessage, response: ServerResponse) => {
    const { method, url } = request;
    request.resume();
    if (method === "GET" && url === "/version")
      return sendJson(response, 200, { ApiVersion: "1.45", MinAPIVersion: "1.24" });
    if (method === "GET" && url === `/v1.45/containers/${CONTAINER}/json`)
      return sendJson(response, 200, { Id: CONTAINER });
    if (method === "POST" && url === `/v1.45/containers/${CONTAINER}/exec`)
      return sendJson(response, 201, { Id: EXEC });
    if (method === "POST" && url === `/v1.45/exec/${EXEC}/start`)
      return sendJson(response, 409, { message: "refused" });
    if (method === "GET" && url === `/v1.45/exec/${EXEC}/json`) {
      onInspect();
      return inspectExec(response);
    }
    return sendJson(response, 404, {});
  });
}

describe("RestorePostgresTools", () => {
  let directory: string;
  let server: Server | undefined;
  let dockerHost: string | undefined;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "alldots-docker-"));
    dockerHost = process.env.DOCKER_HOST;
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (dockerHost === undefined) delete process.env.DOCKER_HOST;
    else process.env.DOCKER_HOST = dockerHost;
    delete process.env.DOCKER_CONTEXT;
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await rm(directory, { recursive: true, force: true });
  });

  it.each<[string, ExecState]>([
    [
      "reports it as not running with no exit code",
      (response) => sendJson(response, 200, { ID: EXEC, ContainerID: CONTAINER, Running: false, ExitCode: null }),
    ],
    ["cannot be inspected", (response) => sendJson(response, 500, { message: "unavailable" })],
  ])(
    "gives up on an exec that never started when the daemon %s, and still reports it as pending",
    async (_name, inspectExec) => {
      const socket = join(directory, "docker.sock");
      let inspections = 0;
      server = fakeDocker(inspectExec, () => {
        inspections += 1;
      });
      await new Promise<void>((resolve) => server?.listen(socket, resolve));
      process.env.DOCKER_HOST = `unix://${socket}`;
      delete process.env.DOCKER_CONTEXT;
      const tools = await RestorePostgresTools.connect(CONTAINER);

      const restore = tools.restoreArchive(DATABASE, Buffer.from("archive"), SELECTION);
      const outcome = restore.then(
        () => null,
        (error: unknown) => error,
      );
      await vi.waitFor(() => expect(inspections).toBeGreaterThan(0));
      vi.setSystemTime(Date.now() + START_DEADLINE_MS + 1_000);

      expect(await outcome).toMatchObject({ message: "Restore exec did not start" });
      expect(tools.pendingExecIds()).toEqual([EXEC]);
    },
  );
});
