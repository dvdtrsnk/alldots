import { Logger } from "graphile-worker";
import { z } from "zod";
import { logger } from "./logger.js";

const IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const CODE_PATTERN = /^[A-Z0-9_]{1,32}$/;

/** graphile-worker puts the caught error under one of these keys; its formatted message and stack embed the text. */
const ERROR_META_KEYS = ["error", "fatalError", "secondError"];

const jobSchema = z.object({
  id: z.string(),
  task_identifier: z.string(),
  attempts: z.number(),
  max_attempts: z.number(),
});

/**
 * Log fields for a caught error: only its class name and code (SQLSTATE, Node code). The error object, its message
 * and its stack are never logged: a job handler's error can echo model output, file names or provider responses, and
 * logs are not tenant-scoped. A name or code that is not a short identifier is dropped.
 */
export function describeFailure(err: unknown): { errorName: string; errorCode?: string } {
  if (!(err instanceof Error)) return { errorName: typeof err };
  return {
    errorName: IDENTIFIER_PATTERN.test(err.name) ? err.name : "Error",
    ...("code" in err && typeof err.code === "string" && CODE_PATTERN.test(err.code) ? { errorCode: err.code } : {}),
  };
}

/**
 * Sends graphile-worker's log records to the queue's own logger. A record that carries an error, such as a failed
 * job, is reduced to fixed text plus ids and the error's name and code; the job payload is never logged.
 */
export const graphileLogger = new Logger((scope) => (level, message, meta) => {
  const bindings = {
    label: scope.label,
    workerId: scope.workerId,
    taskIdentifier: scope.taskIdentifier,
    jobId: scope.jobId,
  };
  // `LogLevel` is a const enum that does not exist at runtime, so the level is read as its string value.
  const levelName: string = level;
  const method =
    levelName === "error" ? "error" : levelName === "warning" ? "warn" : levelName === "debug" ? "debug" : "info";

  const errorKey = meta === undefined ? undefined : ERROR_META_KEYS.find((key) => key in meta);
  if (meta === undefined || errorKey === undefined) {
    logger[method](bindings, message);
    return;
  }

  const job = jobSchema.safeParse(meta.job);
  const jobFields = job.success
    ? {
        jobId: job.data.id,
        jobName: job.data.task_identifier,
        attempt: job.data.attempts,
        maxAttempts: job.data.max_attempts,
      }
    : {};
  logger[method](
    { ...bindings, ...jobFields, ...describeFailure(meta[errorKey]) },
    meta.failure === true ? "Queue job failed" : "Graphile worker error",
  );
});
