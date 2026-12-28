import { z } from "zod";
import { exportResponseSchema, exportsResponseSchema, type TenantExport } from "./accountOperations.js";
import { OperationError } from "./genericOperations.js";

/**
 * The client's binding for the caller's shared projects: `/api/spaces/*` (the shared projects, their members, leaving
 * and exports), `/api/projects/:id/sharing` (the sharing of one project) and `/api/space-invitations/*` (the invitations
 * addressed to the caller). Every call goes out as a same-origin fetch, so the browser carries the session cookie.
 */

const PROJECT_ROLES = ["owner", "editor", "viewer"] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

const MEMBER_STATES = ["active", "left", "removed"] as const;

const SHARING_STATES = ["none", "preparing", "shared", "ending", "failed"] as const;
export type ProjectSharingState = (typeof SHARING_STATES)[number];

export interface SharedProject {
  spaceId: string;
  projectId: string;
  name: string;
  role: ProjectRole;
}

const projectSchema = z.object({ id: z.string(), name: z.string() });

const spacesResponseSchema = z.object({
  spaces: z.array(
    z.object({
      id: z.string(),
      role: z.enum(PROJECT_ROLES),
      // A space made by hand has no project, and the server of today answers none at all.
      // sp-095075f8-d646-4718-a275-e72b19a0fec9 removes this tolerance.
      project: projectSchema.nullable().default(null),
    }),
  ),
});

const memberSchema = z.object({ userId: z.string(), state: z.enum(MEMBER_STATES) });

export type SharedProjectMember = z.infer<typeof memberSchema>;

const invitationSchema = z.object({
  id: z.string(),
  project: projectSchema.nullable(),
  inviterName: z.string(),
  role: z.enum(["editor", "viewer"]),
  createdAt: z.string(),
  expiresAt: z.string(),
});

export type ProjectInvitation = Omit<z.infer<typeof invitationSchema>, "project"> & {
  project: z.infer<typeof projectSchema>;
};

const membersResponseSchema = z.object({ members: z.array(memberSchema) });
const invitationsResponseSchema = z.object({ invitations: z.array(invitationSchema) });
const sharingResponseSchema = z.object({ sharing: z.object({ state: z.enum(SHARING_STATES) }) });
const okResponseSchema = z.object({ ok: z.literal(true) });

const errorCodeSchema = z.object({ error: z.object({ code: z.string() }) });

/** The refusal codes the pages tell apart; any other code is an ordinary `OperationError`. */
export const SHARED_PROJECT_FAILURE_CODES = [
  "not_found",
  "space_owner_required",
  "space_owner_cannot_leave",
  "project_not_shared",
  "project_transfer_running",
  "rate_limited",
] as const;
export type SharedProjectFailureCode = (typeof SHARED_PROJECT_FAILURE_CODES)[number];

/** A refusal whose server code is one of `SHARED_PROJECT_FAILURE_CODES`. */
export class SharedProjectOperationError extends OperationError {
  readonly code: SharedProjectFailureCode;

  constructor(code: SharedProjectFailureCode, status: number) {
    super(code === "not_found" || code === "space_owner_required" ? "unavailable" : "retryable", code, status);
    this.name = "SharedProjectOperationError";
    this.code = code;
  }
}

/** The refusal's failure code, or `null` for a transport failure or a code the pages do not name. */
export function sharedProjectFailureCode(error: unknown): SharedProjectFailureCode | null {
  return error instanceof SharedProjectOperationError ? error.code : null;
}

function isSharedProjectFailureCode(code: string): code is SharedProjectFailureCode {
  return (SHARED_PROJECT_FAILURE_CODES as readonly string[]).includes(code);
}

export interface SharedProjectOperationsOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
}

export interface SharedProjectOperations {
  /** The shared projects the caller is an active member of, in the server's order. */
  listSharedProjects(): Promise<SharedProject[]>;
  listMembers(spaceId: string): Promise<SharedProjectMember[]>;
  sharingState(projectId: string): Promise<ProjectSharingState>;
  /** Owner only. The project stays the owner's; resolves the state the sharing is in once the end was accepted. */
  endSharing(projectId: string): Promise<ProjectSharingState>;
  leaveProject(spaceId: string): Promise<void>;
  /** The pending invitations addressed to the caller. */
  listInvitations(): Promise<ProjectInvitation[]>;
  acceptInvitation(invitationId: string): Promise<void>;
  declineInvitation(invitationId: string): Promise<void>;
  /** Owner only; the exports of the shared project that the caller requested. */
  listExports(spaceId: string): Promise<TenantExport[]>;
  /** Owner only. Resolves the export that was created (202) or the one already pending or running (200). */
  requestExport(spaceId: string): Promise<TenantExport>;
  /** The URL the browser follows to download an export of the shared project; it makes no request itself. */
  exportDownloadUrl(spaceId: string, exportId: string): string;
}

