// What a chat of a person reaches beside their personal tenant: the shared projects they are a member of, one tenant at
// a time, each in the scope of their own membership. The membership is read here from the person, never from a stored
// tenant id, and every transaction of the scope reads it again.
import type { Pool } from "pg";
import { currentTenantScope, runDetachedAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { itemsHeldIn, personalPlace, type TenantPlace } from "../projectTransfer/locateMovedItem.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import { listActiveSpaceMemberships, listSpaceMembers, type MembershipRole } from "../tenancy/membershipsStore.js";
import { getSpaceProject } from "../tenancy/spaceProfilesStore.js";

/** A shared project of a person: its space, their role in it and the name its members see. */
export interface ProjectTenant {
  spaceId: string;
  role: MembershipRole;
  projectId: string;
  name: string;
}

/** The person a chat acts for, in their personal tenant. */
export interface ChatPerson {
  userId: string;
  personalTenantId: string;
}

/** The person of the chat whose personal tenant is in scope. */
export function chatPersonOf(userId: string): ChatPerson {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("A chat is read in its person's tenant");
  return { userId, personalTenantId: scope.tenantId };
}

/** Whether the thread is a chat of its person, the only kind that reaches shared projects. */
export async function isSempChatThread(pool: Pool, threadId: string): Promise<boolean> {
  const { rowCount } = await pool.query("SELECT 1 FROM semp_threads WHERE id = $1 AND kind = 'chat'", [threadId]);
  return rowCount === 1;
}

/** `work` in the scope of the shared project, whatever scope the caller is in. */
export function inProjectTenant<T>(userId: string, project: ProjectTenant, work: () => Promise<T>): Promise<T> {
  return runDetachedAsSystem("semp-shared-project", () =>
    runInSpace(project.spaceId, { userId, role: project.role }, work),
  );
}

/** `work` in the person's personal tenant, from inside a shared project's scope too. */
export function inChatPersonTenant<T>(person: ChatPerson, work: () => Promise<T>): Promise<T> {
  return runDetachedAsSystem("semp-shared-project", () => runInTenant(person.personalTenantId, work, person.userId));
}

/** The person's shared projects in the order they joined them; a space without a project is none. */
export async function listProjectTenants(pool: Pool, userId: string): Promise<ProjectTenant[]> {
  const memberships = await runDetachedAsSystem("semp-shared-project", () => listActiveSpaceMemberships(pool, userId));
  const projects: ProjectTenant[] = [];
  for (const { tenantId, role } of memberships) {
    const member = { spaceId: tenantId, role, projectId: "", name: "" };
    try {
      const project = await inProjectTenant(userId, member, () => withTransaction(pool, getSpaceProject));
      if (project) projects.push({ spaceId: tenantId, role, projectId: project.id, name: project.name });
    } catch (error) {
      // The membership ended after the list was read.
      if (!(error instanceof NotFoundError)) throw error;
    }
  }
  return projects;
}

/**
 * Of `ids` (items, databases, properties or views), the tenant that holds each: `null` for the personal one, asked
 * first, otherwise the shared project. An id no tenant of the person holds is missing from the answer.
 */
export async function locateInTenants(
  pool: Pool,
  person: ChatPerson,
  projects: readonly ProjectTenant[],
  ids: readonly string[],
): Promise<Map<string, ProjectTenant | null>> {
  const found = new Map<string, ProjectTenant | null>();
  let missing = [...new Set(ids.map((id) => id.toLowerCase()))];
  const places: [ProjectTenant | null, TenantPlace][] = [
    [null, personalPlace(person)],
    ...projects.map((project): [ProjectTenant, TenantPlace] => [
      project,
      { tenantId: project.spaceId, member: { userId: person.userId, role: project.role } },
    ]),
  ];
  for (const [project, place] of places) {
    if (missing.length === 0) break;
    try {
      const held = await runDetachedAsSystem("semp-shared-project", () =>
        itemsHeldIn(pool, person, place, missing, true),
      );
      for (const id of missing) if (held.has(id)) found.set(id, project);
      missing = missing.filter((id) => !held.has(id));
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
    }
  }
  return found;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assigneesOf(row: unknown): unknown[] {
  if (!isRecord(row) || !isRecord(row.properties)) return [];
  const { assignees } = row.properties;
  return Array.isArray(assignees) ? (assignees as unknown[]) : [];
}

/**
 * `answer` of the shared project in scope with, beside every item it holds, alone or in `items`, that is assigned to
 * members, their `assigneeNames` and whether `userId` is one of them: the stored value is their ids.
 */
export async function nameAssignees(pool: Pool, spaceId: string, userId: string, answer: unknown): Promise<unknown> {
  if (!isRecord(answer)) return answer;
  const rows = Array.isArray(answer.items) ? (answer.items as unknown[]) : [];
  if ([answer, ...rows].every((row) => assigneesOf(row).length === 0)) return answer;
  const names = new Map(
    (await listSpaceMembers(pool, spaceId)).map((member) => [member.userId, member.displayName ?? member.email]),
  );
  const named = (row: unknown): unknown => {
    const assignees = assigneesOf(row);
    if (!isRecord(row) || assignees.length === 0) return row;
    const assigneeNames = assignees.flatMap((id) => (typeof id === "string" ? (names.get(id) ?? []) : []));
    return { ...row, assigneeNames, assignedToYou: assignees.includes(userId) };
  };
  const renamed = named(answer);
  return isRecord(renamed) && rows.length > 0 ? { ...renamed, items: rows.map(named) } : renamed;
}
