import { createServer, type Server } from "node:http";
import { z } from "zod";
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect } from "vitest";
import { Pool, type PoolClient } from "pg";
import {
  CAPABILITY_IDS,
  fingerprintGuidanceDriftSubject,
  runAsSystem,
  runInTenant,
  type AiGatewayCompletionInput,
} from "@alldots/shared";
import {
  createRuntimeRolePool,
  createTestModuleItem,
  createTestProjectItem,
  createTestTenant,
  ensureFolderItem,
  ensureMailAccountSyncState,
  ensureMailFolderSyncState,
  getTenantZeroId,
  getTestPool,
  reconcileGmailAccount,
  gmailHistory,
  recentGmailListing,
  recordBackfill,
  recordReconcile,
  resetDatabase,
  UNGUARDED_MAIL_SYNC_PASS,
  enableAppModulesForTest,
  setAppModulesForTest,
  storeCredential,
  writeMailboxAddresses,
  type GmailMailClient,
} from "@alldots/data/testSupport";
import {
  agentGuidanceDriftFindingsStore,
  createActionRegistry,
  createAgentRun,
  CALENDAR_MODULE_ID,
  createChokePoint,
  createCoreTaskList,
  createHeartbeat,
  createInvite,
  createItemWithClient,
  createRelationWithClient,
  createPendingApprovalRequest,
  createSempChatThread,
  createUser,
  getDatabaseByModuleId,
  getUserById,
  listPropertiesByDatabase,
  updateItemWithClient,
  writeComputed,
  TRANSCRIPT_MEETING_NOTES_COMPUTED_KEY,
  TRANSCRIPT_SEGMENTS_COMPUTED_KEY,
  hashPassword,
  insertAgentRunEvent,
  insertValueLink,
  listPushSubscriptionsForUser,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  MailAuthFailedError,
  provisionTenant,
  raiseProblem,
  resolveMailModuleIds,
  type MailTransportMessage,
  revokeInvite,
  setProjectMcpGrantForAgentPage,
  upsertMcpToolRegistration,
  withTransaction,
  writeNotification,
  upsertMailServerSettings,
  type PasswordResetMailer,
  createExternalIdentityProviderRegistry,
} from "@alldots/data";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";
import { startTestOidcProvider, type TestOidcProvider } from "@alldots/data/testSupport/testOidcProvider";
import { CORE_TASK_NAMES, runOnce, type TaskList } from "@alldots/queue";
import { isBatchedRead } from "../batchReadHandler.js";
import { createDispatcher } from "../app.js";
import type { CustomRouteDependencies } from "../adapter/customRouteMount.js";
import { EXTERNAL_SIGN_IN_COOKIE_NAME, SESSION_COOKIE_NAME } from "../authHandler.js";
import { ROUTE_MATRIX, type RouteMatrixEntry } from "../routeMatrix.js";

/**
 * The world every tenant isolation file of the routes shares: a server on the runtime role, tenants A and B, the
 * helpers that drive them and the case tables. The files that run the cases are `tenantIsolationRoutes.test.ts`,
 * `tenantIsolationMcpOperations.test.ts` and `tenantIsolationSpaceRoutes<k>.test.ts`.
 */

export const SETUP_TOKEN = "tenant-isolation-setup-token";
const EXAMPLE_ID = "00000000-0000-0000-0000-000000000000";
export const MAILBOX_PASSWORD = "isolation-mailbox-password";
export const REFUSED_MAILBOX_PASSWORD = "isolation-refused-mailbox-password";
export const REPLACED_MAILBOX_PASSWORD = "isolation-replaced-mailbox-password";

/**
 * The mail server accepts every login except `REFUSED_MAILBOX_PASSWORD`, so no case reaches a real
 * server.
 */
const MAILBOX_PASSWORD_DEPENDENCIES: CustomRouteDependencies = {
  mailServerClients: {
    verifyPassword: async (input) => {
      if (input.password === REFUSED_MAILBOX_PASSWORD) throw new MailAuthFailedError();
      return {
        imap: { host: input.imapHost ?? "imap.mail.me.com", port: 993, security: "tls" },
        smtp: { host: input.smtpHost ?? "smtp.mail.me.com", port: 465, security: "tls" },
        folders: null,
      };
    },
  },
  // The password replacement restarts the hosted live sync after its commit; this process hosts none.
  mailLiveSync: {
    stopMailbox: async () => {},
    restartAccount: async () => {},
  },
};
/**
 * Names every task `THREAD_TASK_AI_NAME` and records its requests, so a case can tell which
 * threads' text reached the model.
 */
export const THREAD_TASK_AI_NAME = "Isolation thread task";
export const threadTaskGatewayCalls: AiGatewayCompletionInput[] = [];
const THREAD_TASK_DEPENDENCIES: CustomRouteDependencies = {
  aiGateway: {
    async complete(input) {
      threadTaskGatewayCalls.push(input);
      return { content: { name: THREAD_TASK_AI_NAME }, usage: { inputTokens: 1, outputTokens: 1 } };
    },
  },
};
const tmpBlobDir = join(tmpdir(), `alldots-test-blobs-isolation-${randomUUID()}`);
export const filesStorage = new LocalFsBlobStorageWriter(join(tmpBlobDir, "files"));
/** Records every message it is asked to deliver, so a case can tell whose mail reached it. */
export const deliveredMail: MailTransportMessage[] = [];
const MAIL_SEND_DEPENDENCIES: CustomRouteDependencies = {
  mailServerClients: {
    ...MAILBOX_PASSWORD_DEPENDENCIES.mailServerClients,
    send: {
      transports: {
        forMailbox: async () => ({
          async send(message) {
            deliveredMail.push(message);
            return {};
          },
        }),
      },
      attachmentStorage: { files: filesStorage, mailAttachments: filesStorage },
    },
  },
};
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

/**
 * The provider refuses every authorization code, so a case gets as far as the provider call and
 * none reaches a real provider.
 */
const MAIL_OAUTH_DEPENDENCIES: CustomRouteDependencies = {
  oauth: {
    gmail: { clientId: "isolation-gmail-client", clientSecret: "isolation-gmail-secret" },
    redirectBaseUrl: "https://app.example.test",
  },
  outboundHttp: async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }),
};

export let adminPool: Pool;
export let pool: Pool;
let speechGuardPool: Pool;
let server: Server;
let baseUrl: string;
let identityProvider: TestOidcProvider | undefined;
const originalScopeMode = process.env.ALLDOTS_TENANT_SCOPE;

export interface Caller {
  headers: Record<string, string>;
}

export interface Answer {
  status: number;
  text: string;
  headers: Record<string, string>;
}

/**
 * Headers that differ per request or connection whatever the row. `content-length` is left out
 * because masking a value of a different length would change it; the body is compared itself.
 */
const IGNORED_HEADERS: ReadonlySet<string> = new Set(["date", "connection", "keep-alive", "content-length"]);

export interface Request {
  method: string;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
}

/** A request without a `body` argument sends no body at all. */
function requestOf(method: string) {
  return (path: string, body?: unknown): Request => (body === undefined ? { method, path } : { method, path, body });
}
export const GET = requestOf("GET");
export const POST = requestOf("POST");
export const PUT = requestOf("PUT");
export const PATCH = requestOf("PATCH");
export const DELETE = requestOf("DELETE");

export interface Member extends Caller {
  userId: string;
  email: string;
  password: string;
  token: string;
  sessionId: string;
}

export interface TenantFixture {
  tenantId: string;
  member: Member;
  secondSession: Member;
  webSession: Member;
  databaseId: string;
  targetDatabaseId: string;
  archivedDatabaseId: string;
  propertyId: string;
  propertyKey: string;
  relationPropertyId: string;
  relationPropertyKey: string;
  viewId: string;
  curatedViewId: string;
  itemId: string;
  targetItemId: string;
  itemVersion: string;
  trashedItemId: string;
  fileItemId: string;
  fileContent: string;
  recordingContent: string;
  blobId: string;
  /** The value its ETag is derived from. */
  blobContentHash: string;
  projectItemId: string;
  heartbeatId: string;
  notificationId: string;
  agentRunId: string;
  sempThreadId: string;
  /** A bigint, so it is not in `ids`: as a substring it would match any digit. */
  agentRunEventId: string;
  approvalRequestId: string;
  mcpServerItemId: string;
  mcpToolRegistrationId: string;
  transcriptItemId: string;
  proposalItemId: string;
  /** Target of the removal-impact route. */
  mailboxItemId: string;
  pushSubscriptionId: string;
  pushDeviceToken: string;
  exportId: string;
  graphSubscriptionId: string;
  googleCalendarChannelId: string;
  graphCalendarSubscriptionId: string;
  /**
   * Every recorded id except `agentRunEventId`, plus every database the tenant can list (its seeded
   * system databases included).
   */
  ids: string[];
  /** `ids` without users, sessions, push subscriptions and the Graph subscription. */
  tenantRowIds: string[];
}

export let a: TenantFixture;
export let b: TenantFixture;
let admin: Member;
/** A member of a third tenant, the target of the admin account-lifecycle routes. */
export let adminTarget: Member;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readString(text: string, ...path: string[]): string {
  let value: unknown = JSON.parse(text);
  for (const key of path) {
    if (!isRecord(value)) throw new Error(`expected an object at '${key}' in ${text}`);
    value = value[key];
  }
  if (typeof value !== "string") throw new Error(`expected a string at '${path.join(".")}' in ${text}`);
  return value;
}

export function readNumber(text: string, field: string): number {
  const body: unknown = JSON.parse(text);
  if (!isRecord(body)) throw new Error(`expected a JSON object in ${text}`);
  const value = body[field];
  if (typeof value !== "number") throw new Error(`expected a number at '${field}' in ${text}`);
  return value;
}

export function approvalRequestRead(id: string): Request {
  return GET(`/api/approval-requests/${id}`);
}

export function readIdArray(text: string, field: string): string[] {
  const body: unknown = JSON.parse(text);
  if (!isRecord(body)) throw new Error(`expected a JSON object in ${text}`);
  const rows = body[field];
  if (!Array.isArray(rows)) throw new Error(`expected '${field}' to be an array in ${text}`);
  return rows.map((row) => {
    if (!isRecord(row) || typeof row.id !== "string") throw new Error(`expected an id on every '${field}' row`);
    return row.id;
  });
}

export function restoreStatuses(text: string): Array<{ id: string; status: string }> {
  const body: unknown = JSON.parse(text);
  if (!isRecord(body) || !Array.isArray(body.results)) throw new Error(`expected a results array in ${text}`);
  return body.results.map((result: unknown) => {
    if (!isRecord(result) || typeof result.id !== "string" || typeof result.status !== "string")
      throw new Error(`expected an id and a status on every result in ${text}`);
    return { id: result.id, status: result.status };
  });
}

/** Strict enforcement requires a tenant scope on the runtime-role pool. */
export function inTenantTransaction<T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return runInTenant(tenantId, () => withTransaction(pool, fn));
}

/**
 * The two messages are inserted by SQL in the shape `insertSempUserTurn` and `startSempMessageTurn`
 * leave them, because the production writer queues a worker job this case must not leave behind.
 * Undone by `removeScopedReply`.
 */
export async function seedScopedReply(tenantId: string, userId: string) {
  return inTenantTransaction(tenantId, async (client) => {
    const threadId = await createSempChatThread(client);
    const run = await createAgentRun(client, {
      triggeredBy: "user",
      unit: "session",
      task: "message scope probe",
      userId,
      threadId,
    });
    const event = await insertAgentRunEvent(client, run.id, "turn_start", { kind: "turn_start" });
    const user = await client.query<{ id: string }>(
      "INSERT INTO semp_messages (thread_id, role, text) VALUES ($1, 'user', 'scope probe') RETURNING id",
      [threadId],
    );
    const assistant = await client.query<{ id: string }>(
      `INSERT INTO semp_messages (thread_id, role, reply_to_message_id, agent_run_id, event_from_id, status)
       VALUES ($1, 'assistant', $2, $3, $4, 'running') RETURNING id`,
      [threadId, user.rows[0]?.id, run.id, event.id],
    );
    const messageId = assistant.rows[0]?.id;
    if (messageId === undefined) throw new Error("The scoped reply was not inserted");
    return { threadId, runId: run.id, messageId, eventId: event.id };
  });
}

