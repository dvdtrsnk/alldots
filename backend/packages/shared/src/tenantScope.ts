import { AsyncLocalStorage } from "node:async_hooks";
import { createLogger, type Logger } from "./logger.js";

/**
 * The tenant a piece of work runs for. `system` is work of no tenant (startup, listeners, schedulers); it reads as no
 * `app.tenant_id` in Postgres. See docs/architecture/tenancy-and-security.md#scope-api.
 */
export type TenantScope =
  | {
      readonly kind: "tenant";
      readonly tenantId: string;
      readonly member?: SpaceMember;
      /** The session user of a personal request; a space's acting user is `member.userId`. */
      readonly actingUserId?: string;
    }
  | { readonly kind: "system"; readonly reason: string };

export type SpaceMemberRole = "owner" | "editor" | "viewer";

/** The user acting in a space tenant and the role the edge read for them. */
export interface SpaceMember {
  readonly userId: string;
  readonly role: SpaceMemberRole;
  /** Set for a request of an owner-only route: every transaction of the scope requires the re-read role to be `owner`. */
  readonly ownerOnly?: true;
}

/** Entering a scope that would leave one tenant for another, or a system scope from inside a tenant. */
export class TenantScopeConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TenantScopeConflictError";
  }
}

/** A database access ran outside any scope while `ALLDOTS_TENANT_SCOPE` is not `warn`. */
export class TenantScopeMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TenantScopeMissingError";
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Distinct stacks remembered by warn mode; once full, every further novel stack still logs. */
const MAX_REMEMBERED_STACKS = 1_000;

const tenantScopeStorage = new AsyncLocalStorage<TenantScope>();
const memberlessContentWork = new AsyncLocalStorage<true>();
const warnedStacks = new Set<string>();

// Created lazily: `logger.ts` imports this module, so a top-level `createLogger` call would run before `logger.ts`
// finished evaluating.
let scopeLogger: Logger | undefined;
function getScopeLogger(): Logger {
  scopeLogger ??= createLogger("tenant-scope");
  return scopeLogger;
}

/** The active scope, or `undefined` outside any `runInTenant`/`runAsSystem` call. */
export function currentTenantScope(): TenantScope | undefined {
  return tenantScopeStorage.getStore();
}

/**
 * Marks `fn` as work no member asked for that may write a tenant's content (a job, a heartbeat, a sync): each
 * transaction it opens in a space holds the space's tenant row and needs the space `active`.
 */
export function runMemberlessContentWork<T>(fn: () => T): T {
  return memberlessContentWork.run(true, fn);
}

export function isMemberlessContentWork(): boolean {
  return memberlessContentWork.getStore() === true;
}

/**
 * The user whose write the current work is: the member of a space scope, or the session user a personal request
 * entered its tenant with. `null` in a system scope, outside any scope and in a tenant scope entered without one
 * (queue jobs, heartbeats, agent runs).
 */
export function currentActingUserId(): string | null {
  const scope = tenantScopeStorage.getStore();
  if (scope?.kind !== "tenant") return null;
  return scope.member?.userId ?? scope.actingUserId ?? null;
}

/**
 * Enters the tenant from no scope or a system scope, with `actingUserId` as the scope's acting user when given; runs
 * `fn` directly inside the same tenant, which also keeps that scope's acting user; throws `TenantScopeConflictError`
 * inside another tenant, or inside the same tenant with another acting user. A non-canonical UUID throws `TypeError`
 * without calling `fn`.
 */
export function runInTenant<T>(tenantId: string, fn: () => T, actingUserId?: string): T {
  if (typeof tenantId !== "string" || !UUID_PATTERN.test(tenantId)) {
    throw new TypeError("runInTenant requires a canonical UUID tenant id");
  }
  if (actingUserId !== undefined && !UUID_PATTERN.test(actingUserId)) {
    throw new TypeError("runInTenant requires a canonical UUID acting user id");
  }
  const normalized = tenantId.toLowerCase();
  const user = actingUserId?.toLowerCase();
  const current = tenantScopeStorage.getStore();
  if (current?.kind === "tenant") {
    if (current.tenantId !== normalized) {
      throw new TenantScopeConflictError(`Cannot enter tenant ${normalized} from inside tenant ${current.tenantId}`);
    }
    if (user !== undefined && currentActingUserId() !== user) {
      throw new TenantScopeConflictError(`Cannot enter tenant ${normalized} for another acting user than its scope's`);
    }
    return fn();
  }
  return tenantScopeStorage.run(
    user === undefined
      ? { kind: "tenant", tenantId: normalized }
      : { kind: "tenant", tenantId: normalized, actingUserId: user },
    fn,
  );
}

