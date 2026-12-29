import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { createGenericOperationGateway } from "@alldots/application";
import { CORE_TASK_NAMES, runOnce } from "@alldots/queue";
import { readJobPayloadsByIdentifier } from "@alldots/queue/testSupport";
import { CAPABILITY_IDS, runInTenant } from "@alldots/shared";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import {
  createActionRegistry,
  createAgentRun,
  createApiCoreTaskList,
  createCollectionMetadataResolver,
  createUser,
  getSystemTimezone,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  withTransaction,
  type PasswordResetMailer,
  type SendSpaceInvitationEmailInput,
  type SpaceInvitationMailer,
} from "@alldots/data";
import { createDispatcher } from "../app.js";
import { createClientIpThrottle, type ClientIpThrottle } from "../clientIpThrottle.js";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// Invitations, the answers to them and the owner's changes to membership, through the real dispatcher on a runtime
// role pool. Every route is mounted outside the caller's tenant scope.

const PASSWORD = "s3cret-password";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

const errorBody = z.object({ error: z.object({ code: z.string() }) });
const okBody = z.object({ ok: z.literal(true) });
const spaceSummary = z.object({
  id: z.string(),
  name: z.string(),
  role: z.string(),
  locale: z.string(),
  color: z.string().nullable(),
  icon: z.string().nullable(),
  timezone: z.string(),
});
const oneSpace = z.object({ space: spaceSummary });
const spaceList = z.object({ spaces: z.array(spaceSummary) });
const pendingList = z.object({
  invitations: z.array(
    z.strictObject({
      id: z.string(),
      email: z.string(),
      role: z.string(),
      createdAt: z.string(),
      expiresAt: z.string(),
    }),
  ),
});
const offerList = z.object({
  invitations: z.array(
    z.strictObject({
      id: z.string(),
      project: z.strictObject({ id: z.string(), name: z.string() }).nullable(),
      inviterName: z.string(),
      role: z.string(),
      createdAt: z.string(),
      expiresAt: z.string(),
    }),
  ),
});
const memberList = z.object({
  members: z.array(
    z.strictObject({
      userId: z.string(),
      displayName: z.string().nullable(),
      email: z.string().nullable(),
      role: z.string(),
      state: z.string(),
    }),
  ),
});
const databaseList = z.object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) });

interface Caller {
  userId: string;
  tenantId: string;
  email: string;
  headers: Record<string, string>;
}

type Method = "GET" | "POST" | "PATCH" | "DELETE";

