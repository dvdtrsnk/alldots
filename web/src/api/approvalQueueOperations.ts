import { z } from "zod";
import { OperationError } from "./genericOperations.js";
import { createSharedProjectOperations, type SharedProject } from "./sharedProjectOperations.js";

/**
 * The client's own binding for the global approval queue (issue #132):
 * `GET /api/approval-requests` (issue #132) and `PATCH /api/approval-requests/:id`
 * (issue #131), read for the caller's own tenant and, under `/api/spaces/:spaceId`, for every shared project they own,
 * whose agent's requests are asked there. Same reasoning as `aiUsageOperations.ts`/`mcpAgentPageOperations.ts`: this
 * isn't a database view the choke-point's generic item/view surface covers, it's a bespoke
 * cross-project read plus a narrow decision write. Deliberately not folded into
 * `GenericOperations`.
 *
 * Never carries the endpoint's stopgap bearer secret — same same-origin-fetch reasoning as
 * `aiUsageOperations.ts`.
 *
 * The decider is the session, not a client-supplied id: the backend derives `decided_by` from
 * the session identity (issue #629) and ignores any id the client sends in the PATCH body.
 */

const approvalRequestSafeSummarySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("mcpInvoke"),
    mcpToolRegistrationId: z.string(),
    mcpServerItemId: z.string(),
    argKeys: z.array(z.string()),
  }),
  z.object({
    kind: z.literal("genericOperation"),
    operationName: z.string(),
    argKeys: z.array(z.string()),
  }),
]);

const approvalRequestRowSchema = z.object({
  id: z.string(),
  toolName: z.string(),
  riskClass: z.string(),
  requestedAt: z.string(),
  safeSummary: approvalRequestSafeSummarySchema,
  agentRunId: z.string(),
  projectItemId: z.string().nullable(),
  projectName: z.string().nullable(),
});

export type ApprovalRequestRow = z.infer<typeof approvalRequestRowSchema> & {
  /** The space of the shared project the request is in; `null` for a personal one. */
  spaceId: string | null;
};

/** Whatever shape the id came in as, kept around so a malformed row can still be identified in the UI without re-parsing the rest of it. */
const rawApprovalRequestRowSchema = z.object({ id: z.unknown() }).passthrough();

/**
 * A queue entry that failed to validate against `approvalRequestRowSchema` — a schema drift
 * or a corrupted stored payload. Carries the row through anyway (as `raw`) instead of
 * discarding the whole list, so one bad row degrades to a "malformed" placeholder for that
 * row alone rather than an error state for the entire queue.
 */
export interface MalformedApprovalRequestRow {
  id: string | null;
  raw: unknown;
}

export type ApprovalQueueEntry =
  { kind: "ok"; row: ApprovalRequestRow } | { kind: "malformed"; row: MalformedApprovalRequestRow };

export interface ApprovalQueue {
  /** The requests of every tenant that could be read, the oldest first, then the malformed ones. */
  entries: ApprovalQueueEntry[];
  /** The names of the owned shared projects whose requests could not be read. */
  failedProjects: string[];
}

function parseQueueRow(raw: unknown, project: SharedProject | null): ApprovalQueueEntry {
  const parsed = approvalRequestRowSchema.safeParse(raw);
  if (parsed.success) {
    const row = { ...parsed.data, spaceId: project?.spaceId ?? null };
    return { kind: "ok", row: project ? { ...row, projectName: project.name } : row };
  }

  const rawRow = rawApprovalRequestRowSchema.safeParse(raw);
  const id = rawRow.success && typeof rawRow.data.id === "string" ? rawRow.data.id : null;
  return { kind: "malformed", row: { id, raw } };
}

export type ApprovalDecision = "approved" | "rejected";

const decidedApprovalRequestSchema = z.object({
  id: z.string(),
  status: z.enum(["pending", "approved", "rejected"]),
  decidedAt: z.string().nullable(),
  decidedBy: z.string().nullable(),
});

export type DecidedApprovalRequest = z.infer<typeof decidedApprovalRequestSchema>;

const approvalQueueResponseSchema = z.object({ rows: z.array(z.unknown()) });

const UNAVAILABLE_STATUSES = new Set([401, 403, 404, 501]);

export interface ApprovalQueueOperationsOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
}

export interface DecideApprovalRequestInput {
  approvalRequestId: string;
  /** The row's `spaceId`, whose tenant takes the decision. */
  spaceId: string | null;
  decision: ApprovalDecision;
}

export interface ApprovalQueueOperations {
  /** Rejects when the caller's own requests or their shared projects cannot be read. */
  listApprovalRequests(): Promise<ApprovalQueue>;
  decideApprovalRequest(input: DecideApprovalRequestInput): Promise<DecidedApprovalRequest>;
}

export function createApprovalQueueOperations(options: ApprovalQueueOperationsOptions): ApprovalQueueOperations {
  const baseUrl = options.baseUrl.replace(/\/$/, "");
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  async function request(path: string, init?: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, { credentials: "same-origin", ...init });
    } catch (error) {
      throw new OperationError("retryable", error instanceof Error ? error.message : String(error));
    }

    if (!response.ok) {
      throw new OperationError(
        UNAVAILABLE_STATUSES.has(response.status) ? "unavailable" : "retryable",
        `Request to ${path} failed with ${response.status}`,
        response.status,
      );
    }

    try {
      return await response.json();
    } catch (error) {
      throw new OperationError("retryable", error instanceof Error ? error.message : String(error));
    }
  }

  const sharedProjects = createSharedProjectOperations({ baseUrl, fetchImpl });
  const tenantPath = (spaceId: string | null) => (spaceId === null ? "" : `/spaces/${encodeURIComponent(spaceId)}/api`);

  async function listOf(project: SharedProject | null): Promise<ApprovalQueueEntry[]> {
    const body = await request(`${tenantPath(project?.spaceId ?? null)}/approval-requests`);
    return approvalQueueResponseSchema.parse(body).rows.map((row) => parseQueueRow(row, project));
  }

  const requestedAt = (entry: ApprovalQueueEntry): number =>
    entry.kind === "ok" ? Date.parse(entry.row.requestedAt) : Number.MAX_SAFE_INTEGER;

  return {
    async listApprovalRequests() {
      const shared = sharedProjects.listSharedProjects().then(async (projects) => {
        const owned = projects.filter((project) => project.role === "owner");
        const lists = await Promise.allSettled(owned.map(listOf));
        return {
          entries: lists.flatMap((list) => (list.status === "fulfilled" ? list.value : [])),
          failedProjects: owned.filter((_, i) => lists[i]?.status === "rejected").map((project) => project.name),
        };
      });
      const [personal, { entries, failedProjects }] = await Promise.all([listOf(null), shared]);
      return {
        entries: [...personal, ...entries].sort((a, b) => requestedAt(a) - requestedAt(b)),
        failedProjects,
      };
    },

    async decideApprovalRequest(input) {
      const path = `${tenantPath(input.spaceId)}/approval-requests/${encodeURIComponent(input.approvalRequestId)}`;
      const body = await request(path, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: input.decision }),
      });
      return decidedApprovalRequestSchema.parse(body);
    },
  };
}
