import type { PoolClient } from "pg";
import { revokePushSubscriptionsForSession } from "../push/pushSubscriptionsStore.js";
import { lockUserTenantBinding } from "../tenancy/tenantsStore.js";
import { lockSessionDevice } from "./sessionDeviceLock.js";
import { createSession, revokeSessionsForDevice, type CreateSessionInput } from "./sessionsStore.js";
import { generateOpaqueToken } from "./token.js";
import type { SessionPlatform, SessionRow, UserRole } from "./types.js";

const SECONDS_PER_DAY = 60 * 60 * 24;

/** Idle TTL; each authenticated request slides expiry forward by this much. */
export const SESSION_IDLE_TTL_SECONDS_BY_PLATFORM: Record<SessionPlatform, number> = {
  ios: 90 * SECONDS_PER_DAY,
  macos: 90 * SECONDS_PER_DAY,
  android: 90 * SECONDS_PER_DAY,
  web: 30 * SECONDS_PER_DAY,
};

export type LoginDevice = Pick<
  CreateSessionInput,
  "deviceId" | "deviceName" | "deviceKind" | "osVersion" | "appVersion"
>;

export interface IssueSessionInput {
  userId: string;
  platform: SessionPlatform;
  userAgent?: string | null;
  /** Already validated; omitted leaves the session's device columns NULL. */
  device?: LoginDevice;
}

export interface IssuedSession {
  /** Only its hash is stored. */
  token: string;
  session: SessionRow;
  /** Read by the same locked query that re-checks the tenant. */
  role: UserRole;
}

/**
 * Issues a session for a user whose credential the caller already accepted, inside the caller's transaction:
 * 1. re-reads the tenant binding with `lockUserTenantBinding` and answers `null`, writing nothing, unless the tenant
 *    is active; a concurrent suspension is either seen here or waits and then revokes this session;
 * 2. with a `deviceId`, takes that installation's advisory lock, so overlapping sign-ins of one installation serialize;
 * 3. creates the session and revokes the installation's earlier sessions together with their push subscriptions.
 */
export async function issueSession(client: PoolClient, input: IssueSessionInput): Promise<IssuedSession | null> {
  const locked = await lockUserTenantBinding(client, input.userId);
  if (!locked || locked.status !== "active") return null;
  const deviceId = input.device?.deviceId ?? null;
  if (deviceId !== null) await lockSessionDevice(client, input.userId, deviceId);
  const { token, tokenHash } = generateOpaqueToken();
  const session = await createSession(client, {
    userId: input.userId,
    tokenHash,
    platform: input.platform,
    expiresAt: new Date(Date.now() + SESSION_IDLE_TTL_SECONDS_BY_PLATFORM[input.platform] * 1000),
    userAgent: input.userAgent,
    ...input.device,
  });
  if (deviceId !== null) {
    const replaced = await revokeSessionsForDevice(client, input.userId, deviceId, session.id);
    for (const sessionId of replaced) await revokePushSubscriptionsForSession(client, sessionId);
  }
  return { token, session, role: locked.role };
}