describe("space membership routes", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let server: Server;
  let baseUrl: string;
  let throttle: ClientIpThrottle;
  let mails: SendSpaceInvitationEmailInput[];
  let mailerFailure: Error | null;

  const mailer: SpaceInvitationMailer = {
    async sendSpaceInvitationEmail(input) {
      if (mailerFailure) throw mailerFailure;
      mails.push(input);
    },
  };

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    await resetDatabase(adminPool);
    throttle = createClientIpThrottle();
    mails = [];
    mailerFailure = null;
    const dispatch = await createDispatcher(runtimePool, {
      passwordResetMailer: noopMailer,
      spaceInvitationMailer: mailer,
      appBaseUrl: "https://alldots.example.test/some/path",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-blobs-${randomUUID()}`)),
      maxFileSizeBytes: 10 * 1024 * 1024,
      customRouteDependencies: { throttle },
    });
    server = createServer(dispatch);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    baseUrl = `http://127.0.0.1:${address.port}`;
  }, 180_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await runtimePool?.end();
  });

  /** A signed-in user of a provisioned personal tenant. */
  async function newCaller(
    options: { locale?: "cs" | "en"; displayName?: string; role?: "admin" | "member" } = {},
  ): Promise<Caller> {
    const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
    const email = `${randomUUID()}@example.test`;
    const user = await createUser(adminPool, {
      tenantId,
      email,
      passwordHash: await hashPassword(PASSWORD),
      locale: options.locale ?? "en",
      ...(options.role === undefined ? {} : { role: options.role }),
      ...(options.displayName === undefined ? {} : { displayName: options.displayName }),
    });
    await provisionTenant(runtimePool, tenantId);
    const { token } = await runInTenant(tenantId, () =>
      login(adminPool, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
    );
    return {
      userId: user.id,
      tenantId,
      email,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    };
  }

  const call = (caller: Caller, method: Method, path: string, body?: unknown): Promise<Response> =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: caller.headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** The answer's status, and its error code when it is an error. */
  async function outcome(response: Response): Promise<[number, string | null]> {
    if (response.ok) return [response.status, null];
    return [response.status, errorBody.parse(await response.json()).error.code];
  }

  const invite = (owner: Caller, spaceId: string, email: string, role: string): Promise<Response> =>
    call(owner, "POST", `/api/spaces/${spaceId}/invitations`, { email, role });

  async function offersOf(caller: Caller): Promise<z.infer<typeof offerList>["invitations"]> {
    const response = await call(caller, "GET", "/api/space-invitations");
    expect(response.status).toBe(200);
    return offerList.parse(await response.json()).invitations;
  }

  async function membersOf(caller: Caller, spaceId: string): Promise<z.infer<typeof memberList>["members"]> {
    const response = await call(caller, "GET", `/api/spaces/${spaceId}/members`);
    expect(response.status).toBe(200);
    return memberList.parse(await response.json()).members;
  }

  /** Invites `member` by its address and has it accept, as the product does. */
  async function joinSpace(owner: Caller, spaceId: string, member: Caller, role: "editor" | "viewer"): Promise<void> {
    expect((await invite(owner, spaceId, member.email, role)).status).toBe(202);
    const offer = (await offersOf(member)).find((candidate) => candidate.role === role);
    if (!offer) throw new Error("The invitation was not offered");
    expect((await call(member, "POST", `/api/space-invitations/${offer.id}/accept`)).status).toBe(200);
  }

  async function newSpace(owner: Caller, name = "Shared"): Promise<string> {
    return createSeededSpace(runtimePool, { ownerUserId: owner.userId, name });
  }

  const roleOf = async (spaceId: string, user: Caller): Promise<{ role: string; state: string } | undefined> =>
    (
      await adminPool.query<{ role: string; state: string }>(
        "SELECT role, state FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2",
        [spaceId, user.userId],
      )
    ).rows[0];

  const invitationRows = async (spaceId: string, email: string) =>
    (
      await adminPool.query<{ id: string; role: string; revoked_at: Date | null }>(
        "SELECT id, role, revoked_at FROM space_invitations WHERE tenant_id = $1 AND email = $2 ORDER BY created_at",
        [spaceId, email],
      )
    ).rows;

  const pendingId = async (spaceId: string, email: string): Promise<string> => {
    const row = (await invitationRows(spaceId, email)).find((candidate) => candidate.revoked_at === null);
    if (!row) throw new Error("No pending invitation");
    return row.id;
  };

  /** Mails go out after the commit and are not awaited; a later mail to a known account proves the earlier ones. */
  async function settleMails(owner: Caller, spaceId: string): Promise<void> {
    const sentinel = await newCaller();
    const before = mails.length;
    expect((await invite(owner, spaceId, sentinel.email, "viewer")).status).toBe(202);
    await vi.waitFor(() => expect(mails.length).toBeGreaterThan(before));
  }

  interface Notice {
    kind: string;
    title: string;
    body: string | null;
    link_href: string | null;
    source_table: string;
    source_id: string;
    tenant_id: string;
    resolved_at: Date | null;
  }

  /** The notifications of the user about spaces, in the order they were written; read as the superuser. */
  const noticesOf = async (caller: Caller): Promise<Notice[]> =>
    (
      await adminPool.query<Notice>(
        `SELECT kind, title, body, link_href, source_table, source_id, tenant_id, resolved_at
           FROM notifications WHERE user_id = $1 AND kind LIKE 'space\\_%' ORDER BY created_at, id`,
        [caller.userId],
      )
    ).rows;

  /** The notifications of the user about changes of their membership; the invitation ones are left out. */
  const membershipNoticesOf = async (caller: Caller): Promise<Notice[]> =>
    (await noticesOf(caller)).filter((notice) => notice.kind !== "space_invitation");

  /** The invitation notifications are written after the commit and not awaited; wait for the user's `count`th. */
  async function waitForNotices(caller: Caller, count: number): Promise<Notice[]> {
    await vi.waitFor(async () => expect(await noticesOf(caller)).toHaveLength(count));
    return noticesOf(caller);
  }

  const noticesInSpaces = async (): Promise<number> =>
    Number(
      (
        await adminPool.query<{ n: string }>(
          "SELECT count(*) AS n FROM notifications n JOIN tenants t ON t.id = n.tenant_id WHERE t.kind = 'space'",
        )
      ).rows[0]?.n,
    );

  describe("inviting", () => {
    it("answers an address with an account and one without in the same way, mails and offers only the first", async () => {
      const owner = await newCaller({ displayName: "Olga" });
      const invitee = await newCaller({ locale: "cs" });
      const spaceId = await newSpace(owner, "Family");
      const nobody = `${randomUUID()}@example.test`;
      mails = [];

      const known = await invite(owner, spaceId, invitee.email, "editor");
      const unknown = await invite(owner, spaceId, nobody, "editor");

      expect(known.status).toBe(202);
      expect(unknown.status).toBe(202);
      expect(await known.json()).toEqual(await unknown.json());
      expect(Object.fromEntries([...known.headers].filter(([name]) => name !== "date"))).toEqual(
        Object.fromEntries([...unknown.headers].filter(([name]) => name !== "date")),
      );
      await vi.waitFor(() => expect(mails).toHaveLength(1));
      await settleMails(owner, spaceId);
      expect(mails.filter((mail) => mail.to === nobody)).toEqual([]);
      expect(mails.find((mail) => mail.to === invitee.email)).toEqual({
        to: invitee.email,
        projectName: "Family",
        inviterName: "Olga",
        locale: "cs",
        url: "https://alldots.example.test/?page=project-invitations",
      });
      expect(await invitationRows(spaceId, invitee.email)).toHaveLength(1);
      expect(await invitationRows(spaceId, nobody)).toHaveLength(1);
      expect(await offersOf(invitee)).toEqual([
        expect.objectContaining({ project: null, inviterName: "Olga", role: "editor" }),
      ]);
    });

    it("normalizes the address, names the owner by address without a display name and renews a pending invitation", async () => {
      const owner = await newCaller();
      const invitee = await newCaller();
      const spaceId = await newSpace(owner);

      expect((await invite(owner, spaceId, `  ${invitee.email.toUpperCase()} `, "viewer")).status).toBe(202);
      const first = await pendingId(spaceId, invitee.email);
      expect((await invite(owner, spaceId, invitee.email, "editor")).status).toBe(202);

      expect((await invitationRows(spaceId, invitee.email)).map((row) => [row.id, row.role])).toEqual([
        [first, "editor"],
      ]);
      const pending = pendingList.parse(await (await call(owner, "GET", `/api/spaces/${spaceId}/invitations`)).json());
      expect(pending.invitations).toEqual([expect.objectContaining({ email: invitee.email, role: "editor" })]);
      const [offer] = await offersOf(invitee);
      expect(offer).toMatchObject({ inviterName: owner.email, role: "editor" });
      expect(Date.parse(offer!.expiresAt) - Date.parse(offer!.createdAt)).toBe(14 * 24 * 60 * 60 * 1000);
    });

    it("gives an expired invitation a new term and a resolved one a new invitation", async () => {
      const owner = await newCaller();
      const invitee = await newCaller();
      const spaceId = await newSpace(owner);
      await invite(owner, spaceId, invitee.email, "viewer");
      const expired = await pendingId(spaceId, invitee.email);
      await adminPool.query("UPDATE space_invitations SET expires_at = now() - interval '1 day' WHERE id = $1", [
        expired,
      ]);
      expect(await offersOf(invitee)).toEqual([]);

      await invite(owner, spaceId, invitee.email, "viewer");

      expect(await offersOf(invitee)).toEqual([expect.objectContaining({ id: expired })]);
      await call(invitee, "POST", `/api/space-invitations/${expired}/decline`);
      await invite(owner, spaceId, invitee.email, "editor");
      const rows = await invitationRows(spaceId, invitee.email);
      expect(rows).toHaveLength(2);
      expect(await offersOf(invitee)).toEqual([expect.objectContaining({ role: "editor" })]);
    });

    it("changes nothing and mails nobody for an active member or the owner's own address", async () => {
      const owner = await newCaller();
      const editor = await newCaller();
      const spaceId = await newSpace(owner);
      await joinSpace(owner, spaceId, editor, "editor");
      await settleMails(owner, spaceId);
      const mailsBefore = mails.length;
      const rowsBefore = (await adminPool.query("SELECT id FROM space_invitations")).rowCount;

      expect((await invite(owner, spaceId, editor.email, "viewer")).status).toBe(202);
      expect((await invite(owner, spaceId, owner.email, "viewer")).status).toBe(202);
      await settleMails(owner, spaceId);

      expect(mails.length).toBe(mailsBefore + 1);
      expect((await adminPool.query("SELECT id FROM space_invitations")).rowCount).toBe((rowsBefore ?? 0) + 1);
      expect(await roleOf(spaceId, editor)).toEqual({ role: "editor", state: "active" });
      expect(await roleOf(spaceId, owner)).toEqual({ role: "owner", state: "active" });
    });

    it("answers 202 when the mail fails and still records the invitation", async () => {
      const owner = await newCaller();
      const invitee = await newCaller();
      const spaceId = await newSpace(owner);
      mailerFailure = Object.assign(new Error("refused <someone@example.test>"), { code: "EENVELOPE" });
      try {
        const response = await invite(owner, spaceId, invitee.email, "viewer");
        expect(response.status).toBe(202);
        expect(okBody.parse(await response.json())).toEqual({ ok: true });
      } finally {
        mailerFailure = null;
      }
      expect(await invitationRows(spaceId, invitee.email)).toHaveLength(1);
      expect(await offersOf(invitee)).toHaveLength(1);
    });

    it.each([
      ["an address that is no address", { email: "not-an-address", role: "viewer" }],
      ["a missing address", { role: "viewer" }],
      ["the role owner", { email: "someone@example.test", role: "owner" }],
      ["a missing role", { email: "someone@example.test" }],
    ])("answers 400 for %s and records nothing", async (_label, body) => {
      const owner = await newCaller();
      const spaceId = await newSpace(owner);

      const response = await call(owner, "POST", `/api/spaces/${spaceId}/invitations`, body);

      expect(await outcome(response)).toEqual([400, "validation_failed"]);
      expect((await adminPool.query("SELECT 1 FROM space_invitations WHERE tenant_id = $1", [spaceId])).rowCount).toBe(
        0,
      );
    });

    it("answers 429 with Retry-After to the 51st invitation of a user in a day, and only to that user", async () => {
      const owner = await newCaller();
      const other = await newCaller();
      const spaceId = await newSpace(owner);
      const otherSpace = await newSpace(other);
      for (let i = 0; i < 49; i++) throttle.record("spaceInvite", owner.userId);

      expect((await invite(owner, spaceId, `${randomUUID()}@example.test`, "viewer")).status).toBe(202);
      const rows = (await adminPool.query("SELECT 1 FROM space_invitations WHERE tenant_id = $1", [spaceId])).rowCount;
      const refused = await invite(owner, spaceId, `${randomUUID()}@example.test`, "viewer");

      expect(await outcome(refused)).toEqual([429, "rate_limited"]);
      expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
      expect((await adminPool.query("SELECT 1 FROM space_invitations WHERE tenant_id = $1", [spaceId])).rowCount).toBe(
        rows,
      );
      expect((await invite(other, otherSpace, `${randomUUID()}@example.test`, "viewer")).status).toBe(202);
    });
  });

  describe("answering an invitation", () => {
    it("lets the invitee accept while signed in with the invited address, then read the space with the invited role", async () => {
      const owner = await newCaller();
      const invitee = await newCaller();
      const spaceId = await newSpace(owner);
      await invite(owner, spaceId, invitee.email, "viewer");
      const [offer] = await offersOf(invitee);

      const accepted = await call(invitee, "POST", `/api/space-invitations/${offer!.id}/accept`);

      expect(accepted.status).toBe(200);
      expect(await roleOf(spaceId, invitee)).toEqual({ role: "viewer", state: "active" });
      expect(await offersOf(invitee)).toEqual([]);
      const read = await call(invitee, "GET", `/api/spaces/${spaceId}/api/databases`);
      expect(read.status).toBe(200);
      const tasks = databaseList.parse(await read.json()).databases.find((database) => database.key === "tasks");
      const write = await call(invitee, "POST", `/api/spaces/${spaceId}/api/databases/${tasks!.id}/items`, {
        properties: { name: "A task" },
      });
      expect(await outcome(write)).toEqual([403, "space_read_only"]);
    });

    it("answers 404 to another signed-in user for the same invitation, changes nothing and leaves it pending", async () => {
      const owner = await newCaller();
      const invitee = await newCaller();
      const other = await newCaller();
      const spaceId = await newSpace(owner);
      await invite(owner, spaceId, invitee.email, "editor");
      const id = await pendingId(spaceId, invitee.email);

      expect(await outcome(await call(other, "POST", `/api/space-invitations/${id}/accept`))).toEqual([
        404,
        "not_found",
      ]);
      expect(await outcome(await call(other, "POST", `/api/space-invitations/${id}/decline`))).toEqual([
        404,
        "not_found",
      ]);
      expect(await roleOf(spaceId, other)).toBeUndefined();
      expect(await offersOf(other)).toEqual([]);
      expect(await offersOf(invitee)).toHaveLength(1);
      expect(await outcome(await call(invitee, "POST", `/api/space-invitations/${id}/accept`))).toEqual([200, null]);
    });

    it("answers 404 for the address of an account that changed its address, and to the new one for the old address", async () => {
      const owner = await newCaller();
      const invitee = await newCaller();
      const spaceId = await newSpace(owner);
      await invite(owner, spaceId, invitee.email, "editor");
      const id = await pendingId(spaceId, invitee.email);
      await adminPool.query("UPDATE users SET email = $2 WHERE id = $1", [
        invitee.userId,
        `${randomUUID()}@example.test`,
      ]);

      expect(await outcome(await call(invitee, "POST", `/api/space-invitations/${id}/accept`))).toEqual([
        404,
        "not_found",
      ]);
      expect(await offersOf(invitee)).toEqual([]);
    });

    it.each([
      [
        "expired",
        (id: string) =>
          adminPool.query("UPDATE space_invitations SET expires_at = now() - interval '1 second' WHERE id = $1", [id]),
      ],
      [
        "revoked",
        (id: string) => adminPool.query("UPDATE space_invitations SET revoked_at = now() WHERE id = $1", [id]),
      ],
      [
        "declined",
        (id: string) => adminPool.query("UPDATE space_invitations SET declined_at = now() WHERE id = $1", [id]),
      ],
      [
        "accepted",
        (id: string) => adminPool.query("UPDATE space_invitations SET accepted_at = now() WHERE id = $1", [id]),
      ],
    ])("answers 404 when accepting or declining an invitation that is %s", async (_label, resolve) => {
      const owner = await newCaller();
      const invitee = await newCaller();
      const spaceId = await newSpace(owner);
      await invite(owner, spaceId, invitee.email, "editor");
      const id = await pendingId(spaceId, invitee.email);
      await resolve(id);

      expect(await outcome(await call(invitee, "POST", `/api/space-invitations/${id}/accept`))).toEqual([
        404,
        "not_found",
      ]);
      expect(await outcome(await call(invitee, "POST", `/api/space-invitations/${id}/decline`))).toEqual([
        404,
        "not_found",
      ]);
      expect(await roleOf(spaceId, invitee)).toBeUndefined();
      expect(await offersOf(invitee)).toEqual([]);
    });

    it("lets the invitee decline, which hides the offer and never creates a membership", async () => {
      const owner = await newCaller();
      const invitee = await newCaller();
      const spaceId = await newSpace(owner);
      await invite(owner, spaceId, invitee.email, "editor");
      const [offer] = await offersOf(invitee);

      expect(await outcome(await call(invitee, "POST", `/api/space-invitations/${offer!.id}/decline`))).toEqual([
        200,
        null,
      ]);

      expect(await offersOf(invitee)).toEqual([]);
      expect(await roleOf(spaceId, invitee)).toBeUndefined();
      expect(await outcome(await call(invitee, "POST", `/api/space-invitations/${offer!.id}/accept`))).toEqual([
        404,
        "not_found",
      ]);
    });

    it("lets the owner revoke a pending invitation, once", async () => {
      const owner = await newCaller();
      const invitee = await newCaller();
      const spaceId = await newSpace(owner);
      await invite(owner, spaceId, invitee.email, "editor");
      const id = await pendingId(spaceId, invitee.email);
      const revoke = (caller: Caller, spaceOfRoute = spaceId) =>
        call(caller, "POST", `/api/spaces/${spaceOfRoute}/invitations/${id}/revoke`);

      expect(await outcome(await revoke(invitee))).toEqual([404, "not_found"]);
      expect(await outcome(await revoke(owner))).toEqual([200, null]);
      expect(await outcome(await revoke(owner))).toEqual([404, "not_found"]);

      expect(await offersOf(invitee)).toEqual([]);
      const otherSpace = await newSpace(owner, "Other");
      await invite(owner, spaceId, invitee.email, "viewer");
      const again = await pendingId(spaceId, invitee.email);
      expect(await outcome(await call(owner, "POST", `/api/spaces/${otherSpace}/invitations/${again}/revoke`))).toEqual(
        [404, "not_found"],
      );
      expect(await offersOf(invitee)).toHaveLength(1);
    });
  });

  describe("former members", () => {
    it("answers 404 on every space-scoped path to a removed member and one who left, until a new invitation is accepted", async () => {
      const owner = await newCaller();
      const removed = await newCaller();
      const leaver = await newCaller();
      const spaceId = await newSpace(owner);
      await joinSpace(owner, spaceId, removed, "editor");
      await joinSpace(owner, spaceId, leaver, "editor");

      expect(
        await outcome(await call(owner, "POST", `/api/spaces/${spaceId}/members/${removed.userId}/remove`)),
      ).toEqual([200, null]);
      expect(await outcome(await call(leaver, "POST", `/api/spaces/${spaceId}/leave`))).toEqual([200, null]);

      for (const caller of [removed, leaver]) {
        expect(await outcome(await call(caller, "GET", `/api/spaces/${spaceId}/api/databases`))).toEqual([
          404,
          "not_found",
        ]);
        expect(await outcome(await call(caller, "GET", `/api/spaces/${spaceId}/members`))).toEqual([404, "not_found"]);
        expect(await outcome(await call(caller, "POST", `/api/spaces/${spaceId}/leave`))).toEqual([404, "not_found"]);
      }
      expect(await roleOf(spaceId, removed)).toEqual({ role: "editor", state: "removed" });
      expect(await roleOf(spaceId, leaver)).toEqual({ role: "editor", state: "left" });
      const listed = await call(removed, "GET", "/api/spaces");
      expect(spaceList.parse(await listed.json()).spaces).toEqual([]);

      await joinSpace(owner, spaceId, removed, "viewer");
      await joinSpace(owner, spaceId, leaver, "viewer");

      expect(await roleOf(spaceId, removed)).toEqual({ role: "viewer", state: "active" });
      expect(await roleOf(spaceId, leaver)).toEqual({ role: "viewer", state: "active" });
      expect((await call(removed, "GET", `/api/spaces/${spaceId}/api/databases`)).status).toBe(200);
      expect((await adminPool.query("SELECT 1 FROM tenant_memberships WHERE tenant_id = $1", [spaceId])).rowCount).toBe(
        3,
      );
    });
  });

  describe("owner routes", () => {
    const ownerRoutes: [string, Method, (spaceId: string, member: Caller) => string, unknown][] = [
      ["update the space", "PATCH", (spaceId) => `/api/spaces/${spaceId}`, { name: "Renamed" }],
      [
        "invite",
        "POST",
        (spaceId) => `/api/spaces/${spaceId}/invitations`,
        { email: "x@example.test", role: "viewer" },
      ],
      ["list invitations", "GET", (spaceId) => `/api/spaces/${spaceId}/invitations`, undefined],
      [
        "revoke an invitation",
        "POST",
        (spaceId) => `/api/spaces/${spaceId}/invitations/${randomUUID()}/revoke`,
        undefined,
      ],
      [
        "change a role",
        "PATCH",
        (spaceId, member) => `/api/spaces/${spaceId}/members/${member.userId}`,
        { role: "viewer" },
      ],
      [
        "remove a member",
        "POST",
        (spaceId, member) => `/api/spaces/${spaceId}/members/${member.userId}/remove`,
        undefined,
      ],
      ["transfer ownership", "POST", (spaceId) => `/api/spaces/${spaceId}/ownership`, { userId: randomUUID() }],
      ["request an export", "POST", (spaceId) => `/api/spaces/${spaceId}/api/account/exports`, {}],
      ["list the exports", "GET", (spaceId) => `/api/spaces/${spaceId}/api/account/exports`, undefined],
      [
        "download an export",
        "GET",
        (spaceId) => `/api/spaces/${spaceId}/api/account/exports/${randomUUID()}/download`,
        undefined,
      ],
    ];

    it.each(ownerRoutes)(
      "%s answers 403 space_owner_required to an editor and a viewer, and 404 to a non-member",
      async (_label, method, path, body) => {
        const owner = await newCaller();
        const editor = await newCaller();
        const viewer = await newCaller();
        const stranger = await newCaller();
        const target = await newCaller();
        const spaceId = await newSpace(owner);
        await joinSpace(owner, spaceId, editor, "editor");
        await joinSpace(owner, spaceId, viewer, "viewer");
        await joinSpace(owner, spaceId, target, "editor");
        const before = await adminPool.query(
          "SELECT tenant_id, user_id, role, state FROM tenant_memberships ORDER BY 1, 2",
        );
        const invitationsBefore = (await adminPool.query("SELECT 1 FROM space_invitations")).rowCount;

        for (const member of [editor, viewer]) {
          expect(await outcome(await call(member, method, path(spaceId, target), body))).toEqual([
            403,
            "space_owner_required",
          ]);
        }
        expect(await outcome(await call(stranger, method, path(spaceId, target), body))).toEqual([404, "not_found"]);
        expect(await outcome(await call(owner, method, path(randomUUID(), target), body))).toEqual([404, "not_found"]);
        expect(await outcome(await call(owner, method, path(owner.tenantId, target), body))).toEqual([
          404,
          "not_found",
        ]);

        expect(
          (await adminPool.query("SELECT tenant_id, user_id, role, state FROM tenant_memberships ORDER BY 1, 2")).rows,
        ).toEqual(before.rows);
        expect((await adminPool.query("SELECT 1 FROM space_invitations")).rowCount).toBe(invitationsBefore);
        expect((await adminPool.query("SELECT name FROM space_profiles WHERE tenant_id = $1", [spaceId])).rows).toEqual(
          [{ name: "Shared" }],
        );
        expect((await adminPool.query("SELECT 1 FROM tenant_exports")).rowCount).toBe(0);
      },
    );

    it("lists the members of every state to any active member, and to nobody else", async () => {
      const owner = await newCaller({ displayName: "Olga" });
      const editor = await newCaller({ displayName: "Eda" });
      const viewer = await newCaller();
      const removed = await newCaller();
      const stranger = await newCaller();
      const spaceId = await newSpace(owner);
      await joinSpace(owner, spaceId, editor, "editor");
      await joinSpace(owner, spaceId, viewer, "viewer");
      await joinSpace(owner, spaceId, removed, "editor");
      await call(owner, "POST", `/api/spaces/${spaceId}/members/${removed.userId}/remove`);

      const expected = [
        { userId: owner.userId, displayName: "Olga", email: owner.email, role: "owner", state: "active" },
        { userId: editor.userId, displayName: "Eda", email: editor.email, role: "editor", state: "active" },
        { userId: viewer.userId, displayName: null, email: viewer.email, role: "viewer", state: "active" },
        { userId: removed.userId, displayName: null, email: removed.email, role: "editor", state: "removed" },
      ];
      for (const caller of [owner, editor, viewer]) expect(await membersOf(caller, spaceId)).toEqual(expected);
      expect(await outcome(await call(stranger, "GET", `/api/spaces/${spaceId}/members`))).toEqual([404, "not_found"]);
      expect(await outcome(await call(removed, "GET", `/api/spaces/${spaceId}/members`))).toEqual([404, "not_found"]);
    });

    it("makes a demoted member's next space-scoped write answer 403 space_read_only, and a promoted one's succeed", async () => {
      const owner = await newCaller();
      const member = await newCaller();
      const spaceId = await newSpace(owner);
      await joinSpace(owner, spaceId, member, "editor");
      const databases = databaseList.parse(
        await (await call(owner, "GET", `/api/spaces/${spaceId}/api/databases`)).json(),
      ).databases;
      const tasks = databases.find((database) => database.key === "tasks")!;
      const createTask = () =>
        call(member, "POST", `/api/spaces/${spaceId}/api/databases/${tasks.id}/items`, {
          properties: { name: "Task" },
        });
      expect((await createTask()).status).toBe(201);

      expect(
        await outcome(
          await call(owner, "PATCH", `/api/spaces/${spaceId}/members/${member.userId}`, { role: "viewer" }),
        ),
      ).toEqual([200, null]);
      expect(await outcome(await createTask())).toEqual([403, "space_read_only"]);

      await call(owner, "PATCH", `/api/spaces/${spaceId}/members/${member.userId}`, { role: "editor" });
      expect((await createTask()).status).toBe(201);
    });

    it.each([
      [
        "changing the role of the owner",
        "PATCH",
        (spaceId: string, owner: Caller) => `/api/spaces/${spaceId}/members/${owner.userId}`,
        { role: "viewer" },
      ],
      [
        "removing the owner",
        "POST",
        (spaceId: string, owner: Caller) => `/api/spaces/${spaceId}/members/${owner.userId}/remove`,
        undefined,
      ],
      ["transferring ownership to the owner", "POST", (spaceId: string) => `/api/spaces/${spaceId}/ownership`, "self"],
    ] as const)("answers 409 space_member_is_owner for %s", async (_label, method, path, body) => {
      const owner = await newCaller();
      const spaceId = await newSpace(owner);

      const response = await call(
        owner,
        method,
        path(spaceId, owner),
        body === "self" ? { userId: owner.userId } : body,
      );

      expect(await outcome(response)).toEqual([409, "space_member_is_owner"]);
      expect(await roleOf(spaceId, owner)).toEqual({ role: "owner", state: "active" });
    });

    it.each([
      ["a member who is not in the space", "stranger"],
      ["a member who left", "left"],
    ] as const)("answers 404 for a role change or removal of %s", async (_label, kind) => {
      const owner = await newCaller();
      const target = await newCaller();
      const spaceId = await newSpace(owner);
      if (kind === "left") {
        await joinSpace(owner, spaceId, target, "editor");
        await call(target, "POST", `/api/spaces/${spaceId}/leave`);
      }

      expect(
        await outcome(
          await call(owner, "PATCH", `/api/spaces/${spaceId}/members/${target.userId}`, { role: "viewer" }),
        ),
      ).toEqual([404, "not_found"]);
      expect(
        await outcome(await call(owner, "POST", `/api/spaces/${spaceId}/members/${target.userId}/remove`)),
      ).toEqual([404, "not_found"]);
      expect(await roleOf(spaceId, target)).toEqual(kind === "left" ? { role: "editor", state: "left" } : undefined);
    });

    it("answers 400 to a role change to owner or to nothing", async () => {
      const owner = await newCaller();
      const member = await newCaller();
      const spaceId = await newSpace(owner);
      await joinSpace(owner, spaceId, member, "editor");

      for (const body of [{ role: "owner" }, {}]) {
        expect(
          await outcome(await call(owner, "PATCH", `/api/spaces/${spaceId}/members/${member.userId}`, body)),
        ).toEqual([400, "validation_failed"]);
      }
      expect(await roleOf(spaceId, member)).toEqual({ role: "editor", state: "active" });
    });
  });

  describe("ownership", () => {
    it("makes the chosen member the owner and the previous owner an editor, with one active owner left", async () => {
      const owner = await newCaller();
      const successor = await newCaller();
      const spaceId = await newSpace(owner);
      await joinSpace(owner, spaceId, successor, "viewer");

      expect(
        await outcome(await call(owner, "POST", `/api/spaces/${spaceId}/ownership`, { userId: successor.userId })),
      ).toEqual([200, null]);

      expect(await roleOf(spaceId, successor)).toEqual({ role: "owner", state: "active" });
      expect(await roleOf(spaceId, owner)).toEqual({ role: "editor", state: "active" });
      expect(
        (
          await adminPool.query(
            "SELECT 1 FROM tenant_memberships WHERE tenant_id = $1 AND role = 'owner' AND state = 'active'",
            [spaceId],
          )
        ).rowCount,
      ).toBe(1);
      expect(await outcome(await call(successor, "PATCH", `/api/spaces/${spaceId}`, { name: "Mine now" }))).toEqual([
        200,
        null,
      ]);
      expect(await outcome(await call(owner, "PATCH", `/api/spaces/${spaceId}`, { name: "Not mine" }))).toEqual([
        403,
        "space_owner_required",
      ]);
      expect(await outcome(await call(owner, "POST", `/api/spaces/${spaceId}/leave`))).toEqual([200, null]);
      expect(await outcome(await call(successor, "POST", `/api/spaces/${spaceId}/leave`))).toEqual([
        409,
        "space_owner_cannot_leave",
      ]);
    });

    it("answers 404 for a target that is no active member and changes nothing", async () => {
      const owner = await newCaller();
      const removed = await newCaller();
      const stranger = await newCaller();
      const spaceId = await newSpace(owner);
      await joinSpace(owner, spaceId, removed, "editor");
      await call(owner, "POST", `/api/spaces/${spaceId}/members/${removed.userId}/remove`);

      for (const target of [removed, stranger]) {
        expect(
          await outcome(await call(owner, "POST", `/api/spaces/${spaceId}/ownership`, { userId: target.userId })),
        ).toEqual([404, "not_found"]);
      }
      expect(await roleOf(spaceId, owner)).toEqual({ role: "owner", state: "active" });
    });

    it("leaves exactly one owner when the owner starts two transfers at once", async () => {
      const owner = await newCaller();
      const first = await newCaller();
      const second = await newCaller();
      const spaceId = await newSpace(owner);
      await joinSpace(owner, spaceId, first, "editor");
      await joinSpace(owner, spaceId, second, "editor");

      const answers = await Promise.all(
        [first, second].map(async (successor) =>
          outcome(await call(owner, "POST", `/api/spaces/${spaceId}/ownership`, { userId: successor.userId })),
        ),
      );

      expect(answers.filter(([status]) => status === 200)).toHaveLength(1);
      expect(answers.filter(([status, code]) => status === 403 && code === "space_owner_required")).toHaveLength(1);
      const owners = await adminPool.query<{ user_id: string }>(
        "SELECT user_id FROM tenant_memberships WHERE tenant_id = $1 AND role = 'owner' AND state = 'active'",
        [spaceId],
      );
      expect(owners.rows).toHaveLength(1);
      expect([first.userId, second.userId]).toContain(owners.rows[0]?.user_id);
      expect(await roleOf(spaceId, owner)).toEqual({ role: "editor", state: "active" });
    });

    it("leaves exactly one owner when the owner and the successor change ownership at once", async () => {
      const owner = await newCaller();
      const successor = await newCaller();
      const spaceId = await newSpace(owner);
      await joinSpace(owner, spaceId, successor, "editor");

      const answers = await Promise.all([
        call(owner, "POST", `/api/spaces/${spaceId}/ownership`, { userId: successor.userId }),
        call(owner, "POST", `/api/spaces/${spaceId}/members/${successor.userId}/remove`),
      ]);

      // Whichever runs second finds the new state: the removal of an owner-to-be is 404 for the transfer, the
      // removal after a transfer is 403 because the caller is no longer the owner.
      const statuses = answers.map((response) => response.status);
      expect(statuses.filter((status) => status === 200)).toHaveLength(1);
      expect(statuses.filter((status) => status === 403 || status === 404)).toHaveLength(1);
      expect(
        (
          await adminPool.query(
            "SELECT 1 FROM tenant_memberships WHERE tenant_id = $1 AND role = 'owner' AND state = 'active'",
            [spaceId],
          )
        ).rowCount,
      ).toBe(1);
    });
  });

  describe("leaving", () => {
    it("lets a member leave, keeps the row and refuses the owner with 409 space_owner_cannot_leave", async () => {
      const owner = await newCaller();
      const member = await newCaller();
      const spaceId = await newSpace(owner);
      await joinSpace(owner, spaceId, member, "editor");

      expect(await outcome(await call(owner, "POST", `/api/spaces/${spaceId}/leave`))).toEqual([
        409,
        "space_owner_cannot_leave",
      ]);
      expect(await roleOf(spaceId, owner)).toEqual({ role: "owner", state: "active" });
      expect(await outcome(await call(member, "POST", `/api/spaces/${spaceId}/leave`))).toEqual([200, null]);
      expect(await roleOf(spaceId, member)).toEqual({ role: "editor", state: "left" });
    });

    it("answers 404 to a user who is no member and for an id that is no space", async () => {
      const owner = await newCaller();
      const stranger = await newCaller();
      const spaceId = await newSpace(owner);

      expect(await outcome(await call(stranger, "POST", `/api/spaces/${spaceId}/leave`))).toEqual([404, "not_found"]);
      expect(await outcome(await call(stranger, "POST", `/api/spaces/${stranger.tenantId}/leave`))).toEqual([
        404,
        "not_found",
      ]);
      expect(await outcome(await call(stranger, "POST", `/api/spaces/${randomUUID()}/leave`))).toEqual([
        404,
        "not_found",
      ]);
    });
  });

  describe("DELETE /api/spaces/:spaceId", () => {
    const listed = async (caller: Caller): Promise<string[]> =>
      spaceList.parse(await (await call(caller, "GET", "/api/spaces")).json()).spaces.map((space) => space.id);

    it("lets the owner delete the space with its name, and every member then gets 404 and no listing", async () => {
      const owner = await newCaller();
      const editor = await newCaller();
      const spaceId = await newSpace(owner, "Family");
      await joinSpace(owner, spaceId, editor, "editor");
      expect(await listed(editor)).toEqual([spaceId]);

      expect(await outcome(await call(owner, "DELETE", `/api/spaces/${spaceId}`, { name: "Family" }))).toEqual([
        200,
        null,
      ]);

      for (const caller of [owner, editor]) {
        expect(await outcome(await call(caller, "GET", `/api/spaces/${spaceId}/api/databases`))).toEqual([
          404,
          "not_found",
        ]);
        expect(await outcome(await call(caller, "GET", `/api/spaces/${spaceId}/members`))).toEqual([404, "not_found"]);
        expect(await listed(caller)).toEqual([]);
      }
      expect(
        (await adminPool.query<{ status: string }>("SELECT status FROM tenants WHERE id = $1", [spaceId])).rows,
      ).toEqual([{ status: "deleting" }]);
    });

    it.each([
      ["a wrong name", { name: "Other" }],
      ["no name", {}],
      ["a name that is no string", { name: 7 }],
    ])("answers 400 for %s and deletes nothing", async (_label, body) => {
      const owner = await newCaller();
      const spaceId = await newSpace(owner, "Family");

      expect(await outcome(await call(owner, "DELETE", `/api/spaces/${spaceId}`, body))).toEqual([
        400,
        "validation_failed",
      ]);
      expect(await outcome(await call(owner, "DELETE", `/api/spaces/${spaceId}`))).toEqual([400, "validation_failed"]);

      expect(await listed(owner)).toEqual([spaceId]);
      expect((await call(owner, "GET", `/api/spaces/${spaceId}/api/databases`)).status).toBe(200);
    });

    it("answers 403 to an editor and 404 to a non-member, and deletes nothing", async () => {
      const owner = await newCaller();
      const editor = await newCaller();
      const stranger = await newCaller();
      const spaceId = await newSpace(owner, "Family");
      await joinSpace(owner, spaceId, editor, "editor");

      for (const [caller, expected] of [
        [editor, [403, "space_owner_required"]],
        [stranger, [404, "not_found"]],
      ] as const) {
        for (const name of ["Family", "Other"]) {
          expect(await outcome(await call(caller, "DELETE", `/api/spaces/${spaceId}`, { name }))).toEqual(expected);
        }
      }

      expect(await listed(owner)).toEqual([spaceId]);
    });
  });

  describe("membership notifications", () => {
    it("notifies an invitee with an account in their personal tenant and nobody else, answering both addresses alike", async () => {
      const owner = await newCaller({ displayName: "Olga" });
      const invitee = await newCaller({ locale: "cs" });
      const spaceId = await newSpace(owner, "Family");
      const nobody = `${randomUUID()}@example.test`;

      const known = await invite(owner, spaceId, invitee.email, "editor");
      const unknown = await invite(owner, spaceId, nobody, "editor");

      expect([known.status, await known.json()]).toEqual([unknown.status, await unknown.json()]);
      const [notice] = await waitForNotices(invitee, 1);
      expect(notice).toMatchObject({
        kind: "space_invitation",
        title: "Olga vás pozval(a) do projektu „Family“",
        body: "Připojit se můžete jako editor.",
        link_href: "?page=project-invitations",
        source_table: "space_invitations",
        source_id: await pendingId(spaceId, invitee.email),
        tenant_id: invitee.tenantId,
        resolved_at: null,
      });
      await settleMails(owner, spaceId);
      expect(
        (await adminPool.query("SELECT 1 FROM notifications WHERE source_id = $1", [await pendingId(spaceId, nobody)]))
          .rowCount,
      ).toBe(0);
      expect(await noticesInSpaces()).toBe(0);
    });

    it("writes the invitation notification without a mailer", async () => {
      const owner = await newCaller();
      const invitee = await newCaller();
      const spaceId = await newSpace(owner, "Family");
      const sentBefore = mails.length;
      const dispatch = await createDispatcher(runtimePool, {
        passwordResetMailer: noopMailer,
        appBaseUrl: "https://alldots.example.test",
        setupToken: "unused-setup-token",
        moduleRegistry,
        blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-blobs-${randomUUID()}`)),
        maxFileSizeBytes: 10 * 1024 * 1024,
        customRouteDependencies: { throttle },
      });
      const unmailed = createServer(dispatch);
      await new Promise<void>((resolve) => unmailed.listen(0, "127.0.0.1", resolve));
      try {
        const address = unmailed.address();
        if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
        const response = await fetch(`http://127.0.0.1:${address.port}/api/spaces/${spaceId}/invitations`, {
          method: "POST",
          headers: owner.headers,
          body: JSON.stringify({ email: invitee.email, role: "viewer" }),
        });
        expect(response.status).toBe(202);
      } finally {
        await new Promise<void>((resolve) => unmailed.close(() => resolve()));
      }

      expect(await waitForNotices(invitee, 1)).toEqual([expect.objectContaining({ kind: "space_invitation" })]);
      expect(mails).toHaveLength(sentBefore);
    });

    it("leaves the invitee one unresolved notification when the invitation is renewed", async () => {
      const owner = await newCaller();
      const invitee = await newCaller();
      const spaceId = await newSpace(owner, "Family");

      await invite(owner, spaceId, invitee.email, "viewer");
      await waitForNotices(invitee, 1);
      await invite(owner, spaceId, invitee.email, "editor");

      const notices = await waitForNotices(invitee, 2);
      expect(notices.map((notice) => [notice.kind, notice.resolved_at === null])).toEqual([
        ["space_invitation", false],
        ["space_invitation", true],
      ]);
      expect(notices.filter((notice) => notice.resolved_at === null)).toEqual([
        expect.objectContaining({ body: "You can join as editor." }),
      ]);
    });

    it.each([
      [
        "accepting",
        (invitee: Caller, _owner: Caller, _spaceId: string, id: string) =>
          call(invitee, "POST", `/api/space-invitations/${id}/accept`),
      ],
      [
        "declining",
        (invitee: Caller, _owner: Caller, _spaceId: string, id: string) =>
          call(invitee, "POST", `/api/space-invitations/${id}/decline`),
      ],
      [
        "revoking",
        (_invitee: Caller, owner: Caller, spaceId: string, id: string) =>
          call(owner, "POST", `/api/spaces/${spaceId}/invitations/${id}/revoke`),
      ],
    ])("resolves the invitee's notification when %s the invitation", async (_label, answer) => {
      const owner = await newCaller();
      const invitee = await newCaller();
      const bystander = await newCaller();
      const spaceId = await newSpace(owner, "Family");
      await invite(owner, spaceId, invitee.email, "viewer");
      await invite(owner, spaceId, bystander.email, "viewer");
      await waitForNotices(invitee, 1);
      await waitForNotices(bystander, 1);

      expect((await answer(invitee, owner, spaceId, await pendingId(spaceId, invitee.email))).status).toBe(200);

      await vi.waitFor(async () =>
        expect((await noticesOf(invitee)).map((notice) => notice.resolved_at !== null)).toEqual([true]),
      );
      expect((await noticesOf(bystander)).map((notice) => notice.resolved_at)).toEqual([null]);
    });

    it("leaves no unresolved notification when the invitation is answered before it is written", async () => {
      const owner = await newCaller();
      const invitee = await newCaller();
      const spaceId = await newSpace(owner, "Family");

      await joinSpace(owner, spaceId, invitee, "viewer");
      await settleMails(owner, spaceId);
      await vi.waitFor(async () => expect((await noticesOf(invitee)).every((notice) => notice.resolved_at)).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect((await noticesOf(invitee)).filter((notice) => notice.resolved_at === null)).toEqual([]);
    });

    it("keeps the invitation and the answer 202 when the notification cannot be written", async () => {
      const owner = await newCaller();
      const invitee = await newCaller();
      const spaceId = await newSpace(owner, "Family");
      mails = [];
      // A state the API cannot produce: every insert of a space invitation notification is refused.
      await adminPool.query(
        `CREATE FUNCTION refuse_space_invitation_notice() RETURNS trigger LANGUAGE plpgsql AS
         $$ BEGIN RAISE EXCEPTION 'refused'; END $$`,
      );
      await adminPool.query(
        `CREATE TRIGGER refuse_space_invitation_notice BEFORE INSERT ON notifications
           FOR EACH ROW WHEN (NEW.kind = 'space_invitation') EXECUTE FUNCTION refuse_space_invitation_notice()`,
      );
      try {
        const response = await invite(owner, spaceId, invitee.email, "viewer");
        expect([response.status, okBody.parse(await response.json())]).toEqual([202, { ok: true }]);
        await vi.waitFor(() => expect(mails).toHaveLength(1));
      } finally {
        await adminPool.query("DROP TRIGGER refuse_space_invitation_notice ON notifications");
        await adminPool.query("DROP FUNCTION refuse_space_invitation_notice()");
      }

      expect(await invitationRows(spaceId, invitee.email)).toHaveLength(1);
      expect(await offersOf(invitee)).toHaveLength(1);
      expect(await noticesOf(invitee)).toEqual([]);
    });

    it("tells a removed member, a member whose role changed and a new owner, each in their own tenant and locale", async () => {
      const owner = await newCaller();
      const removed = await newCaller({ locale: "cs" });
      const demoted = await newCaller();
      const successor = await newCaller({ locale: "cs" });
      const spaceId = await newSpace(owner, "Family");
      await joinSpace(owner, spaceId, removed, "editor");
      await joinSpace(owner, spaceId, demoted, "editor");
      await joinSpace(owner, spaceId, successor, "viewer");
      const noticesBefore = await noticesInSpaces();

      expect((await call(owner, "POST", `/api/spaces/${spaceId}/members/${removed.userId}/remove`)).status).toBe(200);
      expect(
        (await call(owner, "PATCH", `/api/spaces/${spaceId}/members/${demoted.userId}`, { role: "viewer" })).status,
      ).toBe(200);
      expect((await call(owner, "POST", `/api/spaces/${spaceId}/ownership`, { userId: successor.userId })).status).toBe(
        200,
      );

      expect(await membershipNoticesOf(removed)).toEqual([
        expect.objectContaining({
          kind: "space_member_removed",
          title: "Byli jste odebráni z projektu „Family“",
          link_href: "?page=projects",
          source_table: "tenants",
          source_id: spaceId,
          tenant_id: removed.tenantId,
        }),
      ]);
      expect(await membershipNoticesOf(demoted)).toEqual([
        expect.objectContaining({
          kind: "space_role_changed",
          title: 'Your role in the project "Family" changed',
          body: 'Your role in "Family" is now viewer.',
          link_href: "?page=projects",
          tenant_id: demoted.tenantId,
        }),
      ]);
      const successorNotices = await membershipNoticesOf(successor);
      expect(successorNotices).toEqual([
        expect.objectContaining({
          kind: "space_role_changed",
          body: "Vaše role v projektu „Family“ je nyní vlastník.",
          tenant_id: successor.tenantId,
        }),
      ]);
      expect(await membershipNoticesOf(owner)).toEqual([]);
      expect(await noticesInSpaces()).toBe(noticesBefore);
    });

    it("tells nobody when a member leaves, and the owner nothing about their own action", async () => {
      const owner = await newCaller();
      const member = await newCaller();
      const spaceId = await newSpace(owner, "Family");
      await joinSpace(owner, spaceId, member, "editor");

      expect((await call(member, "POST", `/api/spaces/${spaceId}/leave`)).status).toBe(200);

      expect(await membershipNoticesOf(member)).toEqual([]);
      expect(await membershipNoticesOf(owner)).toEqual([]);
    });

    it("tells every other active member that the space was deleted, by the name it had, and nobody else", async () => {
      const owner = await newCaller();
      const editor = await newCaller({ locale: "cs" });
      const viewer = await newCaller();
      const left = await newCaller();
      const removed = await newCaller();
      const invited = await newCaller();
      const spaceId = await newSpace(owner, "Family");
      for (const [member, role] of [
        [editor, "editor"],
        [viewer, "viewer"],
        [left, "editor"],
        [removed, "editor"],
      ] as const) {
        await joinSpace(owner, spaceId, member, role);
      }
      await call(left, "POST", `/api/spaces/${spaceId}/leave`);
      await call(owner, "POST", `/api/spaces/${spaceId}/members/${removed.userId}/remove`);
      await invite(owner, spaceId, invited.email, "viewer");
      await waitForNotices(invited, 1);
      const removedBefore = await membershipNoticesOf(removed);

      expect(await outcome(await call(owner, "DELETE", `/api/spaces/${spaceId}`, { name: "Family" }))).toEqual([
        200,
        null,
      ]);

      expect(await membershipNoticesOf(editor)).toEqual([
        expect.objectContaining({
          kind: "space_deleted",
          title: "Projekt „Family“ už s vámi není sdílený",
          link_href: "?page=projects",
          tenant_id: editor.tenantId,
        }),
      ]);
      expect(await membershipNoticesOf(viewer)).toEqual([
        expect.objectContaining({
          kind: "space_deleted",
          title: 'The project "Family" is no longer shared with you',
          tenant_id: viewer.tenantId,
        }),
      ]);
      expect(await membershipNoticesOf(owner)).toEqual([]);
      expect(await membershipNoticesOf(left)).toEqual([]);
      expect(await membershipNoticesOf(removed)).toEqual(removedBefore);
      expect((await noticesOf(invited)).map((notice) => notice.kind)).toEqual(["space_invitation"]);
      expect(await noticesInSpaces()).toBe(0);
    });
  });

  describe("account deletion with spaces", () => {
    const deleteAccount = (caller: Caller): Promise<Response> =>
      call(caller, "POST", "/api/account/delete", { password: PASSWORD });

    const statusOf = async (tenantId: string): Promise<string | undefined> =>
      (await adminPool.query<{ status: string }>("SELECT status FROM tenants WHERE id = $1", [tenantId])).rows[0]
        ?.status;

    it("answers 409 with the spaces to hand over to an owner of a space with other members, and changes nothing", async () => {
      const owner = await newCaller();
      const editor = await newCaller();
      const admin = await newCaller({ role: "admin" });
      const sharedId = await newSpace(owner, "Shared");
      const aloneId = await newSpace(owner, "Alone");
      await joinSpace(owner, sharedId, editor, "editor");

      const own = await deleteAccount(owner);
      const asAdmin = await call(admin, "POST", `/api/admin/accounts/${owner.userId}/delete`);

      for (const response of [own, asAdmin]) {
        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({
          error: { code: "space_ownership_pending", details: { spaceIds: [sharedId] } },
        });
      }
      expect(await statusOf(owner.tenantId)).toBe("active");
      expect(await statusOf(sharedId)).toBe("active");
      expect(await statusOf(aloneId)).toBe("active");
    });

    it("deletes the spaces an owner has alone with the account", async () => {
      const owner = await newCaller();
      const alone = await newSpace(owner, "Alone");

      expect((await deleteAccount(owner)).status).toBe(202);

      expect(await statusOf(owner.tenantId)).toBe("deleting");
      expect(await statusOf(alone)).toBe("deleting");
    });

    it("removes a member from every space and leaves the spaces", async () => {
      const owner = await newCaller();
      const member = await newCaller();
      const spaceId = await newSpace(owner, "Shared");
      await joinSpace(owner, spaceId, member, "editor");

      expect((await deleteAccount(member)).status).toBe(202);

      expect(await roleOf(spaceId, member)).toEqual({ role: "editor", state: "removed" });
      expect(await statusOf(spaceId)).toBe("active");
      expect((await call(owner, "GET", `/api/spaces/${spaceId}/api/databases`)).status).toBe(200);
    });

    it("an admin deletes an owner whose spaces have no other active member", async () => {
      const owner = await newCaller();
      const admin = await newCaller({ role: "admin" });
      const alone = await newSpace(owner, "Alone");

      expect((await call(admin, "POST", `/api/admin/accounts/${owner.userId}/delete`)).status).toBe(202);

      expect(await statusOf(owner.tenantId)).toBe("deleting");
      expect(await statusOf(alone)).toBe("deleting");
    });
  });

  describe("PATCH /api/spaces/:spaceId", () => {
    it("changes the name listed by GET /api/spaces and the time zone the space reads", async () => {
      const owner = await newCaller();
      const spaceId = await newSpace(owner, "Before");

      const response = await call(owner, "PATCH", `/api/spaces/${spaceId}`, {
        name: "  After  ",
        locale: "cs",
        color: "#A1B2C3",
        icon: "home",
        timezone: "Asia/Tokyo",
      });

      expect(response.status).toBe(200);
      const expected = {
        id: spaceId,
        name: "After",
        role: "owner",
        locale: "cs",
        color: "#A1B2C3",
        icon: "home",
        timezone: "Asia/Tokyo",
      };
      expect(oneSpace.parse(await response.json()).space).toEqual(expected);
      const listed = await call(owner, "GET", "/api/spaces");
      expect(spaceList.parse(await listed.json()).spaces).toEqual([expected]);
      expect(
        await runInTenant(spaceId, () => withTransaction(runtimePool, (client) => getSystemTimezone(client))),
      ).toBe("Asia/Tokyo");
      expect(
        await runInTenant(owner.tenantId, () => withTransaction(runtimePool, (client) => getSystemTimezone(client))),
      ).toBe("Europe/Prague");
    });

    it("keeps the fields of the request that are absent and clears a color or icon given as null", async () => {
      const owner = await newCaller();
      const spaceId = await newSpace(owner, "Keep");
      await call(owner, "PATCH", `/api/spaces/${spaceId}`, { color: "#000000", icon: "star" });

      const response = await call(owner, "PATCH", `/api/spaces/${spaceId}`, { color: null });

      expect(oneSpace.parse(await response.json()).space).toMatchObject({
        name: "Keep",
        color: null,
        icon: "star",
      });
    });

    it.each([
      ["an empty update", {}],
      ["an unknown field", { role: "owner" }],
      ["a blank name", { name: " " }],
      ["a name with a NUL character", { name: "a\u0000b" }],
      ["an unknown locale", { locale: "de" }],
      ["a color that is no hex color", { color: "red" }],
      ["an icon that is no icon key", { icon: "Not An Icon" }],
      ["a time zone that is an offset", { timezone: "+02:00" }],
      ["a time zone that is unknown", { timezone: "Mars/Olympus" }],
    ])("answers 400 for %s and changes nothing", async (_label, body) => {
      const owner = await newCaller();
      const spaceId = await newSpace(owner, "Same");

      expect(await outcome(await call(owner, "PATCH", `/api/spaces/${spaceId}`, body))).toEqual([
        400,
        "validation_failed",
      ]);

      const summary = await call(owner, "GET", "/api/spaces");
      expect(spaceList.parse(await summary.json()).spaces).toMatchObject([{ name: "Same", timezone: "Europe/Prague" }]);
    });
  });

  const inTenant = <T>(tenantId: string, read: (client: PoolClient) => Promise<T>): Promise<T> =>
    runInTenant(tenantId, () => withTransaction(runtimePool, read));

  const spacePrefix = (spaceId: string): string => `/api/spaces/${spaceId}/api`;

  async function databaseIdOf(caller: Caller, prefix: string, moduleId: string): Promise<string> {
    const response = await call(caller, "GET", `${prefix}/databases?limit=200`);
    const { databases } = z
      .object({ databases: z.array(z.object({ id: z.string(), ownerModuleId: z.string().nullable() })) })
      .parse(await response.json());
    const database = databases.find((candidate) => candidate.ownerModuleId === moduleId);
    if (!database) throw new Error(`The tenant lists no ${moduleId} database`);
    return database.id;
  }

  const versionOf = async (caller: Caller, itemPath: string): Promise<string> =>
    z.object({ version: z.string() }).parse(await (await call(caller, "GET", itemPath)).json()).version;

  async function newTask(
    caller: Caller,
    prefix: string,
    properties: Record<string, unknown> = { name: "Shopping" },
  ): Promise<string> {
    const databaseId = await databaseIdOf(caller, prefix, "tasks");
    const response = await call(caller, "POST", `${prefix}/databases/${databaseId}/items`, { properties });
    expect(response.status).toBe(201);
    return z.object({ id: z.string() }).parse(await response.json()).id;
  }

  describe("the System settings item", () => {
    interface SettingsItem {
      databaseId: string;
      itemId: string;
    }

    async function settingsItem(caller: Caller, prefix: string): Promise<SettingsItem> {
      const databaseId = await databaseIdOf(caller, prefix, "systemSettings");
      const queried = await call(caller, "POST", `${prefix}/databases/${databaseId}/query`, {});
      const { items } = z.object({ items: z.array(z.object({ id: z.string() })) }).parse(await queried.json());
      const [item] = items;
      if (!item) throw new Error("The System settings database has no item");
      return { databaseId, itemId: item.id };
    }

    /** What a refused write must leave alone: every settings item, the zone members read and the daily heartbeats. */
    async function settingsState(owner: Caller, spaceId: string, databaseId: string) {
      const listed = spaceList.parse(await (await call(owner, "GET", "/api/spaces")).json());
      return inTenant(spaceId, async (client) => ({
        zone: listed.spaces.find((space) => space.id === spaceId)?.timezone,
        items: (
          await client.query<{ id: string; properties: unknown; trashed: boolean }>(
            "SELECT id, properties, deleted_at IS NOT NULL AS trashed FROM items WHERE database_id = $1 ORDER BY id",
            [databaseId],
          )
        ).rows,
        fires: (
          await client.query<{ at: Date }>(
            `SELECT next_fire_at AS at FROM project_heartbeats
              WHERE enabled AND rule->>'kind' = 'dailyTime' ORDER BY id`,
          )
        ).rows.map((row) => row.at.toISOString()),
      }));
    }

    it.each(["editor", "owner"] as const)(
      "refuses every write of it to the %s of a space, and the owner's route then still changes the zone",
      async (role) => {
        const owner = await newCaller();
        const editor = await newCaller();
        const spaceId = await newSpace(owner);
        await joinSpace(owner, spaceId, editor, "editor");
        const caller = role === "owner" ? owner : editor;
        const prefix = spacePrefix(spaceId);
        const { databaseId, itemId } = await settingsItem(caller, prefix);
        const itemPath = `${prefix}/items/${itemId}`;
        const createPath = `${prefix}/databases/${databaseId}/items`;
        const ifVersion = await versionOf(caller, itemPath);
        const before = await settingsState(owner, spaceId, databaseId);
        expect(before).toMatchObject({ zone: "Europe/Prague", items: [{ id: itemId, trashed: false }] });
        expect(before.fires).not.toEqual([]);

        const writes: [Method, string, unknown?][] = [
          ["PATCH", itemPath, { properties: { timezone: "Asia/Tokyo" }, ifVersion }],
          ["PATCH", itemPath, { properties: { name: "Renamed" }, ifVersion }],
          ["PATCH", itemPath, { properties: {}, ifVersion }],
          ["POST", createPath, { properties: { name: "Second", timezone: "Asia/Tokyo" } }],
          ["POST", createPath, { properties: {} }],
          ["DELETE", itemPath],
          ["POST", `${itemPath}/restore`],
          ["POST", `${prefix}/trash/restore`, { itemIds: [itemId] }],
        ];
        for (const [method, path, body] of writes) {
          expect(await outcome(await call(caller, method, path, body)), `${method} ${path}`).toEqual([
            403,
            "owner_violation",
          ]);
        }
        expect(await settingsState(owner, spaceId, databaseId)).toEqual(before);

        const change = { timezone: "Asia/Tokyo" };
        expect(await outcome(await call(editor, "PATCH", `/api/spaces/${spaceId}`, change))).toEqual([
          403,
          "space_owner_required",
        ]);
        expect(await settingsState(owner, spaceId, databaseId)).toEqual(before);
        expect((await call(owner, "PATCH", `/api/spaces/${spaceId}`, change)).status).toBe(200);
        const after = await settingsState(owner, spaceId, databaseId);
        expect(after).toMatchObject({
          zone: "Asia/Tokyo",
          items: [{ id: itemId, properties: { timezone: "Asia/Tokyo" }, trashed: false }],
        });
        expect(after.items).toHaveLength(1);
        expect(after.fires).toHaveLength(before.fires.length);
        for (const [index, fire] of after.fires.entries()) expect(fire).not.toBe(before.fires[index]);
      },
    );

    it("refuses an agent run of the space the same writes and queues no approval request", async () => {
      const owner = await newCaller();
      const spaceId = await newSpace(owner);
      const prefix = spacePrefix(spaceId);
      const { databaseId, itemId } = await settingsItem(owner, prefix);
      const projects = await databaseIdOf(owner, prefix, "projects");
      const created = await call(owner, "POST", `${prefix}/databases/${projects}/items`, {
        properties: { name: "Home" },
      });
      const agentProjectItemId = z.object({ id: z.string() }).parse(await created.json()).id;
      const run = await inTenant(spaceId, (client) =>
        createAgentRun(client, { projectItemId: agentProjectItemId, triggeredBy: "heartbeat", task: "Probe" }),
      );
      const gateway = createGenericOperationGateway(
        runtimePool,
        await createCollectionMetadataResolver(moduleRegistry),
      );
      const asAgent = (operation: "item.create" | "item.patch" | "item.delete", input: unknown): Promise<unknown> =>
        runInTenant(spaceId, () =>
          gateway.invoke(
            operation,
            { userId: owner.userId, runId: run.id, agentProjectItemId },
            new Set(CAPABILITY_IDS),
            input,
          ),
        );
      const approvalRequests = async (): Promise<string[]> =>
        inTenant(spaceId, async (client) =>
          (await client.query<{ tool_name: string }>("SELECT tool_name FROM approval_requests")).rows.map(
            (row) => row.tool_name,
          ),
        );
      const before = await settingsState(owner, spaceId, databaseId);
      const ifVersion = await versionOf(owner, `${prefix}/items/${itemId}`);

      for (const [operation, input] of [
        ["item.patch", { itemId, properties: { timezone: "Asia/Tokyo" }, ifVersion }],
        ["item.create", { databaseId, properties: { name: "Second", timezone: "Asia/Tokyo" } }],
        ["item.delete", { itemId }],
      ] as const) {
        await expect(asAgent(operation, input), operation).rejects.toMatchObject({
          status: 403,
          code: "owner_violation",
        });
      }

      expect(await approvalRequests()).toEqual([]);
      expect(await settingsState(owner, spaceId, databaseId)).toEqual(before);

      // The same run's delete of an ordinary item is queued.
      const taskId = await newTask(owner, prefix);
      await expect(asAgent("item.delete", { itemId: taskId })).rejects.toMatchObject({ code: "approval_required" });
      expect(await approvalRequests()).toEqual(["item.delete"]);
    });

    it("leaves an editor every write of an ordinary item of the space", async () => {
      const owner = await newCaller();
      const editor = await newCaller();
      const spaceId = await newSpace(owner);
      await joinSpace(owner, spaceId, editor, "editor");
      const prefix = spacePrefix(spaceId);
      const itemPath = `${prefix}/items/${await newTask(editor, prefix)}`;

      const patch = { properties: { name: "Groceries" }, ifVersion: await versionOf(editor, itemPath) };
      expect((await call(editor, "PATCH", itemPath, patch)).status).toBe(200);
      expect((await call(editor, "DELETE", itemPath)).status).toBe(200);
      expect((await call(editor, "GET", itemPath)).status).toBe(404);
      expect((await call(editor, "POST", `${itemPath}/restore`)).status).toBe(200);

      expect(await (await call(editor, "GET", itemPath)).json()).toMatchObject({ properties: { name: "Groceries" } });
    });

    it("stays the person's own in a personal tenant, who changes the zone and trashes and restores it", async () => {
      const person = await newCaller();
      const itemPath = `/api/items/${(await settingsItem(person, "/api")).itemId}`;
      const zone = (): Promise<string> => inTenant(person.tenantId, (client) => getSystemTimezone(client));

      const patch = { properties: { timezone: "Asia/Tokyo" }, ifVersion: await versionOf(person, itemPath) };
      expect((await call(person, "PATCH", itemPath, patch)).status).toBe(200);
      expect(await zone()).toBe("Asia/Tokyo");
      expect((await call(person, "DELETE", itemPath)).status).toBe(200);
      expect((await call(person, "POST", `${itemPath}/restore`)).status).toBe(200);
      expect((await call(person, "GET", itemPath)).status).toBe(200);
    });
  });

  describe("the search documents of a space", () => {
    const REBUILD = CORE_TASK_NAMES.ITEM_SEARCH_BACKFILL;

    const rebuildsOf = async (tenantId: string): Promise<unknown[]> =>
      (await readJobPayloadsByIdentifier(adminPool, REBUILD)).filter(
        (payload) => z.looseObject({ tenantId: z.string() }).parse(payload).tenantId === tenantId,
      );

    async function runRebuilds(): Promise<void> {
      const task = createApiCoreTaskList(runtimePool, createActionRegistry())[REBUILD];
      if (!task) throw new Error(`No task ${REBUILD}`);
      await runOnce({ pgPool: adminPool }, { [REBUILD]: task });
    }

    async function isFound(caller: Caller, prefix: string, term: string, itemId: string): Promise<boolean> {
      const response = await call(caller, "GET", `${prefix}/search?scope=task&q=${encodeURIComponent(term)}`);
      expect(response.status).toBe(200);
      const { groups } = z
        .object({ groups: z.array(z.object({ items: z.array(z.object({ itemId: z.string() })) })) })
        .parse(await response.json());
      return groups.some((group) => group.items.some((item) => item.itemId === itemId));
    }

    it("are rebuilt in the new language after the owner changes it, and by no other change", async () => {
      const owner = await newCaller({ locale: "cs" });
      const spaceId = await newSpace(owner, "Domov");
      const prefix = spacePrefix(spaceId);
      const taskId = await newTask(owner, prefix, { name: "Zavolat", status: "done" });
      const foundBy = async (): Promise<Record<string, boolean>> => ({
        Splněno: await isFound(owner, prefix, "Splněno", taskId),
        Done: await isFound(owner, prefix, "Done", taskId),
      });
      await runRebuilds();
      expect(await foundBy()).toEqual({ Splněno: true, Done: false });

      for (const update of [
        { locale: "cs" },
        { name: "Doma" },
        { name: "Dům", locale: "cs", timezone: "Asia/Tokyo" },
      ]) {
        expect((await call(owner, "PATCH", `/api/spaces/${spaceId}`, update)).status).toBe(200);
      }
      expect(await rebuildsOf(spaceId)).toEqual([]);

      expect((await call(owner, "PATCH", `/api/spaces/${spaceId}`, { locale: "en" })).status).toBe(200);
      expect(await rebuildsOf(spaceId)).toHaveLength(1);
      expect(await rebuildsOf(owner.tenantId)).toEqual([]);
      await runRebuilds();

      expect(await foundBy()).toEqual({ Splněno: false, Done: true });
    });
  });
});