export async function removeScopedReply(seeded: { threadId: string; runId: string }): Promise<void> {
  await adminPool.query("DELETE FROM semp_threads WHERE id = $1", [seeded.threadId]);
  await adminPool.query("DELETE FROM agent_run_events WHERE agent_run_id = $1", [seeded.runId]);
  const removed = await adminPool.query("DELETE FROM agent_runs WHERE id = $1", [seeded.runId]);
  expect(removed.rowCount).toBe(1);
}

/** Invitations are global, so no tenant scope applies. */
export function revokedInvitationToken(invitedBy: string): Promise<string> {
  return runAsSystem("isolation test invitation", () =>
    withTransaction(pool, async (client) => {
      const created = await createInvite(client, {
        email: `${randomUUID()}@example.test`,
        invitedBy,
        appBaseUrl: "https://app.example.test",
        mailer: null,
      });
      await revokeInvite(client, created.invite.id);
      return new URL(created.inviteUrl).hash.replace("#token=", "");
    }),
  );
}

export function startExternalLink(session: Member): Promise<Answer> {
  return send(session, POST("/api/auth/external/start", { provider: "google", purpose: "link", platform: "web" }));
}

/**
 * The subject of the member's Google identity, linked through the web link flow by the first case that needs one: an
 * account links at most one identity per provider, and the cases share the fixture.
 */
export async function linkExternalIdentity(tenant: TenantFixture): Promise<string> {
  const provider = identityProvider;
  if (!provider) throw new Error("the test identity provider is not running");
  const [existing] = await externalIdentitiesOf(tenant.member.userId);
  if (existing) return existing.subject;
  const subject = `isolation-${randomUUID()}`;
  const linkStart = await startExternalLink(tenant.webSession);
  provider.setNextIdToken({ sub: subject });
  const linkRedirect = await provider.authorize(readString(linkStart.text, "authorizeUrl"));
  const linked = await send(null, {
    ...GET(`/api/auth/external/callback${linkRedirect.search}`),
    headers: { Cookie: `${EXTERNAL_SIGN_IN_COOKIE_NAME}=${bindingOf(linkStart)}` },
  });
  expect(linked.headers.location).toBe("https://app.example.test/?page=external-sign-in&result=linked");
  return subject;
}

/** The member's linked identities, a global identity table read as the superuser. */
export async function externalIdentitiesOf(userId: string): Promise<{ id: string; subject: string }[]> {
  const { rows } = await adminPool.query<{ id: string; subject: string }>(
    "SELECT id, subject FROM user_external_identities WHERE user_id = $1 ORDER BY created_at, id",
    [userId],
  );
  return rows;
}

export async function externalHandoffFor(tenant: TenantFixture, verifier: string): Promise<string> {
  const provider = identityProvider;
  if (!provider) throw new Error("the test identity provider is not running");
  const subject = await linkExternalIdentity(tenant);
  const signInStart = await send(
    null,
    POST("/api/auth/external/start", {
      provider: "google",
      purpose: "signIn",
      platform: "ios",
      handoffChallenge: createHash("sha256").update(verifier).digest("base64url"),
    }),
  );
  provider.setNextIdToken({ sub: subject });
  const signInRedirect = await provider.authorize(readString(signInStart.text, "authorizeUrl"));
  const handedOff = await send(null, GET(`/api/auth/external/callback${signInRedirect.search}`));
  const code = new URL(handedOff.headers.location ?? "alldots://sign-in").searchParams.get("handoff");
  if (!code) throw new Error(`expected a handoff code: ${handedOff.status} ${handedOff.headers.location}`);
  return code;
}

/**
 * Starts an app's link for the tenant's iOS member, lets the provider answer for a new subject and presents the
 * redirect to the callback, which answers the completion code, unredeemed.
 */
export async function externalCompletionFor(tenant: TenantFixture, verifier: string): Promise<string> {
  const provider = identityProvider;
  if (!provider) throw new Error("the test identity provider is not running");
  const started = await send(
    tenant.member,
    POST("/api/auth/external/start", {
      provider: "google",
      purpose: "link",
      platform: "ios",
      handoffChallenge: createHash("sha256").update(verifier).digest("base64url"),
    }),
  );
  expect(started.status).toBe(200);
  provider.setNextIdToken({ sub: `isolation-${randomUUID()}` });
  const redirected = await provider.authorize(readString(started.text, "authorizeUrl"));
  const answered = await send(null, GET(`/api/auth/external/callback${redirected.search}`));
  const code = new URL(answered.headers.location ?? "alldots://sign-in").searchParams.get("completion");
  if (!code) throw new Error(`expected a completion code: ${answered.status} ${answered.headers.location}`);
  return code;
}

/** A global identity table, read as the superuser. */
export async function externalSignInHandoffsOf(userId: string): Promise<{ used: boolean }[]> {
  const { rows } = await adminPool.query<{ used: boolean }>(
    "SELECT used_at IS NOT NULL AS used FROM external_sign_in_handoffs WHERE user_id = $1 ORDER BY created_at",
    [userId],
  );
  return rows;
}

export function bindingOf(started: Answer): string {
  const match = started.headers["set-cookie"]?.match(new RegExp(`${EXTERNAL_SIGN_IN_COOKIE_NAME}=([^;]+)`));
  if (!match?.[1]) throw new Error(`expected a binding cookie: ${started.status} ${started.text}`);
  return match[1];
}

export function startedState(started: Answer): string {
  const state = new URL(readString(started.text, "authorizeUrl")).searchParams.get("state");
  if (!state) throw new Error(`expected a state in ${started.text}`);
  return state;
}

/** A global identity table, read as the superuser. */
export async function externalSignInStatesOf(userId: string): Promise<{ session_id: string | null; used: boolean }[]> {
  const { rows } = await adminPool.query<{ session_id: string | null; used: boolean }>(
    "SELECT session_id, used_at IS NOT NULL AS used FROM external_sign_in_states WHERE user_id = $1 ORDER BY created_at",
    [userId],
  );
  return rows;
}

/** Read as the superuser so the count sees every tenant. */
export async function tenantCount(): Promise<number> {
  const { rows } = await adminPool.query<{ n: number }>("SELECT count(*)::int AS n FROM tenants");
  return rows[0]?.n ?? -1;
}

let readingThroughBatch = false;

/** From now on in this file, `send` carries every read a batch runs as the one entry of a batch. */
export function readThroughBatch(): void {
  readingThroughBatch = true;
}

/** The request as the entry of a batch, or `null` for one a batch does not carry. */
function batchEntryOf(request: Request): Record<string, unknown> | null {
  if (!readingThroughBatch || request.headers !== undefined) return null;
  if (request.body !== undefined && !isRecord(request.body)) return null;
  const [, spaceId, inner] = /^\/api\/spaces\/([^/]+)(\/api\/.*)$/.exec(request.path) ?? [];
  const path = inner ?? request.path;
  if (!isBatchedRead(request.method, new URL(path, "http://localhost").pathname)) return null;
  return { tenant: spaceId ?? "personal", method: request.method, path, body: request.body };
}

async function sendInBatch(caller: Caller, entry: Record<string, unknown>): Promise<Answer> {
  const answer = await sendAlone(caller, POST("/api/batch-read", { entries: [entry] }));
  if (answer.status !== 200) return answer;
  const parsed: unknown = JSON.parse(answer.text);
  const [only] = isRecord(parsed) && Array.isArray(parsed.entries) ? parsed.entries : [];
  if (!isRecord(only) || typeof only.status !== "number") throw new Error(`no entry in ${answer.text}`);
  return {
    status: only.status,
    text: only.body === null ? "" : JSON.stringify(only.body),
    headers: typeof only.etag === "string" ? { etag: only.etag } : {},
  };
}

export async function send(caller: Caller | null, request: Request): Promise<Answer> {
  const entry = caller === null ? null : batchEntryOf(request);
  return caller !== null && entry !== null ? sendInBatch(caller, entry) : sendAlone(caller, request);
}

async function sendAlone(caller: Caller | null, request: Request): Promise<Answer> {
  const headers: Record<string, string> = { ...(caller?.headers ?? {}), ...(request.headers ?? {}) };
  let body: string | Buffer | undefined;
  if (request.body !== undefined) {
    headers["Content-Type"] ??= "application/json";
    body =
      typeof request.body === "string" || Buffer.isBuffer(request.body) ? request.body : JSON.stringify(request.body);
  }
  // A redirect is part of the answer compared, never followed.
  const res = await fetch(`${baseUrl}${request.path}`, { method: request.method, headers, body, redirect: "manual" });
  const responseHeaders: Record<string, string> = {};
  res.headers.forEach((value, name) => {
    if (!IGNORED_HEADERS.has(name)) responseHeaders[name] = value;
  });
  return { status: res.status, text: await res.text(), headers: responseHeaders };
}

/** `POST /api/blobs` stores only bytes whose type it recognises. */
export function pngBytesOf(text: string): Buffer {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(text)]);
}

export async function sendOk(caller: Caller, request: Request): Promise<string> {
  const answer = await send(caller, request);
  if (answer.status < 200 || answer.status >= 300) {
    throw new Error(`${request.method} ${request.path} answered ${answer.status}: ${answer.text}`);
  }
  return answer.text;
}

/** Every occurrence of a requested value, in the body and the headers, is replaced with `<id>`. */
export function masked(answer: Answer, values: readonly string[]): Answer {
  const mask = (text: string): string => values.reduce((acc, value) => acc.split(value).join("<id>"), text);
  return {
    status: answer.status,
    text: mask(answer.text),
    headers: Object.fromEntries(Object.entries(answer.headers).map(([name, value]) => [name, mask(value)])),
  };
}

/** `random` holds one fresh UUID per foreign value. Returns the foreign answer. */
export async function expectForeignLikeRandom(
  caller: Caller | null,
  foreign: readonly string[],
  build: (values: readonly string[]) => Request,
): Promise<Answer> {
  const random = foreign.map(() => randomUUID());
  const foreignAnswer = await send(caller, build(foreign));
  const randomAnswer = await send(caller, build(random));
  // Soft, so a case with several variants reports every one that leaks.
  expect.soft(masked(foreignAnswer, foreign)).toEqual(masked(randomAnswer, random));
  return foreignAnswer;
}

/** `expectForeignLikeRandom` where the shared answer is the 404 of an unknown row. */
export async function expectForeign404(
  caller: Caller | null,
  foreign: readonly string[],
  build: (values: readonly string[]) => Request,
): Promise<Answer> {
  const answer = await expectForeignLikeRandom(caller, foreign, build);
  expect(answer.status).toBe(404);
  return answer;
}

/** An anonymous request naming A's email answers exactly like one naming an unknown email. */
export async function expectAEmailLikeUnknown(build: (email: string) => Request): Promise<void> {
  const unknownEmail = `${randomUUID()}@example.test`;
  const known = await send(null, build(a.member.email));
  const unknown = await send(null, build(unknownEmail));
  expect(masked(known, [a.member.email])).toEqual(masked(unknown, [unknownEmail]));
}

/** The personal form of a calendar feed link route is a 404 for every caller, and makes no link. */
export async function expectFeedLinkRoutePersonalFormRefused(request: Request): Promise<void> {
  for (const tenant of [a, b]) {
    const answer = await send(tenant.member, request);
    expect([tenant.member.email, answer.status]).toEqual([tenant.member.email, 404]);
    const { rows } = await adminPool.query<{ n: string }>(
      "SELECT count(*) AS n FROM space_calendar_feeds WHERE user_id = $1",
      [tenant.member.userId],
    );
    expect(rows[0]?.n).toBe("0");
  }
}

/** The personal form of a calendar write-through route is a 404 for every caller, and switches nothing on. */
export async function expectWriteThroughRoutePersonalFormRefused(request: Request): Promise<void> {
  for (const tenant of [a, b]) {
    const answer = await send(tenant.member, request);
    expect([tenant.member.email, answer.status]).toEqual([tenant.member.email, 404]);
    const { rows } = await adminPool.query<{ n: string }>(
      "SELECT count(*) AS n FROM tenant_memberships WHERE user_id = $1 AND calendar_write_through",
      [tenant.member.userId],
    );
    expect(rows[0]?.n).toBe("0");
  }
}

/** `text` holds every one of `present` and none of `absent`. */
export function expectText(text: string, present: readonly string[], absent: readonly string[]): void {
  expect({
    missing: present.filter((value) => !text.includes(value)),
    leaked: absent.filter((value) => text.includes(value)),
  }).toEqual({ missing: [], leaked: [] });
}