/**
 * `runInTenant` for a request in a space: the scope carries the acting member, whose membership every transaction
 * opened in it re-reads. Enters from no scope or a system scope; inside the same tenant and member it runs `fn`
 * directly. Throws `TenantScopeConflictError` inside any other scope, a tenant scope without this member included.
 */
export function runInSpace<T>(tenantId: string, member: SpaceMember, fn: () => T): T {
  if (typeof tenantId !== "string" || !UUID_PATTERN.test(tenantId)) {
    throw new TypeError("runInSpace requires a canonical UUID tenant id");
  }
  const normalized = tenantId.toLowerCase();
  const current = tenantScopeStorage.getStore();
  if (current?.kind === "tenant") {
    if (current.tenantId === normalized && current.member?.userId === member.userId) return fn();
    throw new TenantScopeConflictError(`Cannot enter space ${normalized} from inside tenant ${current.tenantId}`);
  }
  return tenantScopeStorage.run({ kind: "tenant", tenantId: normalized, member: { ...member } }, fn);
}

/**
 * Enters `{ system, reason }` from no scope or a system scope (the inner reason wins). Throws inside a tenant, since a
 * system scope would otherwise be a way to switch tenants.
 */
export function runAsSystem<T>(reason: string, fn: () => T): T {
  assertReason(reason, "runAsSystem");
  const current = tenantScopeStorage.getStore();
  if (current?.kind === "tenant") {
    throw new TenantScopeConflictError(
      `Cannot enter a system scope ("${reason}") from inside tenant ${current.tenantId}`,
    );
  }
  return tenantScopeStorage.run({ kind: "system", reason }, fn);
}

/**
 * Fresh system scope regardless of the current one. For opening shared long-lived I/O resources (a pooled
 * connection) whose callbacks run in the opening context and must never inherit a caller's tenant, for the one
 * user's work that spans their own tenants (`acrossUserTenants`, `inPersonalTenantOf`, a Semp chat's hand-off to a
 * space), which leaves the caller's tenant and enters each tenant of that user explicitly, and for the realtime
 * publish after a commit, which re-enters the caller's tenant without its member.
 */
export function runDetachedAsSystem<T>(reason: string, fn: () => T): T {
  assertReason(reason, "runDetachedAsSystem");
  return tenantScopeStorage.run({ kind: "system", reason }, fn);
}

/**
 * Called by every database access site. Without an active scope, `ALLDOTS_TENANT_SCOPE` (read per call) decides: unset,
 * empty or `strict` throws `TenantScopeMissingError`; `warn` logs `tenant_scope_missing` once per distinct stack and
 * returns `undefined`; anything else throws. `warn` is an operator escape hatch production must not set.
 */
export function enforceTenantScope(site: string): TenantScope | undefined {
  const scope = tenantScopeStorage.getStore();
  if (scope) return scope;

  const mode = process.env.ALLDOTS_TENANT_SCOPE;
  if (mode === undefined || mode === "" || mode === "strict") {
    throw new TenantScopeMissingError(`No tenant scope is active at ${site}`);
  }
  if (mode !== "warn") {
    throw new Error(`Unknown ALLDOTS_TENANT_SCOPE value "${mode}"; expected "warn" or "strict"`);
  }

  const stack = new Error().stack ?? "";
  if (!warnedStacks.has(stack)) {
    if (warnedStacks.size < MAX_REMEMBERED_STACKS) warnedStacks.add(stack);
    getScopeLogger().warn({ site, stack }, "tenant_scope_missing");
  }
  return undefined;
}

function assertReason(reason: string, fnName: string): void {
  if (typeof reason !== "string" || reason.length === 0) {
    throw new TypeError(`${fnName} requires a non-empty reason`);
  }
}
