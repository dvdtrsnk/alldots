import type { Pool, PoolClient } from "pg";
import { getTenantKind } from "../auth/usersStore.js";
import { requireSingleRow } from "../db/pool.js";
import { assertKnownValue } from "../dbRowValidation.js";
import { logger } from "./logger.js";

/* The hand-offs of a Semp chat to agents in spaces: rows of the personal tenant of the person who owns the space. */

export type SpaceHandoffState = "starting" | "running" | "done" | "error";

const SPACE_HANDOFF_STATES: readonly SpaceHandoffState[] = ["starting", "running", "done", "error"];

export interface SpaceHandoffRow {
  id: string;
  spaceTenantId: string;
  projectItemId: string;
  state: SpaceHandoffState;
  createdAt: string;
  finishedAt: string | null;
}

interface SpaceHandoffDbRow {
  id: string;
  space_tenant_id: string;
  project_item_id: string;
  state: string;
  created_at: Date;
  finished_at: Date | null;
}

const SPACE_HANDOFF_COLUMNS = "id, space_tenant_id, project_item_id, state, created_at, finished_at";

function mapRow(row: SpaceHandoffDbRow): SpaceHandoffRow {
  return {
    id: row.id,
    spaceTenantId: row.space_tenant_id,
    projectItemId: row.project_item_id,
    state: assertKnownValue(SPACE_HANDOFF_STATES, row.state, "semp_space_handoffs.state"),
    createdAt: row.created_at.toISOString(),
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
  };
}

/** The chat thread a run may hand work off from, and the person it does so for. */
export interface SpaceHandoffCaller {
  threadId: string;
  userId: string;
}

/**
 * `null` unless the run is on a `chat` thread of the personal tenant in scope: a run of a space, on an item or a tick
 * thread, or without a thread (an MCP credential's) hands nothing off.
 */
export async function findSpaceHandoffCaller(
  client: Pool | PoolClient,
  agentRunId: string,
): Promise<SpaceHandoffCaller | null> {
  if ((await getTenantKind(client)) !== "personal") return null;
  const { rows } = await client.query<{ thread_id: string; actor_user_id: string }>(
    `SELECT t.id AS thread_id, r.actor_user_id
       FROM agent_runs r JOIN semp_threads t ON t.tenant_id = r.tenant_id AND t.id = r.thread_id
      WHERE r.id = $1 AND t.kind = 'chat'`,
    [agentRunId],
  );
  const row = rows[0];
  return row ? { threadId: row.thread_id, userId: row.actor_user_id } : null;
}

export async function insertSpaceHandoff(
  client: PoolClient,
  input: { threadId: string; spaceTenantId: string; projectItemId: string },
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO semp_space_handoffs (thread_id, space_tenant_id, project_item_id) VALUES ($1, $2, $3) RETURNING id`,
    [input.threadId, input.spaceTenantId, input.projectItemId],
  );
  return requireSingleRow(rows, "semp_space_handoffs row").id;
}

/** Leaves a hand-off that is no longer `starting` as it is: its run was already reported, or its thread is gone. */
export async function markSpaceHandoffRunning(
  client: PoolClient,
  handoffId: string,
  agentRunId: string,
): Promise<void> {
  const { rowCount } = await client.query(
    "UPDATE semp_space_handoffs SET state = 'running', agent_run_id = $2 WHERE id = $1 AND state = 'starting'",
    [handoffId, agentRunId],
  );
  if (rowCount === 0) logger.info({ handoffId, agentRunId }, "A space hand-off ended before its run was stored");
}

/** Removes the record of a hand-off that started no run. */
export async function deleteStartingSpaceHandoff(client: PoolClient, handoffId: string): Promise<void> {
  const { rowCount } = await client.query("DELETE FROM semp_space_handoffs WHERE id = $1 AND state = 'starting'", [
    handoffId,
  ]);
  if (rowCount === 0) logger.info({ handoffId }, "A space hand-off that did not start is gone with its thread");
}

/** `null` for the hand-off of another thread as for an unknown id. */
export async function getSpaceHandoffOfThread(
  client: Pool | PoolClient,
  threadId: string,
  handoffId: string,
): Promise<SpaceHandoffRow | null> {
  const { rows } = await client.query<SpaceHandoffDbRow>(
    `SELECT ${SPACE_HANDOFF_COLUMNS} FROM semp_space_handoffs WHERE thread_id = $1 AND id = $2`,
    [threadId, handoffId],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

/** Whether the turn of the thread's latest reply handed work to a space; a hand-off is made while its reply runs. */
export async function latestReplyHandedOff(
  client: PoolClient,
  threadId: string,
  replyMessageId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ handed_off: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM semp_space_handoffs h JOIN semp_messages m ON m.thread_id = h.thread_id
        WHERE h.thread_id = $1 AND m.id = $2 AND h.created_at >= m.created_at) AS handed_off`,
    [threadId, replyMessageId],
  );
  return requireSingleRow(rows, "reading the hand-offs of a Semp reply").handed_off;
}

/** Newest first. */
export async function listSpaceHandoffsOfThread(
  client: Pool | PoolClient,
  threadId: string,
  limit: number,
): Promise<SpaceHandoffRow[]> {
  const { rows } = await client.query<SpaceHandoffDbRow>(
    `SELECT ${SPACE_HANDOFF_COLUMNS} FROM semp_space_handoffs
      WHERE thread_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
    [threadId, limit],
  );
  return rows.map(mapRow);
}

/**
 * The thread to report an open hand-off of `spaceTenantId` to, locked; `null` when there is none. The lock is the one
 * every message insert takes, so two reports of a hand-off run one after the other.
 */
export async function lockThreadOfOpenSpaceHandoff(
  client: PoolClient,
  handoffId: string,
  spaceTenantId: string,
): Promise<string | null> {
  const { rows } = await client.query<{ thread_id: string }>(
    `SELECT h.thread_id
       FROM semp_space_handoffs h JOIN semp_threads t ON t.tenant_id = h.tenant_id AND t.id = h.thread_id
      WHERE h.id = $1 AND h.space_tenant_id = $2 AND h.state IN ('starting', 'running')
        FOR UPDATE OF t`,
    [handoffId, spaceTenantId],
  );
  return rows[0]?.thread_id ?? null;
}

/** `false` when the hand-off is closed already, so of two reports of one run only the first writes. */
export async function closeSpaceHandoff(
  client: PoolClient,
  input: { handoffId: string; agentRunId: string; state: "done" | "error" },
): Promise<boolean> {
  const { rowCount } = await client.query(
    `UPDATE semp_space_handoffs SET state = $2, agent_run_id = $3, finished_at = now()
      WHERE id = $1 AND state IN ('starting', 'running')`,
    [input.handoffId, input.state, input.agentRunId],
  );
  return rowCount === 1;
}
