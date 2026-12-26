import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { AGENT_RUN_ERROR_CODES } from "../agentRuns/agentRunErrorCodes.js";
import type { LastFinishedOccurrenceRun } from "./schedulerStore.js";

const carriedOutcomeSchema = z.object({
  at: z.string().datetime({ offset: true }),
  status: z.enum(["ok", "failed"]),
  errorCode: z.enum(AGENT_RUN_ERROR_CODES).nullable(),
});

/** How the last run of a heartbeat ended in the tenant it ran in before, which keeps that run. */
export type CarriedOutcome = z.infer<typeof carriedOutcomeSchema>;

/**
 * Per heartbeat, the carried outcome that no finished run of this tenant supersedes; `lastRuns` is what
 * `listLastFinishedOccurrenceRuns` read for the same heartbeats.
 */
export async function listCarriedOutcomes(
  client: Pool | PoolClient,
  heartbeatIds: readonly string[],
  lastRuns: readonly LastFinishedOccurrenceRun[],
): Promise<Map<string, CarriedOutcome>> {
  const { rows } = await client.query<{ id: string; carried_outcome: unknown }>(
    "SELECT id, carried_outcome FROM project_heartbeats WHERE id = ANY($1::uuid[]) AND carried_outcome IS NOT NULL",
    [heartbeatIds],
  );
  const ran = new Map(lastRuns.map((last) => [last.heartbeatId, last.scheduledFor]));
  return new Map(
    rows.flatMap((row) => {
      const outcome = carriedOutcomeSchema.parse(row.carried_outcome);
      const last = ran.get(row.id);
      return last === undefined || Date.parse(last) < Date.parse(outcome.at) ? [[row.id, outcome] as const] : [];
    }),
  );
}