export function expectNoneOf(text: string, ids: readonly string[], what: string): void {
  const leaked = ids.filter((id) => text.includes(id));
  expect(leaked, `${what} contains ids it must not`).toEqual([]);
}

/** Also requires every one of `ownIds`, so an empty answer cannot pass for the wrong reason. */
export async function expectExcludesA(
  caller: Caller,
  request: Request,
  ownIds: readonly string[] = [],
  moreIdsOfA: readonly string[] = [],
): Promise<Answer> {
  const answer = await send(caller, request);
  const what = `${request.method} ${request.path}`;
  expect(answer.status, `${what}: ${answer.text}`).toBeLessThan(300);
  expectNoneOf(answer.text, [...a.ids, ...moreIdsOfA], what);
  expect(
    ownIds.filter((id) => !answer.text.includes(id)),
    `${what} is missing B's own rows`,
  ).toEqual([]);
  return answer;
}

function aStateReads(): Request[] {
  return [
    GET("/api/databases?limit=200"),
    GET(`/api/databases/${a.databaseId}`),
    GET(`/api/databases/${a.targetDatabaseId}`),
    GET(`/api/databases/${a.archivedDatabaseId}`),
    GET(`/api/databases/${a.databaseId}/properties`),
    GET(`/api/databases/${a.targetDatabaseId}/properties`),
    GET(`/api/views?limit=200`),
    GET(`/api/views/${a.viewId}`),
    GET(`/api/views/${a.curatedViewId}`),
    POST(`/api/views/${a.curatedViewId}/query`, {}),
    POST(`/api/databases/${a.databaseId}/query`, {}),
    POST(`/api/databases/${a.databaseId}/query`, { inTrash: true }),
    POST(`/api/databases/${a.targetDatabaseId}/query`, {}),
    GET(`/api/items/${a.itemId}`),
    GET(`/api/items/${a.targetItemId}`),
    GET(`/api/items/${a.fileItemId}`),
    GET(`/api/items/${a.mcpServerItemId}`),
    GET(`/api/items/${a.transcriptItemId}`),
    GET(`/api/items/${a.proposalItemId}`),
    GET(`/api/items/${a.projectItemId}`),
    GET(`/api/blobs/${a.blobId}`),
    GET("/api/notifications/unread"),
    GET("/api/approval-requests"),
    GET(`/api/agent-runs/${a.agentRunId}`),
    GET(`/api/projects/${a.projectItemId}/mcp-grants`),
    GET(`/api/mail/mailboxes`),
    GET(`/api/mail/mailboxes/${a.mailboxItemId}`),
    GET(`/api/transcripts/${a.transcriptItemId}/speakers`),
    GET(`/api/transcripts/${a.transcriptItemId}`),
    GET("/api/account/exports"),
  ];
}

/** Also covers the heartbeats, run events, relation edges and push subscriptions no route lists. */
async function readAState(): Promise<string[]> {
  const lines = await Promise.all(
    aStateReads().map(async (request) => {
      const answer = await send(a.member, request);
      return `${request.method} ${request.path} ${JSON.stringify(request.body ?? null)} -> ${answer.status} ${answer.text}`;
    }),
  );
  const rows = await inTenantTransaction(a.tenantId, async (client) => {
    const heartbeats = await client.query<{ id: string; name: string; enabled: boolean }>(
      "SELECT id, name, enabled FROM project_heartbeats ORDER BY id",
    );
    const events = await client.query<{ id: string; kind: string }>(
      "SELECT id, kind FROM agent_run_events ORDER BY id",
    );
    const relations = await client.query<{ item_a: string; item_b: string; metadata: unknown }>(
      "SELECT item_a, item_b, metadata FROM item_relations ORDER BY item_a, item_b",
    );
    return { heartbeats: heartbeats.rows, events: events.rows, relations: relations.rows };
  });
  lines.push(`heartbeats ${JSON.stringify(rows.heartbeats)}`);
  lines.push(`agent run events ${JSON.stringify(rows.events)}`);
  lines.push(`relations ${JSON.stringify(rows.relations)}`);
  lines.push(...(await readAAccountState()));
  return lines;
}

async function readAAccountState(): Promise<string[]> {
  const lines: string[] = [];
  for (const session of [a.member, a.secondSession, a.webSession]) {
    const answer = await send(session, GET("/api/auth/session"));
    lines.push(`session ${session.sessionId} -> ${answer.status}`);
  }
  const subscriptions = await runInTenant(a.tenantId, () => listPushSubscriptionsForUser(pool, a.member.userId));
  lines.push(
    `push ${JSON.stringify(subscriptions.map((s) => ({ id: s.id, revokedAt: s.revokedAt, deviceToken: s.deviceToken })))}`,
  );
  return lines;
}

export async function expectAAccountActive(): Promise<void> {
  const lines = await readAAccountState();
  for (const session of [a.member, a.secondSession, a.webSession]) {
    expect(lines).toContain(`session ${session.sessionId} -> 200`);
  }
  const subscriptions = await runInTenant(a.tenantId, () => listPushSubscriptionsForUser(pool, a.member.userId));
  const current = subscriptions.find((subscription) => subscription.id === a.pushSubscriptionId);
  expect(current && { revokedAt: current.revokedAt, userId: current.userId }).toEqual({
    revokedAt: null,
    userId: a.member.userId,
  });
}

