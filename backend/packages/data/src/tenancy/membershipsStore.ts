import { enqueuePairingOfSpace, enqueueSharedCompanionsLeft } from "../calendar/sync/calendarAccountSyncEnqueue.js";
import type { Pool, PoolClient } from "pg";
import { requireAffectedRows } from "../db/pool.js";
import { assertKnownValue } from "../dbRowValidation.js";
import { ForbiddenError, NotFoundError } from "../errors.js";
import { PUBLISH_MEMBERSHIP_SIGNAL_SQL } from "./membershipSignal.js";
import { endMemberSpaceEventBindings } from "../calendar/calendarBindingStore.js";
import { queueCopiesOfReturningMember } from "../projectTransfer/sharedCopyQueue.js";
import { deleteMemberCalendarFeed } from "./spaceCalendarFeedsStore.js";
import { deleteMemberTaskHabits } from "../tasks/taskHabitStore.js";

export type MembershipRole = "owner" | "editor" | "viewer";

const MEMBERSHIP_ROLES = ["owner", "editor", "viewer"] as const;

const MEMBERSHIP_STATES = ["active", "left", "removed"] as const;

export type MembershipState = (typeof MEMBERSHIP_STATES)[number];

function isMembershipRole(value: unknown): value is MembershipRole {
  return typeof value === "string" && (MEMBERSHIP_ROLES as readonly string[]).includes(value);
}

function checkedRole(value: unknown): MembershipRole {
  if (!isMembershipRole(value)) throw new Error("Unknown value in column tenant_memberships.role");
  return value;
}

async function readActiveMembership(
  client: Pool | PoolClient,
  tenantId: string,
  userId: string,
  lock: "" | " FOR SHARE OF m",
): Promise<{ role: MembershipRole } | null> {
  // `lock` is one of the two constants of the type, never caller input, so the interpolation is safe. The tenant is
  // read without a lock: only the membership row is held.
  const { rows } = await client.query<{ role: unknown }>(
    `SELECT m.role
       FROM tenant_memberships m
       JOIN tenants t ON t.id = m.tenant_id
      WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.state = 'active' AND t.status = 'active'${lock}`,
    [tenantId, userId],
  );
  const row = rows[0];
  return row ? { role: checkedRole(row.role) } : null;
}

/** The user's role in the tenant, `null` unless the membership is `active` and so is the tenant. */
export function getActiveMembership(
  client: Pool | PoolClient,
  tenantId: string,
  userId: string,
): Promise<{ role: MembershipRole } | null> {
  return readActiveMembership(client, tenantId, userId, "");
}

/**
 * `getActiveMembership` that keeps the membership row from changing until the caller's transaction ends. The tenant row
 * is not held, so a transaction that already passed this read still commits when its space starts deleting.
 */
