import { z } from "zod";
import { exportResponseSchema, exportsResponseSchema, type TenantExport } from "./accountOperations.js";
import { OperationError } from "./genericOperations.js";

/**
 * The client's binding for the caller's spaces: `/api/spaces/*` (the spaces, their members and
 * invitations) and `/api/space-invitations/*` (the invitations addressed to the caller). Every call
 * goes out as a same-origin fetch, so the browser carries the session cookie.
 */

const MEMBER_ROLES = ["owner", "editor", "viewer"] as const;
export type SpaceRole = (typeof MEMBER_ROLES)[number];

/** The roles an owner can hand out; the owner role moves only through a transfer of ownership. */
export type AssignableSpaceRole = Exclude<SpaceRole, "owner">;

export const SPACE_LOCALES = ["cs", "en"] as const;
export type SpaceLocale = (typeof SPACE_LOCALES)[number];

const spaceSchema = z.object({
  id: z.string(),
  role: z.enum(MEMBER_ROLES),
  timezone: z.string(),
  name: z.string(),
  locale: z.enum(SPACE_LOCALES),
  color: z.string().nullable(),
  icon: z.string().nullable(),
});

export type Space = z.infer<typeof spaceSchema>;

const memberSchema = z.object({
  userId: z.string(),
  displayName: z.string().nullable(),
  email: z.string(),
  role: z.enum(MEMBER_ROLES),
  state: z.enum(["active", "left", "removed"]),
});

export type SpaceMember = z.infer<typeof memberSchema>;

const pendingInvitationSchema = z.object({
  id: z.string(),
  email: z.string(),
  role: z.enum(MEMBER_ROLES),
  createdAt: z.string(),
  expiresAt: z.string(),
});

export type PendingSpaceInvitation = z.infer<typeof pendingInvitationSchema>;

const ownInvitationSchema = z.object({
  id: z.string(),
  spaceName: z.string(),
  inviterName: z.string(),
  role: z.enum(MEMBER_ROLES),
  createdAt: z.string(),
  expiresAt: z.string(),
});

export type OwnSpaceInvitation = z.infer<typeof ownInvitationSchema>;

const spacesResponseSchema = z.object({ spaces: z.array(spaceSchema) });
const spaceResponseSchema = z.object({ space: spaceSchema });
const membersResponseSchema = z.object({ members: z.array(memberSchema) });
const invitationsResponseSchema = z.object({ invitations: z.array(pendingInvitationSchema) });
const ownInvitationsResponseSchema = z.object({ invitations: z.array(ownInvitationSchema) });
const okResponseSchema = z.object({ ok: z.literal(true) });

const feedLinkStatusSchema = z.object({ active: z.boolean(), createdAt: z.string().nullable() });
const createdFeedLinkSchema = z.object({ path: z.string().startsWith("/"), createdAt: z.string() });

/** Whether the caller's calendar feed link of a space is active and since when. */
export type SpaceFeedLinkStatus = z.infer<typeof feedLinkStatusSchema>;

/** A newly made calendar feed link: `path` is the server's path of the feed, which the server shows only once. */
export type CreatedSpaceFeedLink = z.infer<typeof createdFeedLinkSchema>;

const errorCodeSchema = z.object({ error: z.object({ code: z.string() }) });

/** The refusal codes the pages tell apart; any other code is an ordinary `OperationError`. */
export const SPACE_FAILURE_CODES = [
  "space_owner_required",
  "space_owner_cannot_leave",
  "space_member_is_owner",
  "rate_limited",
  "validation_failed",
  "not_found",
] as const;
export type SpaceFailureCode = (typeof SPACE_FAILURE_CODES)[number];

/** A refusal whose server code is one of `SPACE_FAILURE_CODES`. */
export class SpaceOperationError extends OperationError {
  readonly code: SpaceFailureCode;

  constructor(code: SpaceFailureCode, status: number) {
    super(code === "not_found" || code === "space_owner_required" ? "unavailable" : "retryable", code, status);
    this.name = "SpaceOperationError";
    this.code = code;
  }
}

/** The refusal's space failure code, or `null` for a transport failure or a code the pages do not name. */
export function spaceFailureCode(error: unknown): SpaceFailureCode | null {
  return error instanceof SpaceOperationError ? error.code : null;
}

function isSpaceFailureCode(code: string): code is SpaceFailureCode {
  return (SPACE_FAILURE_CODES as readonly string[]).includes(code);
}

export interface SpaceOperationsOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
}

export interface SpaceProfilePatch {
  name?: string;
  timezone?: string;
  locale?: SpaceLocale;
}