/** A user's address and email change tokens, oldest first; global identity tables read in the system scope. */
export async function emailChangeStateOf(
  userId: string,
): Promise<{ email: string; tokens: Array<{ newEmail: string; open: boolean }> }> {
  return runAsSystem("isolation test email change read", async () => {
    const user = await getUserById(pool, userId);
    if (!user) throw new Error(`no user ${userId}`);
    const { rows } = await pool.query<{ new_email: string; open: boolean }>(
      `SELECT new_email, consumed_at IS NULL AS open FROM email_change_tokens WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    );
    return { email: user.email, tokens: rows.map((row) => ({ newEmail: row.new_email, open: row.open })) };
  });
}

export async function leavesAUnchanged(body: () => Promise<void>): Promise<void> {
  const before = await readAState();
  await body();
  expect(await readAState()).toEqual(before);
}

interface SpaceOfA {
  id: string;
  invitationId: string;
}

let spaceOfAFixture: SpaceOfA | undefined;

/** A's space with its owner membership and one pending invitation of an address nobody in this test holds. */
async function spaceOwnedByA(): Promise<SpaceOfA> {
  if (spaceOfAFixture) return spaceOfAFixture;
  const { spaceId: id } = await createSeededSpace(pool, {
    ownerUserId: a.member.userId,
    name: "A's members space",
    project: true,
  });
  await sendOk(
    a.member,
    POST(`/api/spaces/${id}/invitations`, { email: `${randomUUID()}@example.test`, role: "viewer" }),
  );
  const listed = z
    .object({ invitations: z.array(z.object({ id: z.string() })) })
    .parse(JSON.parse(await sendOk(a.member, GET(`/api/spaces/${id}/invitations`))));
  const invitationId = listed.invitations[0]?.id;
  if (invitationId === undefined) throw new Error("A's invitation was not listed");
  spaceOfAFixture = { id, invitationId };
  return spaceOfAFixture;
}

/** The membership, invitation and profile rows of a space, read as the superuser. */
async function spaceStateOf(spaceId: string): Promise<string> {
  const members = await adminPool.query(
    "SELECT user_id, role, state FROM tenant_memberships WHERE tenant_id = $1 ORDER BY user_id",
    [spaceId],
  );
  const invitations = await adminPool.query(
    "SELECT id, email, role, accepted_at, declined_at, revoked_at FROM space_invitations WHERE tenant_id = $1 ORDER BY id",
    [spaceId],
  );
  const profile = await adminPool.query("SELECT name, locale, color, icon FROM space_profiles WHERE tenant_id = $1", [
    spaceId,
  ]);
  return JSON.stringify({ members: members.rows, invitations: invitations.rows, profile: profile.rows });
}

/**
 * The row count and a digest of the rows the tenants have in every table with a `tenant_id`, read as the superuser: a
 * refused request must leave all of them alone.
 */
export async function tenantRowsFootprint(tenantIds: readonly string[]): Promise<Record<string, unknown>> {
  const tables = await adminPool.query<{ name: string }>(
    `SELECT c.oid::regclass::text AS name
       FROM pg_class c
       JOIN pg_attribute t ON t.attrelid = c.oid AND t.attname = 'tenant_id' AND NOT t.attisdropped
      WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
      ORDER BY name`,
  );
  // The names come from the catalog, quoted by `regclass`, never from a caller.
  const statement = tables.rows
    .map(
      ({ name }) =>
        `SELECT '${name}' AS name, count(*)::int AS rows,
           md5(coalesce(string_agg(to_jsonb(t)::text, ',' ORDER BY to_jsonb(t)::text), '')) AS digest
         FROM ${name} t WHERE tenant_id = ANY($1::uuid[])`,
    )
    .join(" UNION ALL ");
  const { rows } = await adminPool.query<{ name: string; rows: number; digest: string }>(statement, [tenantIds]);
  expect(rows.map((row) => row.name)).toEqual(
    expect.arrayContaining(["items", "tenant_memberships", "space_profiles"]),
  );
  return Object.fromEntries(rows.map((row) => [row.name, { rows: row.rows, digest: row.digest }]));
}

/** B's request must also leave the membership and invitation rows of A's space as they were. */
export async function leavesSpaceOfAUnchanged(body: (space: SpaceOfA) => Promise<void>): Promise<void> {
  const space = await spaceOwnedByA();
  const before = await spaceStateOf(space.id);
  await body(space);
  expect(await spaceStateOf(space.id)).toEqual(before);
}

/**
 * So a case that sends an invitation does not depend on whether "set self person" ran before it.
 */
export async function linkOwnPerson(tenant: TenantFixture): Promise<void> {
  const personId = await createItemAs(tenant, "people", { name: "Organizer probe" });
  await sendOk(tenant.member, PUT("/api/auth/self-person", { personId }));
}

/** An open inbox proposal card; `properties` override or add to the defaults, every one as a system key. */
export async function createProposalCard(
  client: PoolClient,
  properties: Record<string, unknown> = {},
): Promise<string> {
  const all = { kind: "inbox", status: "proposed", proposal: null, ...properties };
  const database = await moduleDatabase(client, "processingProposals");
  const card = await createItemWithClient(
    client,
    { databaseId: database.id, properties: all },
    { allowedSystemKeys: Object.keys(all) },
  );
  return card.id;
}

/** Seeded per case, so a case that changes a card changes none of the rows A and B share. */
export function seedProposalCard(tenant: TenantFixture, properties: Record<string, unknown> = {}): Promise<string> {
  return inTenantTransaction(tenant.tenantId, (client) => createProposalCard(client, properties));
}

/** The same assistant proposal of one task, as both the effective and the assistant envelope. */
export async function seededTaskProposal(tenant: TenantFixture) {
  const envelope = {
    entityKind: "database",
    target: await databaseIdFor(tenant.tenantId, "tasks"),
    properties: { name: "Seeded task" },
  };
  return { proposal: envelope, aiProposal: envelope };
}

/** A pending approval of a fresh heartbeat run of the tenant's member. */
export function seedPendingApproval(tenant: TenantFixture, task: string): Promise<string> {
  return runInTenant(tenant.tenantId, async () => {
    const run = await createAgentRun(pool, { triggeredBy: "heartbeat", task, userId: tenant.member.userId });
    const approval = await createPendingApprovalRequest(pool, {
      agentRunId: run.id,
      toolName: "probe",
      riskClass: "unclassified",
      payload: { mcpToolRegistrationId: randomUUID(), mcpServerItemId: randomUUID(), args: {} },
      resourceSnapshot: { kind: "test", resourceId: "test", sha256: null },
    });
    return approval.id;
  });
}

/** A rejected card is not open, so the "inbox cards" case never counts it. */
export function rejectProposalCard(tenant: TenantFixture, cardId: string): Promise<void> {
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const cards = await moduleDatabase(client, "processingProposals");
    await updateItemWithClient(
      client,
      { databaseId: cards.id, itemId: cardId, propertiesPatch: { status: "rejected" } },
      { allowedSystemKeys: ["status"] },
    );
  });
}

export async function createInboxItem(client: PoolClient, text: string): Promise<string> {
  const inbox = await moduleDatabase(client, "inbox");
  const item = await createItemWithClient(client, {
    databaseId: inbox.id,
    properties: { date: "2026-08-28", time: "09:00", text },
  });
  return item.id;
}

export async function createInboxType(client: PoolClient, name: string): Promise<string> {
  const types = await moduleDatabase(client, "inboxItemTypes");
  const type = await createItemWithClient(client, {
    databaseId: types.id,
    properties: { name, emoji: "☑️", status: "active", processingMethod: "pageContent" },
  });
  return type.id;
}

/** The `sourceInbox` edge the inbox pipeline writes from a card to its inbox item. */
export async function linkProposalSource(client: PoolClient, cardId: string, sourceId: string): Promise<void> {
  const cards = await moduleDatabase(client, "processingProposals");
  const property = (await listPropertiesByDatabase(client, cards.id)).find(({ key }) => key === "sourceInbox");
  if (!property) throw new Error("no 'sourceInbox' property");
  await createRelationWithClient(
    client,
    { relationPropertyId: property.id, callerItemId: cardId, targetItemId: sourceId },
    { ownerProcess: "processingProposals" },
  );
}

/**
 * B's `request` on a card of A answers like a random id and leaves it unchanged. `owner`'s request
 * on its own card then answers 200 and passes `check`, and A's card is still unchanged. Both cards
 * are rejected at the end.
 */
export async function expectProposalCardRoute(options: {
  seed: (tenant: TenantFixture) => Promise<string>;
  owner: TenantFixture;
  request: (cardId: string) => Request;
  check: (text: string) => void;
}): Promise<void> {
  const [own, foreign] = [await options.seed(options.owner), await options.seed(a)];
  const readCard = () => sendOk(a.member, GET(`/api/items/${foreign}`));
  const foreignBefore = await readCard();
  await leavesAUnchanged(async () => {
    await expectForeign404(b.member, [foreign], ([id]) => options.request(id!));
  });
  expect(await readCard()).toBe(foreignBefore);

  const answer = await send(options.owner.member, options.request(own));
  expect(answer.status, answer.text).toBe(200);
  options.check(answer.text);
  expect(await readCard()).toBe(foreignBefore);
  await Promise.all([rejectProposalCard(options.owner, own), rejectProposalCard(a, foreign)]);
}

export interface SeededSubpage {
  hostItemId: string;
  pageItemId: string;
}

/** Seeded per case, so a case that needs a page changes none of the rows A and B share. */
export async function seedSubpage(tenant: TenantFixture): Promise<SeededSubpage> {
  const hostItemId = readString(
    await sendOk(tenant.member, POST(`/api/databases/${tenant.databaseId}/items`, { properties: {} })),
    "id",
  );
  const created = await sendOk(
    tenant.member,
    POST(`/api/items/${hostItemId}/page/subpages`, { title: "Isolation page" }),
  );
  const page = z.object({ pages: z.array(z.object({ pageItemId: z.string() })).length(1) }).parse(JSON.parse(created))
    .pages[0];
  if (!page) throw new Error("expected one created page");
  return { hostItemId, pageItemId: page.pageItemId };
}

/** For a host seeded by `seedSubpage` this is the `page` block of its subpage. */
export async function firstBlockIdOfPage(member: TenantFixture["member"], hostItemId: string): Promise<string> {
  const read = await sendOk(member, GET(`/api/items/${hostItemId}/page`));
  const block = z.object({ blocks: z.array(z.object({ id: z.string() })).min(1) }).parse(JSON.parse(read)).blocks[0];
  if (!block) throw new Error("expected the page block of the host");
  return block.id;
}

// ---------------------------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------------------------

/** A web session's token comes back only in its cookie. */
export async function signIn(email: string, password: string, platform: "ios" | "web"): Promise<Member> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, platform }),
  });
  const text = await res.text();
  if (res.status !== 200) throw new Error(`login answered ${res.status}: ${text}`);
  let token: string;
  if (platform === "web") {
    const cookie = res.headers.get("set-cookie") ?? "";
    const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(cookie);
    if (!match) throw new Error(`expected a session cookie, got '${cookie}'`);
    token = decodeURIComponent(match[1]!);
  } else {
    token = readString(text, "token");
  }
  const headers: Record<string, string> =
    platform === "web"
      ? { Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}` }
      : { Authorization: `Bearer ${token}` };
  const sessionText = await sendOk({ headers }, GET("/api/auth/session"));
  return {
    userId: readString(text, "user", "id"),
    email,
    password,
    token,
    sessionId: readString(sessionText, "session", "id"),
    headers,
  };
}

export async function signUp(tenantId: string, role: "admin" | "member", locale?: "cs" | "en"): Promise<Member> {
  const email = `${randomUUID()}@example.test`;
  // Every user gets its own password, so B presenting A's password is a wrong password for B.
  const password = `pw-${randomUUID()}`;
  const passwordHash = await hashPassword(password);
  // `users` is a global identity table, written outside any tenant as account creation does.
  await runAsSystem("test-fixture-create-user", () =>
    createUser(adminPool, { email, passwordHash, tenantId, role, locale }),
  );
  return signIn(email, password, "ios");
}

/** The seeded database a module owns; every tenant here is provisioned with all of them. */
export async function moduleDatabase(client: PoolClient, moduleId: string) {
  const database = await getDatabaseByModuleId(client, moduleId);
  if (!database) throw new Error(`no '${moduleId}' database`);
  return database;
}

export async function databaseIdFor(tenantId: string, moduleId: string): Promise<string> {
  return (await inTenantTransaction(tenantId, (client) => moduleDatabase(client, moduleId))).id;
}

/** A Monday to Friday series from Monday 12 October 2026, created through the REST route as the tenant's member. */
export async function seedSeriesProbe(tenant: TenantFixture): Promise<{ seriesId: string; eventsDatabaseId: string }> {
  const eventsDatabaseId = await databaseIdFor(tenant.tenantId, "events");
  const seriesId = await createItemAs(tenant, "events", {
    name: "Series probe",
    date: "2026-10-12",
    timeFrom: "09:00",
    timeTo: "09:30",
    recurrence: { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] },
  });
  return { seriesId, eventsDatabaseId };
}

/** Created through the REST route, as the tenant's member. */
export async function createItemAs(
  tenant: TenantFixture,
  moduleId: string,
  properties: Record<string, unknown>,
): Promise<string> {
  const databaseId = await databaseIdFor(tenant.tenantId, moduleId);
  return readString(await sendOk(tenant.member, POST(`/api/databases/${databaseId}/items`, { properties })), "id");
}

/**
 * Wraps a case so it runs with the Books app module on for both tenants, which the library routes write through,
 * and switches it off again afterwards so the cases that read the switches see the state every new tenant starts in.
 */
export function withBooksOn(work: () => Promise<void>): () => Promise<void> {
  return async () => {
    const tenantIds = [a.tenantId, b.tenantId];
    for (const id of tenantIds) await runInTenant(id, () => enableAppModulesForTest(pool, "books"));
    try {
      await work();
    } finally {
      for (const id of tenantIds) await runInTenant(id, () => setAppModulesForTest(pool, { books: false }));
    }
  };
}

/** A pending invitation; iMIP ingest is its only production writer, so this writes the row it would. */
export async function seedInvitation(tenant: TenantFixture, title: string, uid: string): Promise<string> {
  const invitationsDatabaseId = await databaseIdFor(tenant.tenantId, "invitations");
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const properties = {
      title,
      startsAt: "2026-11-20T09:00:00.000Z",
      endsAt: "2026-11-20T10:00:00.000Z",
      allDay: false,
      status: "pending",
      kind: "invite",
      uid,
      sequence: 0,
    };
    const invitation = await createItemWithClient(
      client,
      { databaseId: invitationsDatabaseId, properties },
      { allowedSystemKeys: Object.keys(properties), systemOwnerProcess: CALENDAR_MODULE_ID },
    );
    return invitation.id;
  });
}

export async function seedSearchTask(tenant: TenantFixture, title: string): Promise<string> {
  return createItemAs(tenant, "tasks", { name: title });
}

