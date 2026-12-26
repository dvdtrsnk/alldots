// How the sharing of a project stands for one user, read from the last transfer of the project or of its space. Every
// subproject of a shared project answers the state of its root.
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import type { MembershipRole } from "../tenancy/membershipsStore.js";
import { locateProject, type OwnProject, type ProjectPlace, type SharedProjectPlace } from "./locateProject.js";
import { readEventsInTheWay, type EventInTheWay, type EventsInTheWay } from "./parts/eventKinds.js";
import { readProjectSet } from "./projectSet.js";
import { readReturnEventsInTheWay } from "./returnEventsInTheWay.js";
import { TRANSFER_PARTS } from "./transferParts.js";
import {
  findLastTransfer,
  listPreparingTransfers,
  type ProjectTransfer,
  type TransferDirection,
} from "./transferStore.js";

export type SharingState = "none" | "preparing" | "shared" | "ending" | "failed";

export interface SharingFailure {
  direction: TransferDirection;
  errorCode: string;
  reason: EventsInTheWay["reason"] | "storageFull" | null;
  events: readonly EventInTheWay[];
}

export interface ProjectSharing {
  projectId: string;
  rootProjectId: string;
  rootProjectName: string;
  state: SharingState;
  role: MembershipRole;
  spaceId: string | null;
  progress: { bytesDone: number; bytesTotal: number } | null;
  failure: SharingFailure | null;
}

/** `NotFoundError` for a project the user cannot read. `projectId` is answered as asked. */
export async function readProjectSharing(pool: Pool, userId: string, projectId: string): Promise<ProjectSharing> {
  const place = await locateProject(pool, userId, projectId);
  return sharingOfPlace(pool, userId, projectId, place);
}

export function sharingOfPlace(
  pool: Pool,
  userId: string,
  projectId: string,
  place: ProjectPlace,
): Promise<ProjectSharing> {
  return place.kind === "own"
    ? sharingOfOwn(pool, userId, projectId, place)
    : sharingOfShared(pool, userId, projectId, place);
}

async function sharingOfOwn(pool: Pool, userId: string, projectId: string, place: OwnProject): Promise<ProjectSharing> {
  const chain = [{ id: place.projectId, name: place.name }, ...place.ancestors];
  const preparing = await withTransaction(pool, (client) =>
    listPreparingTransfers(
      client,
      chain.map((project) => project.id),
    ),
  );
  // The nearest project that is on its way to a space: the one asked about, or one above it.
  const [underWay] = chain.flatMap((project) =>
    preparing
      .filter((transfer) => transfer.projectItemId === project.id && transfer.direction === "share")
      .map((transfer) => ({ project, transfer })),
  );
  const answer = {
    projectId,
    role: "owner" as const,
    spaceId: null,
    progress: null,
    failure: null,
  };
  if (underWay) {
    return {
      ...answer,
      rootProjectId: underWay.project.id,
      rootProjectName: underWay.project.name,
      state: "preparing",
      progress: progressOf(underWay.transfer),
    };
  }
  const own = { ...answer, rootProjectId: place.projectId, rootProjectName: place.name };
  const last = await findLastTransfer(pool, { ownerUserId: userId, projectId: place.projectId });
  if (last?.direction !== "share" || last.state === "cancelled") return { ...own, state: "none" };
  // The move committed after the project was found: it is in its space by now.
  if (last.state !== "failed") return { ...own, state: "shared", spaceId: last.spaceTenantId };
  const blocked = await runInTenant(place.tenantId, () =>
    withTransaction(pool, async (client) => {
      const set = await readProjectSet(client, place.projectId, TRANSFER_PARTS);
      return set ? readEventsInTheWay(client, set.schema, set.itemIds) : null;
    }),
  );
  return { ...own, state: "failed", failure: failureOf(last, blocked) };
}

async function sharingOfShared(
  pool: Pool,
  userId: string,
  projectId: string,
  place: SharedProjectPlace,
): Promise<ProjectSharing> {
  const answer = {
    projectId,
    rootProjectId: place.root.id,
    rootProjectName: place.root.name,
    role: place.role,
    spaceId: place.spaceId,
    progress: null,
    failure: null,
  };
  // A member sees a shared project until it is gone.
  if (place.role !== "owner") return { ...answer, state: "shared" };
  const last = await findLastTransfer(pool, { spaceTenantId: place.spaceId });
  if (last?.direction !== "return") return { ...answer, state: "shared" };
  if (last.state === "preparing") return { ...answer, state: "ending", progress: progressOf(last) };
  // The project is back with its owner; the space only waits to be removed.
  if (last.state === "settling" || last.state === "done") return { ...answer, state: "none", spaceId: null };
  if (last.state !== "failed") return { ...answer, state: "shared" };
  const failure = failureOf(last, await readReturnEventsInTheWay(pool, userId, place.spaceId));
  // The held deletions are in the calendars of the member the return is for: an owner who took over is told no more
  // than the reason the transfer ended with.
  const tookOver = last.ownerUserId !== userId && failure.errorCode === "calendar_sign_in_required";
  return { ...answer, state: "failed", failure: tookOver ? { ...failure, reason: "calendarSignIn" } : failure };
}

const progressOf = (transfer: ProjectTransfer) => ({ bytesDone: transfer.bytesDone, bytesTotal: transfer.bytesTotal });

/** What stands in the way is read anew; only a full disk is told from the code the transfer ended with. */
function failureOf(transfer: ProjectTransfer, blocked: EventsInTheWay | null): SharingFailure {
  const errorCode = transfer.errorCode ?? "";
  return {
    direction: transfer.direction,
    errorCode,
    reason: blocked?.reason ?? (errorCode === "storage_full" ? "storageFull" : null),
    events: blocked?.events ?? [],
  };
}
