// The tools of modules in a chat of a person: a tool that reads a recording of a shared project runs in the project's
// tenant, in the scope of the person's membership.
import type { Pool } from "pg";
import {
  createCarriedTranscriptGetTool,
  createCarriedTranscriptSegmentGetTool,
} from "../transcription/transcriptAgentTools.js";
import { getAgentRun } from "../agentRuns/agentRunsStore.js";
import { withTransaction } from "../db/pool.js";
import { ChokePointError, NotFoundError } from "../errors.js";
import { z } from "zod";
import { chatPersonOf, inProjectTenant, listProjectTenants, locateInTenants, type ProjectTenant } from "./chatReach.js";

export interface ChatModuleToolResult {
  error: boolean;
  result: string;
  sensitive?: true;
  approvalRequestId?: string;
  /** Read in a shared project, or naming one. */
  shared?: true;
}

export interface ChatModuleCall {
  userId: string;
  runId: string;
  toolName: string;
  args: unknown;
  /** The tool as it runs in the person's own tenant. */
  own: () => Promise<ChatModuleToolResult>;
}

const transcriptArgsSchema = z.object({ transcriptId: z.uuid() });

async function transcript(
  pool: Pool,
  call: ChatModuleCall,
  projects: readonly ProjectTenant[],
): Promise<ChatModuleToolResult> {
  const args = transcriptArgsSchema.safeParse(call.args);
  if (!args.success) return call.own();
  const person = chatPersonOf(call.userId);
  const located = await locateInTenants(pool, person, projects, [args.data.transcriptId]);
  const project = located.get(args.data.transcriptId.toLowerCase());
  if (!project) return call.own();
  const run = await withTransaction(pool, (client) => getAgentRun(client, call.runId));
  if (!run) throw new NotFoundError("Run not found");
  const create =
    call.toolName === "transcript.get" ? createCarriedTranscriptGetTool : createCarriedTranscriptSegmentGetTool;
  const answer = await inProjectTenant(call.userId, project, () => create(pool, run)(call.runId, call.args));
  return { ...answer, shared: true };
}

/** The hand-offs are read in their spaces, and each names its project there. */
async function handoffs(_pool: Pool, call: ChatModuleCall): Promise<ChatModuleToolResult> {
  const answer = await call.own();
  return !answer.error && answer.result.includes('"projectName"') ? { ...answer, shared: true } : answer;
}

const TOOLS: ReadonlyMap<
  string,
  (pool: Pool, call: ChatModuleCall, projects: readonly ProjectTenant[]) => Promise<ChatModuleToolResult>
> = new Map([
  ["transcript.get", transcript],
  ["transcript.segment.get", transcript],
  ["project.agentRun.get", handoffs],
]);

/** Runs a module tool of a chat where what it reads is; every other tool stays in the person's own tenant. */
export async function invokeModuleToolForChat(pool: Pool, call: ChatModuleCall): Promise<ChatModuleToolResult> {
  const tool = TOOLS.get(call.toolName);
  if (!tool) return call.own();
  const projects = await listProjectTenants(pool, call.userId);
  if (projects.length === 0) return call.own();
  try {
    return await tool(pool, call, projects);
  } catch (error) {
    if (!(error instanceof ChokePointError)) throw error;
    return {
      error: true,
      result: JSON.stringify({ status: error.status, error: error.code, message: error.message }),
    };
  }
}