/** A word no other row holds, so a search for it finds only what the case seeded. */
export function freshSearchWord(): string {
  return `isolationsearch${randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

/** One row of every kind a route addresses, created through production writes. */
async function seedTenant(): Promise<TenantFixture> {
  const tenantId = await createTestTenant(adminPool);
  await provisionTenant(pool, tenantId);
  // The routes below read and write the tenant's transcripts, and a new tenant starts with them off.
  await setAppModulesForTest(pool, tenantId, { transcripts: true });
  const member = await signUp(tenantId, "member");
  const secondSession = await signIn(member.email, member.password, "ios");
  const webSession = await signIn(member.email, member.password, "web");

  const createDatabase = async (name: string): Promise<string> =>
    readString(await sendOk(member, POST("/api/databases", { name })), "id");
  const databaseId = await createDatabase("Isolation probe");
  const targetDatabaseId = await createDatabase("Isolation targets");
  const archivedDatabaseId = await createDatabase("Isolation archived");
  await sendOk(member, DELETE(`/api/databases/${archivedDatabaseId}`));

  const propertyKey = "note";
  const propertyId = readString(
    await sendOk(
      member,
      POST(`/api/databases/${databaseId}/properties`, { key: propertyKey, name: "Note", type: "text" }),
    ),
    "id",
  );
  const relationPropertyKey = "link";
  const relationPropertyId = readString(
    await sendOk(
      member,
      POST(`/api/databases/${databaseId}/properties`, {
        key: relationPropertyKey,
        name: "Link",
        type: "relation",
        targetDatabaseId,
        cardinality: "many_to_many",
        locked: false,
      }),
    ),
    "id",
  );
  const viewId = readString(
    await sendOk(member, POST(`/api/databases/${databaseId}/views`, { type: "table", name: "All rows" })),
    "id",
  );
  const curatedView = await runInTenant(tenantId, () =>
    createChokePoint(pool).createView({ type: "list", name: "Collection", config: { membership: "manual" } }),
  );

  const createItem = async (inDatabaseId: string): Promise<{ id: string; updatedAt: string }> => {
    const text = await sendOk(member, POST(`/api/databases/${inDatabaseId}/items`, { properties: {} }));
    return { id: readString(text, "id"), updatedAt: readString(text, "updatedAt") };
  };
  const item = await createItem(databaseId);
  const targetItem = await createItem(targetDatabaseId);
  const trashedItem = await createItem(databaseId);
  await sendOk(member, DELETE(`/api/items/${trashedItem.id}`));
  await sendOk(member, PUT(`/api/items/${item.id}/relations/${relationPropertyKey}/${targetItem.id}`, {}));
  await sendOk(member, PUT(`/api/views/${curatedView.id}/items/${item.id}`, {}));
  // A second member, so a foreign reorder of the first one to position 1 would change the order.
  await sendOk(member, PUT(`/api/views/${curatedView.id}/items/${targetItem.id}`, {}));
  // Re-read after the relation write, which may have bumped the item's version.
  const itemVersion = readString(await sendOk(member, GET(`/api/items/${item.id}`)), "version");

  // Starts with an ID3 tag so content detection treats the upload as audio.
  const fileContent = `ID3 audio of ${randomUUID()}`;
  const fileItemId = readString(
    await sendOk(member, {
      method: "POST",
      path: "/api/files",
      body: fileContent,
      headers: { "Content-Type": "audio/mpeg", "X-Filename": "probe.mp3" },
    }),
    "id",
  );
  const blob = await inTenantTransaction(tenantId, async (client) => {
    const { rows } = await client.query<{ id: string; content_hash: string | null }>(
      "SELECT id, content_hash FROM blobs",
    );
    const row = rows[0];
    if (rows.length !== 1 || !row?.content_hash) {
      throw new Error(`expected exactly one hashed blob in tenant ${tenantId}`);
    }
    return { id: row.id, contentHash: row.content_hash };
  });
  const blobId = blob.id;
  const recordingContent = `ID3 recording of ${randomUUID()}`;
  await sendOk(member, {
    method: "POST",
    path: "/api/files",
    body: recordingContent,
    headers: { "Content-Type": "audio/mpeg", "X-Filename": "recording-probe.mp3" },
  });
  await sendOk(member, POST("/api/transcriptions", { fileItemId }));
  const transcriptItemId = await runInTenant(tenantId, () => createTestModuleItem(pool, "transcripts"));
  // One speaker key, so A's speaker probes reach the key check and not only the transcript lookup.
  await inTenantTransaction(tenantId, async (client) => {
    const transcripts = await moduleDatabase(client, "transcripts");
    await writeComputed(client, transcripts.id, transcriptItemId, TRANSCRIPT_SEGMENTS_COMPUTED_KEY, [
      { speaker: "SPEAKER_00", text: "Welcome to the probe.", startsAt: 0, endsAt: 2 },
    ]);
  });
  const proposalItemId = await runInTenant(tenantId, () => createTestModuleItem(pool, "processingProposals"));

  const projectItemId = await runInTenant(tenantId, () => createTestProjectItem(pool));
  const mcpServersDatabaseId = await databaseIdFor(tenantId, "mcpServers");
  const scoped = await runInTenant(tenantId, async () => {
    const heartbeat = await withTransaction(pool, (client) =>
      createHeartbeat(client, {
        projectItemId,
        name: "Isolation heartbeat",
        rule: { kind: "interval", minutes: 5 },
        actionId: "noop",
      }),
    );
    const notificationId = await withTransaction(pool, (client) =>
      writeNotification(client, {
        userId: member.userId,
        kind: "heartbeat_error",
        titleParams: { name: "Isolation heartbeat" },
        linkHref: null,
        sourceTable: "project_heartbeats",
        sourceId: heartbeat.id,
        transitionInstance: randomUUID(),
      }),
    );
    const mcpServer = await withTransaction(pool, (client) =>
      createItemWithClient(client, {
        databaseId: mcpServersDatabaseId,
        properties: { name: "Isolation server", active: true },
      }),
    );
    const registration = await upsertMcpToolRegistration(pool, {
      mcpServerItemId: mcpServer.id,
      toolName: "probe",
      toolSchema: {},
    });
    await withTransaction(pool, (client) =>
      setProjectMcpGrantForAgentPage(client, {
        projectItemId,
        mcpToolRegistrationId: registration.id,
        granted: true,
      }),
    );
    const run = await createAgentRun(pool, {
      projectItemId,
      triggeredBy: "user",
      task: "isolation probe",
      userId: member.userId,
    });
    const event = await insertAgentRunEvent(pool, run.id, "run_status", { status: run.status });
    const approval = await createPendingApprovalRequest(pool, {
      agentRunId: run.id,
      toolName: "probe",
      riskClass: "unclassified",
      payload: { mcpToolRegistrationId: registration.id, mcpServerItemId: mcpServer.id, args: {} },
      resourceSnapshot: { kind: "test", resourceId: "test", sha256: null },
    });
    return {
      heartbeatId: heartbeat.id,
      notificationId,
      mcpServerItemId: mcpServer.id,
      mcpToolRegistrationId: registration.id,
      agentRunId: run.id,
      agentRunEventId: event.id,
      approvalRequestId: approval.id,
    };
  });

  const sempThreadId = await inTenantTransaction(tenantId, async (client) => {
    const { rows } = await client.query<{ id: string }>("INSERT INTO semp_threads (kind) VALUES ('chat') RETURNING id");
    const row = rows[0];
    if (!row) throw new Error("Thread insert returned no row");
    await client.query("INSERT INTO semp_messages (thread_id, role, text) VALUES ($1, 'user', 'isolation')", [row.id]);
    return row.id;
  });

  const pushDeviceToken = randomBytes(32).toString("hex");
  const pushSubscriptionId = readString(
    await sendOk(
      member,
      POST("/api/push-subscriptions", {
        channel: "apns",
        platform: "ios",
        deviceToken: pushDeviceToken,
        apnsEnvironment: "sandbox",
      }),
    ),
    "subscription",
    "id",
  );
  const exportId = readString(await sendOk(member, POST("/api/account/exports", {})), "export", "id");

  const graphSubscriptionId = `graph-${randomUUID()}`;
  const mailboxItemId = await runInTenant(tenantId, () => createTestModuleItem(pool, "mailboxes"));
  // Raw SQL: registering a Graph subscription is the mail lifecycle's own concern and has no route.
  await inTenantTransaction(tenantId, (client) =>
    client.query(
      `INSERT INTO mail_account_sync_state (item_id, sync_mode, graph_subscription_id, graph_subscription_expires_at, graph_client_state)
       VALUES ($1, 'graph_api', $2, now() + interval '1 day', $3)`,
      [mailboxItemId, graphSubscriptionId, `state-${randomUUID()}`],
    ),
  );
  const googleCalendarChannelId = randomUUID();
  const graphCalendarSubscriptionId = `graph-calendar-${randomUUID()}`;
  const watchedCalendarItemId = await runInTenant(tenantId, () => createTestModuleItem(pool, "calendars"));
  // Raw SQL: creating push channels is the calendar push maintenance's concern, which calls the providers.
  await inTenantTransaction(tenantId, (client) =>
    client.query(
      `INSERT INTO calendar_push_channels (provider, channel_id, account_item_id, calendar_item_id, resource_id, secret, expires_at)
       VALUES ('google', $1, $3, $4, 'resource', $5, now() + interval '1 day'),
              ('graph', $2, $3, NULL, NULL, $5, now() + interval '1 day')`,
      [
        googleCalendarChannelId,
        graphCalendarSubscriptionId,
        mailboxItemId,
        watchedCalendarItemId,
        `secret-${randomUUID()}`,
      ],
    ),
  );

  const listedDatabaseIds = readIdArray(await sendOk(member, GET("/api/databases?limit=200")), "databases");

  const tenantRowIds = [
    tenantId,
    databaseId,
    targetDatabaseId,
    archivedDatabaseId,
    propertyId,
    relationPropertyId,
    viewId,
    curatedView.id,
    item.id,
    targetItem.id,
    trashedItem.id,
    fileItemId,
    blobId,
    projectItemId,
    transcriptItemId,
    proposalItemId,
    mailboxItemId,
    exportId,
    scoped.heartbeatId,
    scoped.notificationId,
    scoped.mcpServerItemId,
    scoped.mcpToolRegistrationId,
    scoped.agentRunId,
    sempThreadId,
    scoped.approvalRequestId,
    ...listedDatabaseIds,
  ];
  return {
    tenantId,
    member,
    secondSession,
    webSession,
    databaseId,
    targetDatabaseId,
    archivedDatabaseId,
    propertyId,
    propertyKey,
    relationPropertyId,
    relationPropertyKey,
    viewId,
    curatedViewId: curatedView.id,
    itemId: item.id,
    targetItemId: targetItem.id,
    itemVersion,
    trashedItemId: trashedItem.id,
    fileItemId,
    fileContent,
    recordingContent,
    blobId,
    blobContentHash: blob.contentHash,
    projectItemId,
    ...scoped,
    sempThreadId,
    transcriptItemId,
    proposalItemId,
    mailboxItemId,
    pushSubscriptionId,
    pushDeviceToken,
    exportId,
    graphSubscriptionId,
    googleCalendarChannelId,
    graphCalendarSubscriptionId,
    ids: [
      ...new Set([
        ...tenantRowIds,
        member.userId,
        member.sessionId,
        secondSession.sessionId,
        webSession.sessionId,
        pushSubscriptionId,
        graphSubscriptionId,
        googleCalendarChannelId,
        graphCalendarSubscriptionId,
      ]),
    ],
    tenantRowIds: [...new Set(tenantRowIds)],
  };
}

async function runExportJobs(): Promise<void> {
  const coreTasks = createCoreTaskList(
    pool,
    createActionRegistry(),
    undefined,
    undefined,
    new LocalFsBlobStorageWriter(join(tmpBlobDir, "mail")),
    undefined,
    undefined,
    undefined,
    filesStorage,
  );
  const exportTask = coreTasks[CORE_TASK_NAMES.TENANT_EXPORT];
  if (!exportTask) throw new Error("createCoreTaskList has no tenantExport task");
  const taskList: TaskList = { [CORE_TASK_NAMES.TENANT_EXPORT]: exportTask };
  await runOnce({ pgPool: pool, taskList });
}

// ---------------------------------------------------------------------------------------------
// REST cases, one per `surface: "api"` entry, keyed by `RouteMatrixEntry.name`
// ---------------------------------------------------------------------------------------------

export type RouteCase = () => Promise<void>;

export function entryPath(name: string, id: string): string {
  const entry = ROUTE_MATRIX.find((route) => route.name === name);
  if (!entry) throw new Error(`no route matrix entry named '${name}'`);
  return entry.path.split(EXAMPLE_ID).join(id);
}

/** Written the way the sync job writes it. */
export async function mailboxNeedingReauthorization(tenant: TenantFixture): Promise<string> {
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const { mailboxesDatabaseId } = await resolveMailModuleIds(client);
    const mailbox = await createItemWithClient(client, {
      databaseId: mailboxesDatabaseId,
      properties: { name: "Signed out", provider: "gmail" },
    });
    await updateItemWithClient(
      client,
      { databaseId: mailboxesDatabaseId, itemId: mailbox.id, propertiesPatch: { syncStatus: "needsReauthorization" } },
      { allowedSystemKeys: ["syncStatus"] },
    );
    return mailbox.id;
  });
}

/** A mailbox item of the tenant's Mailboxes database. */
async function createMailbox(client: PoolClient, name: string): Promise<string> {
  const { mailboxesDatabaseId } = await resolveMailModuleIds(client);
  const mailbox = await createItemWithClient(client, {
    databaseId: mailboxesDatabaseId,
    properties: { name, provider: "gmail" },
  });
  return mailbox.id;
}

/** A folder of `mailboxItemId`, written the way the sync job writes it. */
async function ensureMailboxFolder(
  client: PoolClient,
  mailboxItemId: string,
  folder: { providerId: string; name: string; behavior: "label" | "folder"; specialPurpose: string },
): Promise<string> {
  const ids = await resolveMailModuleIds(client);
  const folderProperties = await createChokePoint(pool).listProperties(ids.foldersDatabaseId);
  const mailboxProperty = folderProperties.find((property) => property.key === "mailbox");
  if (!mailboxProperty) throw new Error("the Folders database has no mailbox property");
  return ensureFolderItem(client, {
    foldersDatabaseId: ids.foldersDatabaseId,
    mailboxItemId,
    mailboxRelationPropertyId: mailboxProperty.id,
    ...folder,
  });
}

/** The UID below which `mailboxWithIndexOnlyHistory`'s INBOX history still awaits its backfill. */
export const HISTORY_BACKFILL_BELOW_UID = 50;

/**
 * An IMAP mailbox whose INBOX history below `HISTORY_BACKFILL_BELOW_UID` is index-only and unleased, its states written
 * the way the sync's reconcile and backfill write them.
 */
export function mailboxWithIndexOnlyHistory(tenant: TenantFixture): Promise<{ mailboxId: string; folderId: string }> {
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const { mailboxesDatabaseId } = await resolveMailModuleIds(client);
    const mailbox = await createItemWithClient(client, {
      databaseId: mailboxesDatabaseId,
      properties: { name: "With history", provider: "generic" },
    });
    await ensureMailAccountSyncState(client, { itemId: mailbox.id, syncMode: "imap" });
    const folderId = await ensureMailboxFolder(client, mailbox.id, {
      providerId: "INBOX",
      name: "INBOX",
      behavior: "folder",
      specialPurpose: "inbox",
    });
    await ensureMailFolderSyncState(client, folderId);
    await recordReconcile(client, {
      itemId: folderId,
      uidvalidity: "1",
      uidnext: "100",
      messageCount: "99",
      liveFromUid: "100",
      backfillBelowUid: "100",
    });
    await recordBackfill(client, folderId, String(HISTORY_BACKFILL_BELOW_UID), { indexOnly: true });
    return { mailboxId: mailbox.id, folderId };
  });
}

export function mailboxWithInboxFolder(tenant: TenantFixture): Promise<{ mailboxId: string; folderId: string }> {
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const mailboxId = await createMailbox(client, "With a folder");
    const folderId = await ensureMailboxFolder(client, mailboxId, {
      providerId: "INBOX",
      name: "INBOX",
      behavior: "label",
      specialPurpose: "inbox",
    });
    return { mailboxId, folderId };
  });
}

const DRAFT_ADDRESS = "drafts@example.test";

export function mailboxForDrafts(tenant: TenantFixture): Promise<string> {
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const { mailboxesDatabaseId } = await resolveMailModuleIds(client);
    const mailboxItemId = await createMailbox(client, "With drafts");
    await writeMailboxAddresses(client, { mailboxesDatabaseId, mailboxItemId, address: DRAFT_ADDRESS });
    await ensureMailboxFolder(client, mailboxItemId, {
      providerId: "DRAFTS",
      name: "Drafts",
      behavior: "folder",
      specialPurpose: "drafts",
    });
    return mailboxItemId;
  });
}

export async function addSentFolder(tenant: TenantFixture, mailboxId: string): Promise<void> {
  await inTenantTransaction(tenant.tenantId, (client) =>
    ensureMailboxFolder(client, mailboxId, {
      providerId: "SENT",
      name: "Sent",
      behavior: "folder",
      specialPurpose: "sent",
    }),
  );
}

export function draftBody(mailboxId: string, subject: string): Record<string, unknown> {
  return {
    mailboxId,
    from: DRAFT_ADDRESS,
    to: [{ address: "recipient@example.test", name: "Recipient" }],
    cc: [],
    bcc: [],
    subject,
    body: "Draft text",
  };
}

export async function seedDraft(
  tenant: TenantFixture,
): Promise<{ mailboxId: string; draftId: string; version: string }> {
  const mailboxId = await mailboxForDrafts(tenant);
  const text = await sendOk(
    tenant.member,
    POST("/api/mail/drafts", draftBody(mailboxId, `Draft of ${tenant.tenantId}`)),
  );
  return { mailboxId, draftId: readString(text, "id"), version: readString(text, "version") };
}

export async function uploadAttachableFile(tenant: TenantFixture): Promise<string> {
  return readString(
    await sendOk(tenant.member, {
      method: "POST",
      path: "/api/files",
      body: `attachment of ${randomUUID()}`,
      headers: { "Content-Type": "text/plain", "X-Filename": "attachment.txt" },
    }),
    "id",
  );
}

export async function startMailOauth(member: Member): Promise<string> {
  const started = await sendOk(member, POST("/api/mail/mailboxes/oauth/start", { provider: "gmail" }));
  const state = new URL(readString(started, "authorizeUrl")).searchParams.get("state");
  if (state === null) throw new Error("the authorization URL carries no state");
  return state;
}

interface MailOauthStateSnapshot {
  id: string;
  user_id: string;
  used_at: string | null;
}

export async function mailOauthStates(tenant: TenantFixture, state?: string): Promise<MailOauthStateSnapshot[]> {
  const hash = state === undefined ? null : createHash("sha256").update(state, "utf8").digest("hex");
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const { rows } = await client.query<MailOauthStateSnapshot>(
      `SELECT id::text, user_id::text, used_at::text FROM mail_oauth_states
        WHERE $1::text IS NULL OR state_hash = $1 ORDER BY id`,
      [hash],
    );
    return rows;
  });
}

/** The `admin` class: a member is refused alike for A's id and a random one; the admin sees no tenant row id. */
export function adminCase(name: string, method: string, request: () => Promise<Request>): RouteCase {
  return async () => {
    const refused = await expectForeignLikeRandom(b.member, [a.member.userId], ([id]) => ({
      method,
      path: entryPath(name, id!),
      body: method === "GET" ? undefined : {},
    }));
    expect({ status: refused.status, text: refused.text }).toEqual({
      status: 403,
      text: JSON.stringify({ error: { code: "admin_required" } }),
    });

    const answer = await send(admin, await request());
    expect(answer.status, answer.text).toBeLessThan(300);
    expectNoneOf(answer.text, [...a.tenantRowIds, ...b.tenantRowIds], `admin ${name}`);
  };
}

export async function createInviteAsAdmin(): Promise<string> {
  const text = await sendOk(admin, POST("/api/admin/invites", { email: `${randomUUID()}@example.test` }));
  return readString(text, "invite", "id");
}

/** `providerId` names the provider's message; a second seed in one tenant needs its own, or it converges on the first. */
export function seedMailThread(
  fixture: TenantFixture,
  messageId: string,
  providerId = "message",
  providerThreadId = "thread",
  attachmentNames: string[] = [],
): Promise<string> {
  return runInTenant(fixture.tenantId, async () => {
    const { ids, mailbox } = await withTransaction(pool, async (client) => {
      const ids = await resolveMailModuleIds(client);
      const mailbox = await createItemWithClient(client, {
        databaseId: ids.mailboxesDatabaseId,
        properties: { name: "Mailbox", provider: "gmail" },
      });
      await ensureMailAccountSyncState(client, { itemId: mailbox.id, syncMode: "gmail_api" });
      return { ids, mailbox };
    });
    const cp = createChokePoint(pool);
    const emailProperties = await cp.listProperties(ids.emailsDatabaseId);
    const folderProperties = await cp.listProperties(ids.foldersDatabaseId);
    const find = (properties: typeof emailProperties, key: string) => {
      const property = properties.find((entry) => entry.key === key);
      if (!property) throw new Error(`Missing ${key}`);
      return property.id;
    };
    const gmail: GmailMailClient = {
      getCurrentHistoryId: async () => "1",
      listHistorySince: async () => gmailHistory("2"),
      listMessageIds: recentGmailListing([providerId]),
      listLabels: async () => [{ id: "INBOX", name: "Inbox", type: "system" }],
      fetchMessage: async () => ({
        id: providerId,
        threadId: providerThreadId,
        labelIds: ["INBOX"],
        message: {
          messageId,
          subject: "Isolation",
          envelope: { from: { address: "sender@example.test" } },
          attachments: attachmentNames.map((filename) => ({
            filename,
            contentType: "application/pdf",
            contentId: null,
            disposition: "attachment" as const,
            openStream: () => Readable.from([Buffer.from(filename)]),
          })),
        },
      }),
      modifyMessageLabels: async () => undefined,
    };
    await reconcileGmailAccount(pool, gmail, {
      mailboxItemId: mailbox.id,
      emailsDatabaseId: ids.emailsDatabaseId,
      filesDatabaseId: ids.filesDatabaseId,
      foldersDatabaseId: ids.foldersDatabaseId,
      folderRelationPropertyId: find(emailProperties, "folder"),
      attachmentsRelationPropertyId: find(emailProperties, "attachments"),
      mailboxFolderRelationPropertyId: find(folderProperties, "mailbox"),
      storage: filesStorage,
      storageKeyPrefix: "thread-isolation",
      pass: UNGUARDED_MAIL_SYNC_PASS,
    });
    const result = await withTransaction(pool, (client) =>
      client.query<{ thread_id: string }>("SELECT thread_id FROM mail_message_meta WHERE mailbox_item_id = $1", [
        mailbox.id,
      ]),
    );
    if (result.rows.length !== 1 || !result.rows[0]?.thread_id) throw new Error("Missing ingested thread");
    return result.rows[0].thread_id;
  });
}

/**
 * The one message of a thread `seedMailThread` wrote: its Emails item and its attachment with its Files item (empty
 * strings for a message without one).
 */
export function mailMessageOf(
  fixture: TenantFixture,
  threadId: string,
): Promise<{ emailId: string; attachmentId: string; fileItemId: string }> {
  return inTenantTransaction(fixture.tenantId, async (client) => {
    const { rows } = await client.query<{ email_id: string; attachment_id: string | null; file_id: string | null }>(
      `SELECT m.item_id AS email_id, a.id AS attachment_id,
         (SELECT f.id FROM items f WHERE f.properties->'file'->>'blobId' = a.blob_id::text AND f.deleted_at IS NULL
           ORDER BY f.id LIMIT 1) AS file_id
       FROM mail_message_meta m LEFT JOIN mail_attachments a ON a.message_item_id = m.item_id
       WHERE m.thread_id = $1`,
      [threadId],
    );
    const [row] = rows;
    if (!row) throw new Error("Missing ingested message");
    return { emailId: row.email_id, attachmentId: row.attachment_id ?? "", fileItemId: row.file_id ?? "" };
  });
}

export function addFolderToThreadMailbox(
  fixture: TenantFixture,
  threadId: string,
  providerId: string,
  specialPurpose: string,
): Promise<void> {
  return inTenantTransaction(fixture.tenantId, async (client) => {
    const holder = await client.query<{ mailbox_item_id: string }>(
      "SELECT mailbox_item_id FROM mail_message_meta WHERE tenant_id = app_tenant_default() AND thread_id = $1",
      [threadId],
    );
    const mailboxId = holder.rows[0]?.mailbox_item_id;
    if (!mailboxId) throw new Error("the seeded mail thread has no mailbox");
    await ensureMailboxFolder(client, mailboxId, { providerId, name: providerId, behavior: "label", specialPurpose });
  });
}

async function inboxThreadIds(caller: Caller): Promise<string[]> {
  const parsed = z
    .object({ threads: z.array(z.object({ threadId: z.string() })) })
    .parse(JSON.parse(await sendOk(caller, GET("/api/mail/threads?box=inbox&limit=200"))));
  return parsed.threads.map((thread) => thread.threadId);
}

async function mailThreadItemId(client: PoolClient, threadId: string): Promise<string> {
  const { rows } = await client.query<{ item_id: string | null }>("SELECT item_id FROM mail_threads WHERE id = $1", [
    threadId,
  ]);
  const itemId = rows[0]?.item_id;
  if (!itemId) throw new Error(`mail thread ${threadId} has no item`);
  return itemId;
}

/**
 * The link rule that writes such links is not part of this tree, so the value links are written
 * with `insertValueLink` after the user's edges, which would otherwise end them.
 */
export async function seedThreadProjectAndCompany(
  fixture: TenantFixture,
  threadId: string,
  marker: string,
): Promise<{ projectName: string; companyName: string; domain: string }> {
  const projectName = `${marker}-project`;
  const companyName = `${marker}-company`;
  const domain = `${marker}.example`;
  await runInTenant(fixture.tenantId, async () => {
    const cp = createChokePoint(pool);
    const found = await withTransaction(pool, async (client) => ({
      threads: await moduleDatabase(client, "threads"),
      projects: await moduleDatabase(client, "projects"),
      companies: await moduleDatabase(client, "companies"),
      itemId: await mailThreadItemId(client, threadId),
    }));
    const properties = await cp.listProperties(found.threads.id);
    for (const [key, database, name] of [
      ["project", found.projects, projectName],
      ["company", found.companies, companyName],
    ] as const) {
      const relation = properties.find((entry) => entry.key === key);
      if (!relation) throw new Error(`Missing Threads.${key}`);
      const target = await cp.createItem({ databaseId: database.id, properties: { name } });
      await cp.createRelation(
        { relationPropertyId: relation.id, callerItemId: found.itemId, targetItemId: target.id },
        { writerKind: "user" },
      );
    }
    await withTransaction(pool, async (client) => {
      for (const key of ["project", "company"]) {
        await insertValueLink(client, {
          itemId: found.itemId,
          propertyKey: key,
          ruleKey: "test.isolation",
          sources: [{ kind: "senderDomain", domain, sourcePropertyKey: key }],
        });
      }
    });
  });
  return { projectName, companyName, domain };
}

/**
 * Gives the attachment its own project, so the file's project and link entry differ from the
 * thread's (the ingest link ends with `broken_by` user). Returns the project's name.
 */
export async function seedAttachmentProject(
  fixture: TenantFixture,
  threadId: string,
  fileName: string,
  marker: string,
): Promise<string> {
  const projectName = `${marker}-file-project`;
  await runInTenant(fixture.tenantId, async () => {
    const cp = createChokePoint(pool);
    const found = await withTransaction(pool, async (client) => {
      const files = await getDatabaseByModuleId(client, "files");
      const projects = await getDatabaseByModuleId(client, "projects");
      const { rows } = await client.query<{ id: string }>(
        `SELECT f.id FROM mail_threads t
         JOIN mail_message_meta m ON m.tenant_id = t.tenant_id AND m.thread_id = t.id
         JOIN mail_attachments a ON a.tenant_id = t.tenant_id AND a.message_item_id = m.item_id AND a.filename = $2
         JOIN items f ON f.tenant_id = t.tenant_id AND f.database_id = $3 AND f.properties->>'name' = a.filename
         WHERE t.tenant_id = app_tenant_default() AND t.id = $1`,
        [threadId, fileName, files?.id],
      );
      if (!files || !projects || rows.length !== 1 || !rows[0]) throw new Error("Missing Files, Projects or the file");
      return { files, projects, fileId: rows[0].id };
    });
    const relation = (await cp.listProperties(found.files.id)).find((entry) => entry.key === "projects");
    if (!relation) throw new Error("Missing Files.projects");
    const project = await cp.createItem({ databaseId: found.projects.id, properties: { name: projectName } });
    await cp.createRelation(
      { relationPropertyId: relation.id, callerItemId: found.fileId, targetItemId: project.id },
      { writerKind: "user" },
    );
  });
  return projectName;
}

export async function seedThreadTask(fixture: TenantFixture, threadId: string): Promise<string> {
  return runInTenant(fixture.tenantId, async () => {
    const cp = createChokePoint(pool);
    const { threadsDatabaseId, tasksDatabaseId, threadItemId } = await withTransaction(pool, async (client) => ({
      threadsDatabaseId: (await moduleDatabase(client, "threads")).id,
      tasksDatabaseId: (await moduleDatabase(client, "tasks")).id,
      threadItemId: await mailThreadItemId(client, threadId),
    }));
    const relationProperty = (await cp.listProperties(threadsDatabaseId)).find((entry) => entry.key === "tasks");
    if (!relationProperty) throw new Error("Missing Threads.tasks");
    const task = await cp.createItem({ databaseId: tasksDatabaseId, properties: { name: "Thread task" } });
    await cp.createRelation(
      { relationPropertyId: relationProperty.id, callerItemId: threadItemId, targetItemId: task.id },
      { writerKind: "user" },
    );
    return task.id;
  });
}

/** Has a credential, a sync state and server settings, for the removal route. */
export function seedRemovableMailbox(fixture: TenantFixture): Promise<string> {
  return inTenantTransaction(fixture.tenantId, async (client) => {
    const ids = await resolveMailModuleIds(client);
    const mailbox = await createItemWithClient(client, {
      databaseId: ids.mailboxesDatabaseId,
      properties: { name: "Removable", provider: "generic" },
    });
    await storeCredential(client, { itemId: mailbox.id, credentialType: "app_password", plaintext: randomUUID() });
    await ensureMailAccountSyncState(client, { itemId: mailbox.id, syncMode: "imap" });
    await upsertMailServerSettings(client, mailbox.id, {
      imap: { host: "imap.example.test", port: 993, security: "tls" },
      smtp: null,
      username: "removable@example.test",
    });
    return mailbox.id;
  });
}

interface RemovableMailboxRows {
  trashed: boolean | null;
  credentials: number;
  syncStates: number;
  serverSettings: number;
}

export function removableMailboxRows(fixture: TenantFixture, mailboxItemId: string): Promise<RemovableMailboxRows[]> {
  return inTenantTransaction(fixture.tenantId, async (client) => {
    const { rows } = await client.query<RemovableMailboxRows>(
      `SELECT (SELECT deleted_at IS NOT NULL FROM items WHERE id = $1) AS trashed,
              (SELECT count(*)::int FROM external_credentials WHERE item_id = $1) AS credentials,
              (SELECT count(*)::int FROM mail_account_sync_state WHERE item_id = $1) AS "syncStates",
              (SELECT count(*)::int FROM mail_account_server_settings WHERE mailbox_item_id = $1) AS "serverSettings"`,
      [mailboxItemId],
    );
    return rows;
  });
}

export const mailHistoryClaimBody = z.object({
  leaseToken: z.string(),
  folders: z.array(
    z.object({ folderId: z.string(), path: z.string(), uidvalidity: z.number(), backfillBelowUid: z.number() }),
  ),
});

export const mailThreadListCursorBody = z.object({ changesCursor: z.string() });

export const mailThreadChangesBody = z.object({
  cursor: z.string(),
  threads: z.array(z.object({ threadId: z.string() })),
  removed: z.array(z.string()),
  reset: z.boolean(),
});

export const mailThreadFacetsBody = z.object({
  total: z.number(),
  projects: z.object({ total: z.number(), items: z.array(z.object({ id: z.string(), count: z.number() })) }),
});

/** The thread through the real reconcile path; the project and its relation through the choke point. */
export async function mailThreadInProject(tenant: TenantFixture): Promise<{ projectId: string }> {
  const threadId = await seedMailThread(
    tenant,
    `<${randomUUID()}@example.test>`,
    `facets-${randomUUID()}`,
    `thread-${randomUUID()}`,
  );
  const threadItemId = await inTenantTransaction(tenant.tenantId, async (client) => {
    const { rows } = await client.query<{ item_id: string | null }>("SELECT item_id FROM mail_threads WHERE id = $1", [
      threadId,
    ]);
    const itemId = rows[0]?.item_id;
    if (!itemId) throw new Error("the seeded mail thread has no Threads item");
    return itemId;
  });
  const projectsDatabaseId = await databaseIdFor(tenant.tenantId, "projects");
  const threadsDatabaseId = await databaseIdFor(tenant.tenantId, "threads");
  return runInTenant(tenant.tenantId, async () => {
    const chokePoint = createChokePoint(pool);
    const relationPropertyId = async (databaseId: string, key: string): Promise<string> => {
      const property = (await chokePoint.listProperties(databaseId)).find((entry) => entry.key === key);
      if (!property) throw new Error(`no '${key}' property in database ${databaseId}`);
      return property.id;
    };
    const project = await chokePoint.createItem({
      databaseId: projectsDatabaseId,
      properties: { name: "Facets project" },
    });
    await chokePoint.createRelation({
      relationPropertyId: await relationPropertyId(threadsDatabaseId, "project"),
      callerItemId: threadItemId,
      targetItemId: project.id,
    });
    return { projectId: project.id };
  });
}

export async function datedTask(tenant: TenantFixture): Promise<string> {
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const tasks = await moduleDatabase(client, "tasks");
    return (
      await createItemWithClient(client, { databaseId: tasks.id, properties: { name: "Weekly", date: "2026-10-22" } })
    ).id;
  });
}

interface TaskItemSnapshot {
  properties: unknown;
  updated_at: string;
}

interface TaskRecurrenceSnapshot {
  series_id: string;
  mode: string;
  rule: unknown;
  active: boolean;
  anchor_date: string | null;
}

/** A daily series of the tenant, with the Habits app module switched on so that its habit routes answer. */
export async function habitSeriesOf(tenant: TenantFixture): Promise<string> {
  await sendOk(tenant.member, PATCH("/api/app-modules", { modules: { habits: true } }));
  const task = await datedTask(tenant);
  const answer = await sendOk(tenant.member, PUT(`/api/tasks/${task}/recurrence`, { preset: "daily" }));
  return readString(answer, "properties", "seriesId");
}

export async function recurrenceState(tenant: TenantFixture, taskId: string): Promise<unknown> {
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const item = await client.query<TaskItemSnapshot>("SELECT properties, updated_at::text FROM items WHERE id = $1", [
      taskId,
    ]);
    const series = await client.query<TaskRecurrenceSnapshot>(
      "SELECT series_id::text, mode, rule, active, anchor_date::text FROM task_recurrence WHERE item_id = $1",
      [taskId],
    );
    return { item: item.rows, series: series.rows };
  });
}

export async function taskAndEvent(tenant: TenantFixture): Promise<{ taskId: string; eventId: string }> {
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const tasks = await moduleDatabase(client, "tasks");
    const events = await moduleDatabase(client, "events");
    const task = await createItemWithClient(client, {
      databaseId: tasks.id,
      properties: { name: "Hosted", date: "2026-10-22" },
    });
    const event = await createItemWithClient(client, {
      databaseId: events.id,
      properties: { name: "Host", date: "2026-10-16" },
    });
    return { taskId: task.id, eventId: event.id };
  });
}

interface HostEventState {
  edges: Array<{ item_a: string; item_b: string; metadata: unknown }>;
  item: TaskItemSnapshot[];
}

export async function hostEventState(tenant: TenantFixture, taskId: string): Promise<HostEventState> {
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const edges = await client.query<HostEventState["edges"][number]>(
      "SELECT item_a, item_b, metadata FROM item_relations WHERE item_a = $1 OR item_b = $1 ORDER BY item_a, item_b",
      [taskId],
    );
    const item = await client.query<TaskItemSnapshot>("SELECT properties, updated_at::text FROM items WHERE id = $1", [
      taskId,
    ]);
    return { edges: edges.rows, item: item.rows };
  });
}

export const hostEventPath = (taskId: string, eventId: string): string => `/api/tasks/${taskId}/host-events/${eventId}`;

export const completedInEventPath = (taskId: string, eventId: string): string =>
  `/api/tasks/${taskId}/completed-in-event/${eventId}`;

export async function seriesTemplate(tenant: TenantFixture, seriesId: string): Promise<Array<{ template: unknown }>> {
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const { rows } = await client.query<{ template: unknown }>(
      "SELECT template FROM task_recurrence WHERE series_id = $1::uuid",
      [seriesId],
    );
    return rows;
  });
}

interface SeriesOccurrenceSnapshot extends TaskItemSnapshot {
  id: string;
}

export async function seriesOccurrenceState(tenant: TenantFixture, seriesId: string): Promise<unknown> {
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const items = await client.query<SeriesOccurrenceSnapshot>(
      "SELECT id, properties, updated_at::text FROM items WHERE properties->>'seriesId' = $1 ORDER BY id",
      [seriesId],
    );
    const series = await client.query<{ item_id: string }>(
      "SELECT item_id FROM task_recurrence WHERE series_id = $1::uuid",
      [seriesId],
    );
    return { items: items.rows, series: series.rows };
  });
}

/** A multi_select of a schema-locked system database. */
export async function healthTagsPropertyId(tenant: TenantFixture): Promise<string> {
  const databaseId = await databaseIdFor(tenant.tenantId, "healthRecords");
  const property = await runInTenant(tenant.tenantId, () =>
    createChokePoint(pool).getPropertyByKey(databaseId, "tags"),
  );
  if (!property) throw new Error(`no Health records 'tags' property in tenant ${tenant.tenantId}`);
  return property.id;
}

/**
 * Created per case, so the case writes its own rows and leaves the shared fixture rows as they are.
 */
export async function caseOptionPropertyId(tenant: TenantFixture, databaseName: string): Promise<string> {
  const databaseId = readString(await sendOk(tenant.member, POST("/api/databases", { name: databaseName })), "id");
  return readString(
    await sendOk(
      tenant.member,
      POST(`/api/databases/${databaseId}/properties`, {
        key: "choice",
        name: "Choice",
        type: "multi_select",
        config: { options: [{ key: "one", label: "One" }] },
      }),
    ),
    "id",
  );
}

interface StoredOption {
  key: string;
  label?: string;
  color?: string;
}

const storedOptionsBody = z.object({
  config: z.object({
    options: z.array(z.looseObject({ key: z.string(), label: z.string().optional(), color: z.string().optional() })),
  }),
});

export async function storedOptions(tenant: TenantFixture, propertyId: string): Promise<StoredOption[]> {
  const text = await sendOk(tenant.member, GET(`/api/properties/${propertyId}`));
  return storedOptionsBody.parse(JSON.parse(text)).config.options;
}

/** Exactly as the seed stores it: a color and no label. */
export const SEEDED_MEDICATION_OPTION: StoredOption = { key: "medication", color: "#AF52DE" };

interface ActionItemWorld {
  eventId: string;
  transcriptId: string;
}

interface SpeakerWorld {
  eventId: string;
  transcriptId: string;
  personId: string;
}

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** No other case writes a task of this name. */
const ACTION_ITEM_TASK_NAME = "Send the revised offer";

/**
 * An Event and a linked transcript whose stored notes hold one action item without an owner. The
 * shared fixture rows are not touched.
 */
export async function seedActionItemWorld(tenant: TenantFixture): Promise<ActionItemWorld> {
  const transcriptId = await inTenantTransaction(tenant.tenantId, async (client) => {
    const transcripts = await moduleDatabase(client, "transcripts");
    const item = await createItemWithClient(client, { databaseId: transcripts.id, properties: { name: "Offer" } });
    // Notes only the transcription process writes.
    await writeComputed(client, transcripts.id, item.id, TRANSCRIPT_MEETING_NOTES_COMPUTED_KEY, {
      title: "Offer",
      summary: "",
      shortSummary: "",
      decisions: [],
      actionItems: [{ text: ACTION_ITEM_TASK_NAME, ownerSpeaker: null, due: "2026-10-23", startsAt: null }],
    });
    return item.id;
  });
  const eventId = await createItemAs(tenant, "events", { name: "Offer meeting", date: "2026-10-16" });
  await sendOk(tenant.member, PUT(`/api/items/${transcriptId}/relations/event/${eventId}`, {}));
  return { eventId, transcriptId };
}

/**
 * A transcript with speaker SPEAKER_00, an Event it is linked to and a person who participates in
 * that Event. The shared fixture rows are not touched.
 */
export async function seedSpeakerWorld(tenant: TenantFixture): Promise<SpeakerWorld> {
  const transcriptId = await inTenantTransaction(tenant.tenantId, async (client) => {
    const transcripts = await moduleDatabase(client, "transcripts");
    const item = await createItemWithClient(client, { databaseId: transcripts.id, properties: { name: "Speakers" } });
    // Segments only the transcription process writes.
    await writeComputed(client, transcripts.id, item.id, TRANSCRIPT_SEGMENTS_COMPUTED_KEY, [
      { speaker: "SPEAKER_00", text: "Welcome to the speaker probe.", startsAt: 0, endsAt: 2 },
    ]);
    return item.id;
  });
  const create = (moduleId: string, properties: Record<string, unknown>) => createItemAs(tenant, moduleId, properties);
  const eventId = await create("events", { name: "Speaker probe", date: "2026-10-16" });
  const personId = await create("people", { name: "Speaker probe person" });
  await sendOk(tenant.member, PUT(`/api/items/${eventId}/relations/people/${personId}`, {}));
  await sendOk(tenant.member, PUT(`/api/items/${transcriptId}/relations/event/${eventId}`, {}));
  return { eventId, transcriptId, personId };
}

export async function actionItemRows(
  tenant: TenantFixture,
  transcriptId: string,
): Promise<{ states: { action_item_id: number; state: string; task_item_id: string | null }[]; tasks: string[] }> {
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const states = await client.query<{ action_item_id: number; state: string; task_item_id: string | null }>(
      "SELECT action_item_id, state, task_item_id FROM transcript_action_item_states WHERE transcript_item_id = $1 ORDER BY action_item_id",
      [transcriptId],
    );
    const tasks = await client.query<{ id: string }>(
      `SELECT item.id FROM items item JOIN databases db ON db.id = item.database_id
        WHERE db.owner_module_id = 'tasks' AND item.deleted_at IS NULL AND item.properties->>'name' = $1
        ORDER BY item.id`,
      [ACTION_ITEM_TASK_NAME],
    );
    return { states: states.rows, tasks: tasks.rows.map((row) => row.id) };
  });
}

/**
 * Its metadata job is queued by the refresh route; `runCoverCandidateJobs` stores one candidate
 * whose image URL names the item.
 */
export async function seedCoverCandidateItem(tenant: TenantFixture): Promise<{ itemId: string; imageUrl: string }> {
  const itemId = await createItemAs(tenant, "books", { name: "Candidate probe" });
  await sendOk(tenant.member, POST(`/api/items/${itemId}/cover-candidates/refresh`, {}));
  return { itemId, imageUrl: `https://covers.example.test/${itemId}.jpg` };
}