export interface SpaceOperations {
  /** The caller's active spaces, sorted by name. */
  listSpaces(): Promise<Space[]>;
  createSpace(name: string): Promise<Space>;
  /** Owner only. */
  updateSpace(spaceId: string, patch: SpaceProfilePatch): Promise<Space>;
  /** Owner only; the server refuses a `name` that differs from the space's current one. */
  deleteSpace(spaceId: string, name: string): Promise<void>;
  listMembers(spaceId: string): Promise<SpaceMember[]>;
  /** Owner only. Resolves the same way whether or not the address has an account. */
  inviteMember(spaceId: string, email: string, role: AssignableSpaceRole): Promise<void>;
  /** Owner only; the pending invitations. */
  listInvitations(spaceId: string): Promise<PendingSpaceInvitation[]>;
  revokeInvitation(spaceId: string, invitationId: string): Promise<void>;
  changeMemberRole(spaceId: string, userId: string, role: AssignableSpaceRole): Promise<void>;
  removeMember(spaceId: string, userId: string): Promise<void>;
  /** Owner only; the former owner becomes an editor. */
  transferOwnership(spaceId: string, userId: string): Promise<void>;
  leaveSpace(spaceId: string): Promise<void>;
  /** The pending invitations addressed to the caller. */
  listOwnInvitations(): Promise<OwnSpaceInvitation[]>;
  acceptInvitation(invitationId: string): Promise<void>;
  declineInvitation(invitationId: string): Promise<void>;
  /** The caller's own calendar feed link of the space; any member, a viewer included. */
  feedLinkStatus(spaceId: string): Promise<SpaceFeedLinkStatus>;
  /** Makes the caller's feed link of the space, replacing the one they had. */
  replaceFeedLink(spaceId: string): Promise<CreatedSpaceFeedLink>;
  /** Revokes the caller's feed link of the space. */
  revokeFeedLink(spaceId: string): Promise<void>;
  /** Owner only; the exports of the space that the caller requested. */
  listExports(spaceId: string): Promise<TenantExport[]>;
  /** Owner only. Resolves the export that was created (202) or the one already pending or running (200). */
  requestExport(spaceId: string): Promise<TenantExport>;
  /** The URL the browser follows to download an export of the space; it makes no request itself. */
  exportDownloadUrl(spaceId: string, exportId: string): string;
}

export function createSpaceOperations(options: SpaceOperationsOptions): SpaceOperations {
  const baseUrl = options.baseUrl.replace(/\/$/, "");
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);

  async function send(path: string, method: string, payload?: unknown): Promise<Response> {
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
    return response;
  }

  async function request(path: string, method: string, payload?: unknown): Promise<unknown> {
    const response = await send(path, method, payload);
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

  const requestOk = async (path: string, method: string, payload?: unknown): Promise<void> => {
    await requestParsed(okResponseSchema, path, method, payload);
  };

  const feedLinkPath = (spaceId: string) => `/spaces/${encodeURIComponent(spaceId)}/api/calendar/feed-link`;
  const exportsPath = (spaceId: string) => `/spaces/${encodeURIComponent(spaceId)}/api/account/exports`;
  const spacePath = (spaceId: string) => `/spaces/${encodeURIComponent(spaceId)}`;
  const memberPath = (spaceId: string, userId: string) => `${spacePath(spaceId)}/members/${encodeURIComponent(userId)}`;
  const ownInvitationPath = (invitationId: string) => `/space-invitations/${encodeURIComponent(invitationId)}`;

  return {
    async listSpaces() {
      return (await requestParsed(spacesResponseSchema, "/spaces", "GET")).spaces;
    },

    async createSpace(name) {
      return (await requestParsed(spaceResponseSchema, "/spaces", "POST", { name })).space;
    },

    async updateSpace(spaceId, patch) {
      return (await requestParsed(spaceResponseSchema, spacePath(spaceId), "PATCH", patch)).space;
    },

    deleteSpace(spaceId, name) {
      return requestOk(spacePath(spaceId), "DELETE", { name });
    },

    async listMembers(spaceId) {
      return (await requestParsed(membersResponseSchema, `${spacePath(spaceId)}/members`, "GET")).members;
    },

    inviteMember(spaceId, email, role) {
      return requestOk(`${spacePath(spaceId)}/invitations`, "POST", { email, role });
    },

    async listInvitations(spaceId) {
      return (await requestParsed(invitationsResponseSchema, `${spacePath(spaceId)}/invitations`, "GET")).invitations;
    },

    revokeInvitation(spaceId, invitationId) {
      return requestOk(`${spacePath(spaceId)}/invitations/${encodeURIComponent(invitationId)}/revoke`, "POST");
    },

    changeMemberRole(spaceId, userId, role) {
      return requestOk(memberPath(spaceId, userId), "PATCH", { role });
    },

    removeMember(spaceId, userId) {
      return requestOk(`${memberPath(spaceId, userId)}/remove`, "POST");
    },

    transferOwnership(spaceId, userId) {
      return requestOk(`${spacePath(spaceId)}/ownership`, "POST", { userId });
    },

    leaveSpace(spaceId) {
      return requestOk(`${spacePath(spaceId)}/leave`, "POST");
    },

    async listOwnInvitations() {
      return (await requestParsed(ownInvitationsResponseSchema, "/space-invitations", "GET")).invitations;
    },

    acceptInvitation(invitationId) {
      return requestOk(`${ownInvitationPath(invitationId)}/accept`, "POST");
    },

    declineInvitation(invitationId) {
      return requestOk(`${ownInvitationPath(invitationId)}/decline`, "POST");
    },

    feedLinkStatus(spaceId) {
      return requestParsed(feedLinkStatusSchema, feedLinkPath(spaceId), "GET");
    },

    replaceFeedLink(spaceId) {
      return requestParsed(createdFeedLinkSchema, feedLinkPath(spaceId), "POST");
    },

    async revokeFeedLink(spaceId) {
      await send(feedLinkPath(spaceId), "DELETE");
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

/** A non-2xx answer: a typed `SpaceOperationError` for a named code, otherwise a status-based `OperationError`. */
async function failure(path: string, response: Response): Promise<OperationError> {
  const code = await readErrorCode(response);
  if (code !== null && isSpaceFailureCode(code)) return new SpaceOperationError(code, response.status);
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
