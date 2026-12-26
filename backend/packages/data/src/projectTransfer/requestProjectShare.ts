// What a person asks of the sharing of a project: that it starts, or that it ends. Both answer how the sharing stands,
// and a request repeated after a lost answer changes nothing.
import type { Pool } from "pg";
import { ConflictError, ValidationError } from "../errors.js";
import { spaceOwnerRequiredError } from "../tenancy/membershipsStore.js";
import { parseInvitationEmail } from "../tenancy/spaceInvitations.js";
import { parseGrantableSpaceRole, type GrantableSpaceRole } from "../tenancy/spaceMembers.js";
import { locateProject } from "./locateProject.js";
import { readProjectSharing, sharingOfPlace, type ProjectSharing } from "./sharingState.js";
import { startProjectShare } from "./startProjectShare.js";
import { startProjectShareEnd } from "./startProjectShareEnd.js";

/** So many people can be invited when the sharing starts. */
const MAX_SHARE_INVITATIONS = 20;

export interface NewProjectShare {
  invitations: readonly { email: string; role: GrantableSpaceRole }[];
  calendarWriteThrough: boolean;
}

/** `ValidationError` for a body that is not 1 to 20 invitations; one address is invited once, with its last role. */
export function parseNewProjectShare(body: Record<string, unknown>): NewProjectShare {
  const { invitations, calendarWriteThrough = true } = body;
  if (!Array.isArray(invitations) || invitations.length < 1 || invitations.length > MAX_SHARE_INVITATIONS) {
    throw new ValidationError(`'invitations' must list 1 to ${MAX_SHARE_INVITATIONS} people`, {
      field: "invitations",
    });
  }
  if (typeof calendarWriteThrough !== "boolean") {
    throw new ValidationError("'calendarWriteThrough' must be a boolean", { field: "calendarWriteThrough" });
  }
  const roles = new Map<string, GrantableSpaceRole>();
  for (const invitation of invitations as unknown[]) {
    if (typeof invitation !== "object" || invitation === null) {
      throw new ValidationError("An invitation must be an object", { field: "invitations" });
    }
    const email = parseInvitationEmail("email" in invitation ? invitation.email : undefined);
    roles.set(email, parseGrantableSpaceRole("role" in invitation ? invitation.role : undefined));
  }
  return { invitations: [...roles].map(([email, role]) => ({ email, role })), calendarWriteThrough };
}

export interface RequestProjectShareInput {
  userId: string;
  projectId: string;
  /** Called only when a share is to be started, so a repeated request is answered whatever it carries. */
  newShare: () => NewProjectShare;
  /** Called once the share is written. */
  onStarted?: () => void;
}

/**
 * Refused, with nothing written: `NotFoundError` for a project the user cannot read, 403 `space_owner_required` for a
 * member of a shared project who is not its owner, 409 `project_shared` for a subproject of a shared one, and what
 * `newShare` and `startProjectShare` refuse.
 */
export async function requestProjectShare(pool: Pool, input: RequestProjectShareInput): Promise<ProjectSharing> {
  const { userId, projectId } = input;
  const place = await locateProject(pool, userId, projectId);
  if (place.kind === "shared") {
    if (place.role !== "owner") throw spaceOwnerRequiredError();
    if (place.projectId !== place.root.id) {
      throw new ConflictError("The project is part of a shared one", { projectId }, "project_shared");
    }
    return sharingOfPlace(pool, userId, projectId, place);
  }
  const current = await sharingOfPlace(pool, userId, projectId, place);
  const underWay = current.state === "preparing" || current.state === "shared";
  if (underWay && current.rootProjectId === place.projectId) return current;
  await startProjectShare(pool, { userId, projectId: place.projectId, ...input.newShare() });
  input.onStarted?.();
  return readProjectSharing(pool, userId, projectId);
}

export interface RequestProjectShareEndInput {
  userId: string;
  projectId: string;
  trash: boolean;
}

/**
 * Refused, with nothing written: `NotFoundError` for a project the user cannot read, 409 `project_not_shared` for a
 * project that is not the root of a shared one, and what `startProjectShareEnd` refuses.
 */
export async function requestProjectShareEnd(pool: Pool, input: RequestProjectShareEndInput): Promise<ProjectSharing> {
  const { userId, projectId, trash } = input;
  const place = await locateProject(pool, userId, projectId);
  const notShared = () => new ConflictError("The project is not shared", { projectId }, "project_not_shared");
  if (place.kind === "own") throw notShared();
  if (place.role !== "owner") throw spaceOwnerRequiredError();
  if (place.projectId !== place.root.id) throw notShared();
  await startProjectShareEnd(pool, { userId, projectId: place.root.id, trash });
  // Read at the place found before: the job may have brought the project back already.
  return sharingOfPlace(pool, userId, projectId, place);
}