/** The fetcher finds every item and offers one candidate named by its id. */
export async function runCoverCandidateJobs(): Promise<void> {
  const tasks = createCoreTaskList(pool, createActionRegistry(), async (item) => ({
    status: "found",
    source: "openLibrary",
    candidates: [{ title: `Candidate of ${item.id}`, coverUrl: `https://covers.example.test/${item.id}.jpg` }],
  }));
  const task = tasks[CORE_TASK_NAMES.LIBRARY_METADATA_PROCESS];
  if (!task) throw new Error("Missing library metadata task");
  await runOnce({ pgPool: pool, taskList: { [CORE_TASK_NAMES.LIBRARY_METADATA_PROCESS]: task } });
}

export async function coverCandidateState(
  tenant: TenantFixture,
  itemId: string,
): Promise<{ status: string; imageUrls: string[] }> {
  return inTenantTransaction(tenant.tenantId, async (client) => {
    const status = await client.query<{ status: string }>("SELECT status FROM item_automation WHERE item_id = $1", [
      itemId,
    ]);
    const urls = await client.query<{ image_url: string }>(
      "SELECT image_url FROM library_cover_candidates WHERE item_id = $1 ORDER BY idx",
      [itemId],
    );
    return { status: status.rows[0]?.status ?? "none", imageUrls: urls.rows.map((row) => row.image_url) };
  });
}