export function lockActiveMembership(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<{ role: MembershipRole } | null> {
  return readActiveMembership(client, tenantId, userId, " FOR SHARE OF m");
}

/**
 * Which of `userIds` hold an `active` membership of the current tenant, their rows held (`FOR SHARE`, so a state
 * change waits) until the caller's transaction ends. Locks in user id order.
 */
export async function lockActiveMemberUserIds(client: PoolClient, userIds: readonly string[]): Promise<Set<string>> {
  const { rows } = await client.query<{ user_id: string }>(
    `SELECT m.user_id
       FROM tenant_memberships m
      WHERE m.tenant_id = app_tenant_default() AND m.user_id = ANY($1::uuid[]) AND m.state = 'active'
      ORDER BY m.user_id
        FOR SHARE OF m`,
    [[...userIds]],
  );
  return new Set(rows.map((row) => row.user_id));
}

/**
 * The user's role in the tenant, `null` unless the tenant is an `active` space and the membership is `active`. A
 * personal tenant, an unknown id and a user without a membership are the same `null`. With `lock`, a membership
 * change waits for the transaction, so the role read stays the member's until it ends.
 */
export async function getActiveSpaceMembership(
  client: Pool | PoolClient,
  tenantId: string,
  userId: string,
  options: { lock?: "share" } = {},
): Promise<{ role: MembershipRole } | null> {
  const { rows } = await client.query<{ role: unknown }>(
    `SELECT m.role
       FROM tenant_memberships m
       JOIN tenants t ON t.id = m.tenant_id
      WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.state = 'active' AND t.kind = 'space' AND t.status = 'active'
      ${options.lock === "share" ? "FOR SHARE OF m" : ""}`,
    [tenantId, userId],
  );
  const row = rows[0];
  return row ? { role: checkedRole(row.role) } : null;
}

/**
 * Whether the member's switch "write members' changes to my calendar" is on in the space; `false` for a user who is no
 * `active` member. With `lock`, the membership row is held until the transaction ends, so a membership change waits.
 */
export async function getCalendarWriteThrough(
  client: Pool | PoolClient,
  spaceId: string,
  userId: string,
  options: { lock?: "share" } = {},
): Promise<boolean> {
  const { rows } = await client.query<{ calendar_write_through: boolean }>(
    `SELECT m.calendar_write_through
       FROM tenant_memberships m
      WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.state = 'active'
      ${options.lock === "share" ? "FOR SHARE OF m" : ""}`,
    [spaceId, userId],
  );
  return rows[0]?.calendar_write_through === true;
}

/**
 * Sets the switch of an `active` owner or editor of an `active` space. Throws `NotFoundError` when the user is none of
 * those, which is how a membership that ended or became a viewer meanwhile shows.
 */
export async function setCalendarWriteThrough(
  client: PoolClient,
  spaceId: string,
  userId: string,
  writeThrough: boolean,
): Promise<void> {
  const result = await client.query(
    `UPDATE tenant_memberships m SET calendar_write_through = $3
       FROM tenants t
      WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.state = 'active' AND m.role <> 'viewer'
        AND t.id = m.tenant_id AND t.kind = 'space' AND t.status = 'active'`,
    [spaceId, userId, writeThrough],
  );
  if ((result.rowCount ?? 0) === 0) throw new NotFoundError("Not found");
}

/** The user's active memberships in spaces whose tenant is `active`; personal tenants are not listed. */
export async function listActiveSpaceMemberships(
  client: Pool | PoolClient,
  userId: string,
): Promise<{ tenantId: string; role: MembershipRole }[]> {
  const { rows } = await client.query<{ tenant_id: string; role: unknown }>(
    `SELECT m.tenant_id, m.role
       FROM tenant_memberships m
       JOIN tenants t ON t.id = m.tenant_id
      WHERE m.user_id = $1 AND m.state = 'active' AND t.kind = 'space' AND t.status = 'active'
      ORDER BY m.created_at, m.tenant_id`,
    [userId],
  );
  return rows.map((row) => ({ tenantId: row.tenant_id, role: checkedRole(row.role) }));
}

/** The first membership of a new space: its owner, `active`. */
export async function insertSpaceOwnerMembership(client: PoolClient, tenantId: string, userId: string): Promise<void> {
  await client.query(
    `WITH changed AS (
       INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, 'owner', 'active')
       RETURNING tenant_id, user_id
     )
     SELECT ${PUBLISH_MEMBERSHIP_SIGNAL_SQL} FROM changed`,
    [tenantId, userId],
  );
}

/**
 * Erases every membership row of the tenant; the purge calls it before it deletes the users and the tenant, after
 * the tenant's invitations.
 */
export async function deleteTenantMemberships(client: PoolClient, tenantId: string): Promise<number> {
  const result = await client.query(
    `WITH changed AS (DELETE FROM tenant_memberships WHERE tenant_id = $1 RETURNING tenant_id, user_id)
     SELECT ${PUBLISH_MEMBERSHIP_SIGNAL_SQL} FROM changed`,
    [tenantId],
  );
  return result.rowCount ?? 0;
}

export interface SpaceMembership {
  role: MembershipRole;
  state: MembershipState;
}

/**
 * First lock of every membership change: the `tenants` row of an `active` space, `FOR NO KEY UPDATE`. That mode
 * serializes the membership changes of one space and, unlike `FOR UPDATE`, does not conflict with the
 * `FOR KEY SHARE` the foreign key to `tenants` takes on every row a request writes in the space. A personal tenant,
 * an unknown id and a space that is not `active` are the same `NotFoundError`.
 */
export async function lockSpaceForMembershipChange(client: PoolClient, spaceId: string): Promise<void> {
  const { rowCount } = await client.query(
    "SELECT 1 FROM tenants WHERE id = $1 AND kind = 'space' AND status = 'active' FOR NO KEY UPDATE",
    [spaceId],
  );
  if (rowCount === 0) throw new NotFoundError("Not found");
}

/**
 * Whether the user is an active owner of the space, also of one that is still `provisioning`. The membership does not
 * change until the caller's transaction ends.
 */
export async function lockSpaceOwnership(client: PoolClient, spaceId: string, userId: string): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM tenant_memberships
      WHERE tenant_id = $1 AND user_id = $2 AND state = 'active' AND role = 'owner' FOR SHARE`,
    [spaceId, userId],
  );
  return rows.length === 1;
}

/**
 * The same lock for the deletion of an account, which also covers a space that is still `provisioning`: `false`, with
 * nothing locked, for a space that is being deleted, a personal tenant and an unknown id. Waits for a running seed,
 * whose transaction holds the row `FOR SHARE`.
 */
export async function lockSpaceRowForAccountDeletion(client: PoolClient, spaceId: string): Promise<boolean> {
  const { rowCount } = await client.query(
    "SELECT 1 FROM tenants WHERE id = $1 AND kind = 'space' AND status <> 'deleting' FOR NO KEY UPDATE",
    [spaceId],
  );
  return rowCount !== 0;
}

/**
 * Waits for the row of a space that is still `provisioning` and holds it, so no seed of it starts; a space in any other
 * status is left unlocked.
 */
export async function lockProvisioningSpaceRow(client: PoolClient, spaceId: string): Promise<void> {
  await client.query(
    "SELECT 1 FROM tenants WHERE id = $1 AND kind = 'space' AND status = 'provisioning' FOR NO KEY UPDATE",
    [spaceId],
  );
}

/** The row of a `provisioning` space was held, as its seed holds it. */
export class SpaceSeedRunningError extends Error {
  constructor(readonly spaceId: string) {
    super("A space is being seeded");
    this.name = "SpaceSeedRunningError";
  }
}

/**
 * `lockSpaceRowForAccountDeletion` that does not wait for the row of a `provisioning` space: a row that is held is
 * `SpaceSeedRunningError`. For a caller that holds the user's row, which the seed may need.
 */
export async function lockSpaceRowUnlessSeeding(client: PoolClient, spaceId: string): Promise<boolean> {
  const { rows } = await client.query<{ status: string }>("SELECT status FROM tenants WHERE id = $1", [spaceId]);
  if (rows[0]?.status !== "provisioning") return lockSpaceRowForAccountDeletion(client, spaceId);
  const { rowCount } = await client.query(
    "SELECT 1 FROM tenants WHERE id = $1 AND kind = 'space' AND status <> 'deleting' FOR NO KEY UPDATE SKIP LOCKED",
    [spaceId],
  );
  if (rowCount === 0) throw new SpaceSeedRunningError(spaceId);
  return true;
}

async function readSpaceMemberships(
  client: Pool | PoolClient,
  spaceId: string,
  userIds: readonly string[] | null,
  lock: "" | " FOR UPDATE",
): Promise<Map<string, SpaceMembership>> {
  // `lock` is one of the two constants of the type, never caller input, so the interpolation is safe.
  const { rows } = await client.query<{ user_id: string; role: unknown; state: string }>(
    `SELECT user_id, role, state FROM tenant_memberships
      WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR user_id = ANY($2::uuid[]))
      ORDER BY user_id${lock}`,
    [spaceId, userIds === null ? null : [...new Set(userIds)]],
  );
  return new Map(
    rows.map((row) => [
      row.user_id,
      {
        role: checkedRole(row.role),
        state: assertKnownValue(MEMBERSHIP_STATES, row.state, "tenant_memberships.state"),
      },
    ]),
  );
}

/**
 * Second lock: the users' membership rows of the space, taken `FOR UPDATE` in `user_id` order. A user without a row
 * is absent from the map.
 */
export function lockSpaceMemberships(
  client: PoolClient,
  spaceId: string,
  userIds: readonly string[],
): Promise<Map<string, SpaceMembership>> {
  return readSpaceMemberships(client, spaceId, userIds, " FOR UPDATE");
}

/** Every membership row of the space, in every state, locked `FOR UPDATE` in `user_id` order. */
export function lockAllSpaceMemberships(client: PoolClient, spaceId: string): Promise<Map<string, SpaceMembership>> {
  return readSpaceMemberships(client, spaceId, null, " FOR UPDATE");
}

/** What only the owner of a space may do, asked by anyone else: 403 `space_owner_required`. */
export function spaceOwnerRequiredError(): ForbiddenError {
  return new ForbiddenError("Only the owner of the shared project may do this", undefined, "space_owner_required");
}

/** Refuses any role but `owner` with 403 `space_owner_required`. */
export function assertOwnerRole(role: MembershipRole): void {
  if (role !== "owner") throw spaceOwnerRequiredError();
}

/** The caller of an owner action: not an active member is 404, an active member who is not the owner is 403. */
export function requireSpaceOwner(memberships: ReadonlyMap<string, SpaceMembership>, userId: string): void {
  const membership = memberships.get(userId);
  if (membership?.state !== "active") throw new NotFoundError("Not found");
  assertOwnerRole(membership.role);
}

/** `requireSpaceOwner` for a read that decides no write: no lock, and the tenant must be an `active` space. */
export async function requireActiveSpaceOwner(
  client: Pool | PoolClient,
  spaceId: string,
  userId: string,
): Promise<void> {
  const membership = await getActiveSpaceMembership(client, spaceId, userId);
  if (!membership) throw new NotFoundError("Not found");
  assertOwnerRole(membership.role);
}

/** Runs in the transaction that ends a membership, or that erases an account out of a space it had left. */
export type MembershipHook = (client: PoolClient, spaceId: string, userId: string) => Promise<void>;

const membershipEndHooks: MembershipHook[] = [];
const accountErasureHooks: MembershipHook[] = [];

/** This module is loaded by the pool itself, so what needs more than memberships is registered, not imported. */
export function registerMembershipEndHook(hook: MembershipHook): void {
  membershipEndHooks.push(hook);
}

export function registerAccountErasureHook(hook: MembershipHook): void {
  accountErasureHooks.push(hook);
}

/** Changes the role of a membership whose row the caller holds locked. */
export async function setMembershipRole(
  client: PoolClient,
  spaceId: string,
  userId: string,
  role: MembershipRole,
): Promise<void> {
  requireAffectedRows(
    await client.query(
      `WITH changed AS (
         UPDATE tenant_memberships SET role = $3 WHERE tenant_id = $1 AND user_id = $2 RETURNING tenant_id, user_id
       )
       SELECT ${PUBLISH_MEMBERSHIP_SIGNAL_SQL} FROM changed`,
      [spaceId, userId, role],
    ),
    "membership role change",
  );
  if (role !== "viewer") await queueCopiesOfReturningMember(client, spaceId, userId);
}

/**
 * Moves a membership whose row the caller holds locked to `left` or `removed`; the row stays. The member's calendar
 * feed link and their active event bindings in the space end with it, and the registered hooks run.
 */
export async function endMembership(
  client: PoolClient,
  spaceId: string,
  userId: string,
  state: "left" | "removed",
): Promise<void> {
  requireAffectedRows(
    await client.query(
      `WITH changed AS (
         UPDATE tenant_memberships SET state = $3, state_changed_at = now() WHERE tenant_id = $1 AND user_id = $2
         RETURNING tenant_id, user_id
       )
       SELECT ${PUBLISH_MEMBERSHIP_SIGNAL_SQL} FROM changed`,
      [spaceId, userId, state],
    ),
    "membership end",
  );
  await deleteMemberCalendarFeed(client, spaceId, userId);
  await deleteMemberTaskHabits(client, spaceId, userId);
  await endMemberSpaceEventBindings(client, spaceId, userId);
  // The space's own job deletes the addresses of the member's calendars: this transaction may run in another tenant.
  await enqueuePairingOfSpace(client, spaceId, { userId });
  await enqueueSharedCompanionsLeft(client, spaceId, userId);
  for (const hook of membershipEndHooks) await hook(client, spaceId, userId);
}

/**
 * Makes the user an `active` member with `role`: a new row, or the `left` or `removed` row of a former member
 * reactivated. A row that is already `active` is left as it is.
 */
export async function activateMembership(
  client: PoolClient,
  spaceId: string,
  userId: string,
  role: Exclude<MembershipRole, "owner">,
): Promise<void> {
  await client.query(
    `WITH changed AS (
       INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, $3, 'active')
       ON CONFLICT (tenant_id, user_id) DO UPDATE
          SET role = EXCLUDED.role, state = 'active', state_changed_at = now(), calendar_write_through = false
        WHERE tenant_memberships.state <> 'active'
       RETURNING tenant_id, user_id
     )
     SELECT ${PUBLISH_MEMBERSHIP_SIGNAL_SQL} FROM changed`,
    [spaceId, userId, role],
  );
  await queueCopiesOfReturningMember(client, spaceId, userId);
}

/** Every membership of the space, in every state, with the member's account name and address. */
export interface SpaceMemberRow {
  userId: string;
  displayName: string | null;
  email: string | null;
  role: MembershipRole;
  state: MembershipState;
}

export async function listSpaceMembers(client: Pool | PoolClient, spaceId: string): Promise<SpaceMemberRow[]> {
  const { rows } = await client.query<{
    user_id: string;
    display_name: string | null;
    email: string;
    role: unknown;
    state: string;
  }>(
    `SELECT m.user_id, u.display_name, u.email, m.role, m.state
       FROM tenant_memberships m
       JOIN users u ON u.id = m.user_id
      WHERE m.tenant_id = $1
      ORDER BY m.created_at, m.user_id`,
    [spaceId],
  );
  return rows.map((row) => ({
    userId: row.user_id,
    displayName: row.display_name,
    email: row.email,
    role: checkedRole(row.role),
    state: assertKnownValue(MEMBERSHIP_STATES, row.state, "tenant_memberships.state"),
  }));
}

/** A space the user is the `active` owner of, and whether another `active` member remains. */
export interface OwnedSpace {
  spaceId: string;
  hasOtherActiveMembers: boolean;
}

/**
 * Takes the user out of their spaces, for an account that is being deleted, in one pass by space id over every space
 * that is not being deleted, `provisioning` ones included, and that holds a membership of theirs in any state. Each
 * space row is locked with `lockSpace` and then, in the order of the membership changes, every membership row of a space
 * the user owns, else the user's own. An `active` membership of anyone but the owner ends `removed` and `onEnded` runs
 * for it, in the caller's transaction. The spaces the user owns are returned as they are: a caller that cannot delete
 * them or leave them owned rolls back.
 */
export async function removeUserFromSpaces(
  client: PoolClient,
  userId: string,
  onEnded: (spaceId: string) => Promise<void>,
  lockSpace: (client: PoolClient, spaceId: string) => Promise<boolean> = lockSpaceRowForAccountDeletion,
): Promise<OwnedSpace[]> {
  const owned: OwnedSpace[] = [];
  for (const spaceId of (await listSpacesOfUsers(client, [userId])).keys()) {
    if (!(await lockSpace(client, spaceId))) continue;
    // A role or a state changes under the space row, which is held, so this read says which rows to lock.
    const seen = (await readSpaceMemberships(client, spaceId, [userId], "")).get(userId);
    const owns = seen?.state === "active" && seen.role === "owner";
    const memberships = owns
      ? await lockAllSpaceMemberships(client, spaceId)
      : await lockSpaceMemberships(client, spaceId, [userId]);
    if (owns) {
      const hasOtherActiveMembers = [...memberships].some(([id, m]) => id !== userId && m.state === "active");
      owned.push({ spaceId, hasOtherActiveMembers });
    } else {
      if (memberships.get(userId)?.state === "active") {
        await endMembership(client, spaceId, userId, "removed");
        await onEnded(spaceId);
      }
      // Also where the user is no longer a member: an erased account leaves no row that names a record of theirs.
      for (const hook of accountErasureHooks) await hook(client, spaceId, userId);
    }
  }
  return owned;
}

/** Erases the user's membership rows in every tenant; the rows that reference them must be gone. */
export async function deleteUserMemberships(client: PoolClient, userId: string): Promise<number> {
  const result = await client.query(
    `WITH changed AS (DELETE FROM tenant_memberships WHERE user_id = $1 RETURNING tenant_id, user_id)
     SELECT ${PUBLISH_MEMBERSHIP_SIGNAL_SQL} FROM changed`,
    [userId],
  );
  return result.rowCount ?? 0;
}

/**
 * The memberships of the users that the purge of their tenant must wait for: `active` ones, and any in a space that is
 * being deleted, whose rows that space's own purge erases.
 */
export async function countMembershipsBlockingPurge(client: PoolClient, userIds: readonly string[]): Promise<number> {
  const { rows } = await client.query<{ n: string }>(
    `SELECT count(*) AS n
       FROM tenant_memberships m
       JOIN tenants t ON t.id = m.tenant_id
      WHERE m.user_id = ANY($1::uuid[]) AND t.kind = 'space' AND (m.state = 'active' OR t.status = 'deleting')`,
    [[...userIds]],
  );
  return Number(rows[0]?.n ?? 0);
}

/** The spaces other than the ones being deleted in which the users hold a membership in any state, with the users that hold one, by space id. */
export async function listSpacesOfUsers(
  client: Pool | PoolClient,
  userIds: readonly string[],
): Promise<Map<string, string[]>> {
  const { rows } = await client.query<{ tenant_id: string; user_id: string }>(
    `SELECT m.tenant_id, m.user_id
       FROM tenant_memberships m
       JOIN tenants t ON t.id = m.tenant_id
      WHERE m.user_id = ANY($1::uuid[]) AND t.kind = 'space' AND t.status <> 'deleting'
      ORDER BY m.tenant_id, m.user_id`,
    [[...userIds]],
  );
  const spaces = new Map<string, string[]>();
  for (const row of rows) spaces.set(row.tenant_id, [...(spaces.get(row.tenant_id) ?? []), row.user_id]);
  return spaces;
}
