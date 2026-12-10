import { describe, expect, it, vi } from "vitest";

const log = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock("@alldots/shared/src/logger.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => log,
}));

import { graphileLogger } from "../graphileLogger.js";

const MESSAGE_MARKER = "MESSAGE-MARKER";
const STACK_MARKER = "STACK-MARKER";
const PAYLOAD_MARKER = "PAYLOAD-MARKER";

function failedJobMeta(error: Error): Record<string, unknown> {
  return {
    failure: true,
    error,
    duration: 12,
    job: {
      id: "7",
      task_identifier: "agentRun",
      attempts: 1,
      max_attempts: 3,
      payload: { prompt: PAYLOAD_MARKER },
    },
  };
}

function everythingLogged(): string {
  return JSON.stringify([log.error.mock.calls, log.warn.mock.calls, log.info.mock.calls, log.debug.mock.calls]);
}

describe("graphileLogger", () => {
  it("logs a failed job with its ids and the error's name and code, never its message, stack or payload", () => {
    log.error.mockClear();
    const error = Object.assign(new Error(`${MESSAGE_MARKER} refusal explanation`), { code: "23505" });
    error.stack = `Error: ${MESSAGE_MARKER}\n    at ${STACK_MARKER}`;

    graphileLogger
      .scope({ workerId: "worker-1", taskIdentifier: "agentRun", jobId: "7" })
      .error(`Failed task 7 (agentRun, 12.00ms, attempt 1 of 3) with error '${MESSAGE_MARKER}'`, failedJobMeta(error));

    expect(log.error).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({
        workerId: "worker-1",
        jobId: "7",
        jobName: "agentRun",
        attempt: 1,
        maxAttempts: 3,
        errorName: "Error",
        errorCode: "23505",
      }),
      "Queue job failed",
    );
    const logged = everythingLogged();
    for (const marker of [MESSAGE_MARKER, STACK_MARKER, PAYLOAD_MARKER]) expect(logged).not.toContain(marker);
  });

  it("logs a job that could not be released with fixed text and no handler error message", () => {
    log.error.mockClear();
    const fatalError = new TypeError("release failed");

    graphileLogger.error(
      `Failed to release job '7' after failure '${MESSAGE_MARKER}'; committing seppuku\nrelease failed`,
      { fatalError, job: failedJobMeta(new Error("x")).job },
    );

    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: "7", errorName: "TypeError" }),
      "Graphile worker error",
    );
    expect(everythingLogged()).not.toContain(MESSAGE_MARKER);
    expect(everythingLogged()).not.toContain(PAYLOAD_MARKER);
  });

  it("replaces the message of any other record that carries an error", () => {
    log.error.mockClear();

    graphileLogger.error(`PostgreSQL idle client generated error: ${MESSAGE_MARKER}`, {
      error: new Error(MESSAGE_MARKER),
    });

    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ errorName: "Error" }), "Graphile worker error");
    expect(everythingLogged()).not.toContain(MESSAGE_MARKER);
  });

  it.each(["info", "warn", "debug", "error"] as const)(
    "forwards a plain %s record unchanged at the matching pino level",
    (method) => {
      log[method].mockClear();

      graphileLogger.scope({ label: "worker" })[method]("Worker is ready");

      expect(log[method]).toHaveBeenCalledWith(expect.objectContaining({ label: "worker" }), "Worker is ready");
    },
  );
});