/** One active permission finding on the tenant's project, written through the findings store. */
export async function seedDriftFinding(fixture: TenantFixture): Promise<string> {
  const subject = { operation: "items.delete", databaseId: null };
  const { finding } = await inTenantTransaction(fixture.tenantId, (client) =>
    agentGuidanceDriftFindingsStore.upsertActive(client, {
      projectItemId: fixture.projectItemId,
      fingerprint: fingerprintGuidanceDriftSubject(fixture.projectItemId, "permission", subject),
      payload: {
        kind: "permission",
        subject,
        claim: "Guidance allows deleting tasks",
        guidanceExcerpt: "Delete tasks freely",
        manifestFacts: ["items.delete is not granted"],
        severity: "blocking",
      },
      seenAt: new Date("2026-10-01T08:00:00.000Z"),
    }),
  );
  return finding.id;
}

/** Every graphile-worker job, read as the superuser so it sees every tenant's. */
export async function workerJobs(): Promise<Array<{ id: string; key: string | null }>> {
  return (
    await adminPool.query<{ id: string; key: string | null }>("SELECT id, key FROM graphile_worker.jobs ORDER BY id")
  ).rows;
}

/** One agents problem on the tenant's heartbeat, raised for its member. */
export async function raiseAgentsProblem(
  fixture: TenantFixture,
  kind: "agentHeartbeat" | "processStale",
  severity: "warning" | "critical",
  dedupe: string,
): Promise<string> {
  const result = await inTenantTransaction(fixture.tenantId, (client) =>
    raiseProblem(client, {
      userId: fixture.member.userId,
      category: "agents",
      kind,
      severity,
      sourceTable: "project_heartbeats",
      sourceId: fixture.heartbeatId,
      dedupeKey: `agents:${dedupe}:${fixture.heartbeatId}`,
    }),
  );
  return result.problemId;
}

