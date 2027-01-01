// node-postgres raises its connection timeouts as codeless errors with these fixed messages: the first while waiting for
// a free connection of a full pool, the second while opening a new one.
export const CONNECTION_TIMEOUT_MESSAGES: ReadonlySet<string> = new Set([
  "timeout exceeded when trying to connect",
  "Connection terminated due to connection timeout",
]);

/**
 * Gives a checkout timeout the code `ETIMEDOUT`. graphile-worker retries that code; any other failure to release a job
 * it leaves as an unhandled rejection, which ends the process.
 */
export function markRetryableTimeout(error: Error): Error {
  if (CONNECTION_TIMEOUT_MESSAGES.has(error.message)) Object.assign(error, { code: "ETIMEDOUT" });
  return error;
}