export function createSharedProjectOperations(options: SharedProjectOperationsOptions): SharedProjectOperations {
  const baseUrl = options.baseUrl.replace(/\/$/, "");
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  async function request(path: string, method: string, payload?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        credentials: "same-origin",
        method,
        ...(payload === undefined
          ? {}
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }),
      });
    } catch (error) {
      throw new OperationError("retryable", error instanceof Error ? error.message : String(error));
    }

    if (!response.ok) throw await failure(path, response);
    try {
      return await response.json();
    } catch {
      throw unexpectedResponse(path);
    }
  }

  async function requestParsed<T extends z.ZodType>(
    schema: T,
    path: string,
    method: string,
    payload?: unknown,
  ): Promise<z.infer<T>> {
    const parsed = schema.safeParse(await request(path, method, payload));
    if (!parsed.success) throw unexpectedResponse(path);
    return parsed.data;
  }

  const requestOk = async (path: string, method: string): Promise<void> => {
    await requestParsed(okResponseSchema, path, method);
  };

  const spacePath = (spaceId: string) => `/spaces/${encodeURIComponent(spaceId)}`;
  const exportsPath = (spaceId: string) => `${spacePath(spaceId)}/api/account/exports`;
  const sharingPath = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/sharing`;
  const invitationPath = (invitationId: string) => `/space-invitations/${encodeURIComponent(invitationId)}`;

  return {
    async listSharedProjects() {
      const { spaces } = await requestParsed(spacesResponseSchema, "/spaces", "GET");
      return spaces.flatMap(({ id, role, project }) =>
        project === null ? [] : [{ spaceId: id, projectId: project.id, name: project.name, role }],
      );
    },

    async listMembers(spaceId) {
      return (await requestParsed(membersResponseSchema, `${spacePath(spaceId)}/members`, "GET")).members;
    },

    async sharingState(projectId) {
      return (await requestParsed(sharingResponseSchema, sharingPath(projectId), "GET")).sharing.state;
    },

    async endSharing(projectId) {
      const path = `${sharingPath(projectId)}/end`;
      return (await requestParsed(sharingResponseSchema, path, "POST", { trash: false })).sharing.state;
    },

    leaveProject(spaceId) {
      return requestOk(`${spacePath(spaceId)}/leave`, "POST");
    },

    async listInvitations() {
      const { invitations } = await requestParsed(invitationsResponseSchema, "/space-invitations", "GET");
      return invitations.flatMap((invitation) =>
        invitation.project === null ? [] : [{ ...invitation, project: invitation.project }],
      );
    },

    acceptInvitation(invitationId) {
      return requestOk(`${invitationPath(invitationId)}/accept`, "POST");
    },

    declineInvitation(invitationId) {
      return requestOk(`${invitationPath(invitationId)}/decline`, "POST");
    },

    async listExports(spaceId) {
      return (await requestParsed(exportsResponseSchema, exportsPath(spaceId), "GET")).exports;
    },

    async requestExport(spaceId) {
      return (await requestParsed(exportResponseSchema, exportsPath(spaceId), "POST")).export;
    },

    exportDownloadUrl(spaceId, exportId) {
      return `${baseUrl}${exportsPath(spaceId)}/${encodeURIComponent(exportId)}/download`;
    },
  };
}

/** A non-2xx answer: a typed `SharedProjectOperationError` for a named code, otherwise a status-based `OperationError`. */
async function failure(path: string, response: Response): Promise<OperationError> {
  const code = await readErrorCode(response);
  if (code !== null && isSharedProjectFailureCode(code)) {
    return new SharedProjectOperationError(code, response.status);
  }
  return new OperationError(
    response.status === 401 || response.status === 403 || response.status === 404 ? "unavailable" : "retryable",
    code ?? `Request to ${path} failed with ${response.status}`,
    response.status,
  );
}

function unexpectedResponse(path: string): OperationError {
  return new OperationError("retryable", `Unexpected response from ${path}`);
}

/** The server's `error.code`; `null` when the body is not the documented envelope. */
async function readErrorCode(response: Response): Promise<string | null> {
  try {
    const parsed = errorCodeSchema.safeParse(await response.json());
    return parsed.success ? parsed.data.error.code : null;
  } catch {
    return null;
  }
}