export const threadDetailFlag =
  (field: "unread" | "flagged") =>
  async (caller: Caller, threadId: string): Promise<boolean> =>
    z
      .boolean()
      .parse(
        z.record(z.string(), z.unknown()).parse(JSON.parse(await sendOk(caller, GET(`/api/mail/threads/${threadId}`))))[
          field
        ],
      );

export const threadInInbox = async (caller: Caller, threadId: string): Promise<boolean> =>
  (await inboxThreadIds(caller)).includes(threadId);

/**
 * B's `action` on its own thread answers `result` and turns `state` from `before` to its opposite.
 * On A's thread it answers like a random id and leaves A's state as it was; A's own action then
 * answers `result` and changes A's state.
 */
export async function expectMailThreadAction(options: {
  action: string;
  body?: unknown;
  prepare?: (fixture: TenantFixture, threadId: string) => Promise<void>;
  state: (caller: Caller, threadId: string) => Promise<boolean>;
  before: boolean;
  result: Record<string, unknown>;
}): Promise<void> {
  const seed = async (fixture: TenantFixture) => {
    const threadId = await seedMailThread(
      fixture,
      `<${randomUUID()}@example.test>`,
      `${options.action}-${randomUUID()}`,
      `thread-${randomUUID()}`,
    );
    await options.prepare?.(fixture, threadId);
    return threadId;
  };
  const foreign = await seed(a);
  const own = await seed(b);
  const request = (id: string): Request => POST(`/api/mail/threads/${id}/${options.action}`, options.body);
  expect(await options.state(a.member, foreign)).toBe(options.before);
  expect(await options.state(b.member, own)).toBe(options.before);

  const answer = await expectExcludesA(b.member, request(own), [own]);
  expect(JSON.parse(answer.text)).toEqual({ threadId: own, ...options.result });
  expect(await options.state(b.member, own)).toBe(!options.before);

  await expectForeign404(b.member, [foreign], ([id]) => request(id!));
  expect(await options.state(a.member, foreign)).toBe(options.before);

  const ownerAnswer = await send(a.member, request(foreign));
  expect({ status: ownerAnswer.status, body: JSON.parse(ownerAnswer.text) }).toEqual({
    status: 200,
    body: { threadId: foreign, ...options.result },
  });
  expect(await options.state(a.member, foreign)).toBe(!options.before);
}

/** `request` as the space form of `spaceId` names it, the path being the personal one. */
export function inSpaceForm(spaceId: string, request: Request): Request {
  return { ...request, path: `/api/spaces/${spaceId}${request.path}` };
}

export async function newSpaceMember(tenantId?: string): Promise<Member> {
  return signUp(tenantId ?? (await createTestTenant(adminPool)), "member");
}

export const API_ENTRIES: RouteMatrixEntry[] = ROUTE_MATRIX.filter((route) => route.surface === "api");
/** Set by `registerIsolationWorld`: a run credential minted for B. */
export let mcpRunCredential: Caller;

/**
 * The shared `beforeAll` and `afterAll` of every isolation file: the runtime-role pools, the HTTP server and the two
 * seeded tenants, all in the file's own worker database.
 */
export function registerIsolationWorld(): void {
  beforeAll(async () => {
    process.env.ALLDOTS_TENANT_SCOPE = "strict";
    adminPool = getTestPool();
    await resetDatabase(adminPool);
    pool = await createRuntimeRolePool(adminPool, "alldots_data");
    // The read-aloud guard sessions live on their own pool, as in serve.ts; the cached-speech case needs one.
    speechGuardPool = await createRuntimeRolePool(adminPool, "alldots_data", { max: 4 });
    const role = await runAsSystem("test:verify-runtime-role", () =>
      pool.query<{ role_name: string; rolsuper: boolean; rolbypassrls: boolean }>(
        "SELECT current_user::text AS role_name, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
      ),
    );
    expect(role.rows).toEqual([{ role_name: "alldots_data", rolsuper: false, rolbypassrls: false }]);
    identityProvider = await startTestOidcProvider({ clientId: "isolation-client", clientSecret: "isolation-secret" });
    const dispatch = await createDispatcher(pool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "https://app.example.test",
      setupToken: SETUP_TOKEN,
      moduleRegistry,
      blobStorage: filesStorage,
      speechGuardPool,
      maxFileSizeBytes: 10 * 1024 * 1024,
      externalIdentityProviders: createExternalIdentityProviderRegistry({
        clients: {
          google: { clientId: "isolation-client", clientSecret: "isolation-secret" },
          // Only for the native Apple state; no case reaches Apple itself.
          apple: {
            teamId: "TEAM123456",
            keyId: "KEY1234567",
            servicesId: "isolation-services-id",
            bundleId: "isolation-bundle-id",
            privateKey: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey,
          },
        },
        issuers: { google: identityProvider.issuer, apple: identityProvider.issuer },
        execute: identityProvider.execute,
      }),
      customRouteDependencies: {
        ...MAIL_OAUTH_DEPENDENCIES,
        ...MAILBOX_PASSWORD_DEPENDENCIES,
        ...THREAD_TASK_DEPENDENCIES,
        ...MAIL_SEND_DEPENDENCIES,
      },
    });
    server = createServer(dispatch);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    baseUrl = `http://127.0.0.1:${address.port}`;

    a = await seedTenant();
    b = await seedTenant();
    await runExportJobs();
    admin = await signUp(getTenantZeroId(), "admin");
    adminTarget = await signUp(await createTestTenant(adminPool), "member");

    const minted = await sendOk(
      b.member,
      POST("/api/agent-runs/mcp-credentials", { projectItemId: b.projectItemId, capabilities: [...CAPABILITY_IDS] }),
    );
    mcpRunCredential = { headers: { Authorization: `Bearer ${readString(minted, "token")}` } };
  }, 300_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    await identityProvider?.stop();
    await speechGuardPool?.end();
    await pool?.end();
    await adminPool?.end();
    if (originalScopeMode === undefined) delete process.env.ALLDOTS_TENANT_SCOPE;
    else process.env.ALLDOTS_TENANT_SCOPE = originalScopeMode;
  });
}
