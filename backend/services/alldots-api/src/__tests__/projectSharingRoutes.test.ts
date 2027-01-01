import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { WebSocket } from "ws";
import { runInTenant } from "@alldots/shared";
import { createSyncServer, wireRealtimeHooks } from "@alldots/realtime";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import { createProjectTreeWorld, type ProjectTreeWorld } from "@alldots/data/testSupport/projectTreeFixtures";
import {
  letLeaseRunOut,
  runTransfer,
  transfersOf,
  type StoredTransfer,
} from "@alldots/data/testSupport/projectTransferFixtures";
import {
  FakeCalendarProvider,
  remoteEvent,
  runQueuedBoundEventPushes,
  syncAccountCalendars,
  syncedEventId,
} from "@alldots/data/testSupport/accountCalendarFixture";
import {
  createUser,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  setShareInvitationDelivery,
  type PasswordResetMailer,
  type SendSpaceInvitationEmailInput,
  type SpaceInvitationMailer,
} from "@alldots/data";
import { createDispatcher } from "../app.js";
import { createClientIpThrottle, type ClientIpThrottle } from "../clientIpThrottle.js";

// The sharing of a project through the real dispatcher on a runtime-role pool; the job of a transfer is run by hand.

const PASSWORD = "s3cret-password";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

const sharingBody = z.object({
  sharing: z.strictObject({
    projectId: z.string(),
    rootProjectId: z.string(),
    rootProjectName: z.string(),
    state: z.string(),
    role: z.string(),
    spaceId: z.string().nullable(),
    progress: z.strictObject({ bytesDone: z.number(), bytesTotal: z.number() }).nullable(),
    failure: z.unknown(),
  }),
});

interface Caller {
  userId: string;
  tenantId: string;
  email: string;
  token: string;
  world: ProjectTreeWorld;
  headers: Record<string, string>;
}

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

describe("project sharing routes", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let server: Server;
  let sync: Awaited<ReturnType<typeof createSyncServer>>;
  let baseUrl: string;
  let throttle: ClientIpThrottle;
  let mails: SendSpaceInvitationEmailInput[];
  let beforeMail: (() => Promise<void>) | undefined;
  const sessions = new Map<string, { tenantId: string; userId: string }>();

  const mailer: SpaceInvitationMailer = {
    async sendSpaceInvitationEmail(input) {
      await beforeMail?.();
      mails.push(input);
    },
  };

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    await resetDatabase(adminPool);
    throttle = createClientIpThrottle();
    mails = [];
    setShareInvitationDelivery({ mailer, appBaseUrl: "https://alldots.example.test" });
    wireRealtimeHooks(runtimePool);
    sync = await createSyncServer(runtimePool, {
      authenticate: async (req) => {
        const token = new URL(req.url ?? "/", "http://localhost").searchParams.get("token") ?? "";
        const session = sessions.get(token);
        return session ? { ...session, sessionId: randomUUID() } : null;
      },
      revalidateSession: async () => true,
      heartbeatIntervalMs: 30_000,
    });
    const dispatch = await createDispatcher(runtimePool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "https://alldots.example.test",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-blobs-${randomUUID()}`)),
      maxFileSizeBytes: 10 * 1024 * 1024,
      customRouteDependencies: { throttle },
    });
    server = createServer(dispatch);
    server.on("upgrade", (req, socket, head) => sync.handleUpgrade(req, socket, head));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    baseUrl = `http://127.0.0.1:${address.port}`;
  }, 180_000);

  afterAll(async () => {
    setShareInvitationDelivery(null);
    await sync?.close();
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
    sessions.set(token, { tenantId, userId: user.id });
    return {
      userId: user.id,
      tenantId,
      email,
      token,
      world: await createProjectTreeWorld(runtimePool, tenantId),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    };
  }

  const call = (caller: Caller, method: Method, path: string, body?: unknown): Promise<Response> =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: caller.headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** The status and the parsed body of an answer. */
  async function answer(caller: Caller, method: Method, path: string, body?: unknown): Promise<[number, unknown]> {
    const response = await call(caller, method, path, body);
    return [response.status, await response.json()];
  }

  const sharingOf = async (caller: Caller, projectId: string) =>
    sharingBody.parse((await answer(caller, "GET", `/api/projects/${projectId}/sharing`))[1]).sharing;

  const share = (owner: Caller, projectId: string, ...invited: [Caller, "editor" | "viewer"][]) =>
    answer(owner, "POST", `/api/projects/${projectId}/sharing`, {
      invitations: invited.map(([member, role]) => ({ email: member.email, role })),
    });

  async function runTransfersOf(projectId: string): Promise<void> {
    const { rows } = await adminPool.query<{ id: string }>(
      "SELECT id FROM project_transfers WHERE project_item_id = $1 AND state IN ('preparing', 'settling') ORDER BY created_at",
      [projectId],
    );
    for (const { id } of rows) await runTransfer(runtimePool, id);
  }

  async function offerOf(member: Caller, projectId: string): Promise<string> {
    const [, body] = await answer(member, "GET", "/api/space-invitations");
    const offers = z
      .object({ invitations: z.array(z.object({ id: z.string(), project: z.object({ id: z.string() }).nullable() })) })
      .parse(body).invitations;
    const offer = offers.find((candidate) => candidate.project?.id === projectId);
    if (!offer) throw new Error("The invitation was not offered");
    return offer.id;
  }

  const accept = async (member: Caller, projectId: string) =>
    answer(member, "POST", `/api/space-invitations/${await offerOf(member, projectId)}/accept`);

  /** A shared project of a new owner with an editor and a viewer who accepted. */
  async function sharedProject(name = "Garden") {
    const owner = await newCaller({ displayName: "Olga" });
    const editor = await newCaller({ displayName: "Eda" });
    const viewer = await newCaller();
    const root = await owner.world.newProject({ name });
    expect((await share(owner, root, [editor, "editor"], [viewer, "viewer"]))[0]).toBe(202);
    await runTransfersOf(root);
    await accept(editor, root);
    await accept(viewer, root);
    const spaceId = (await sharingOf(owner, root)).spaceId!;
    return { owner, editor, viewer, root, spaceId };
  }

  const titlesOf = async (caller: Caller, kind: string): Promise<string[]> => {
    const { rows } = await adminPool.query<{ title: string }>(
      "SELECT title FROM notifications WHERE tenant_id = $1 AND kind = $2 ORDER BY created_at",
      [caller.tenantId, kind],
    );
    return rows.map((row) => row.title);
  };

  /** The status of renaming an item, at the version the caller reads. */
  async function rename(caller: Caller, path: string, name: string): Promise<number> {
    const [, item] = await answer(caller, "GET", path);
    const { version } = z.object({ version: z.string() }).parse(item);
    return (await call(caller, "PATCH", path, { properties: { name }, ifVersion: version })).status;
  }

  /** A socket of the caller, and `<space id>:<item id>` of each frame about an item of a space it has received. */
  async function listen(caller: Caller) {
    const socket = new WebSocket(`${baseUrl.replace("http", "ws")}/api/sync?token=${caller.token}`);
    const changed = new Set<string>();
    socket.on("message", (data) => {
      const frame = z
        .object({ spaceId: z.string(), itemId: z.string() })
        .safeParse(JSON.parse(Buffer.isBuffer(data) ? data.toString("utf8") : "{}"));
      if (frame.success) changed.add(`${frame.data.spaceId}:${frame.data.itemId}`);
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    return { changed, close: () => socket.close() };
  }

  it("shares a project with another person, who works in it until the owner ends the sharing", async () => {
    const owner = await newCaller({ displayName: "Olga" });
    const member = await newCaller();
    const root = await owner.world.newProject({ name: "Cottage" });
    const sub = await owner.world.newProject({ name: "Roof" });
    await owner.world.setParent(sub, root);
    const task = await owner.world.newLinkedItem("tasks", "project", root, { name: "Order tiles" });
    const file = await owner.world.newLinkedItem("files", "projects", root, { name: "quote.pdf" });
    const event = await owner.world.newLinkedItem("events", "project", sub, { name: "Visit", date: "2027-03-14" });
    const [, pages] = await answer(owner, "POST", `/api/items/${root}/page/subpages`, { title: "Notes" });
    const page = z.object({ pages: z.tuple([z.object({ pageItemId: z.string() })]) }).parse(pages).pages[0].pageItemId;

    const [status, started] = await share(owner, root, [member, "editor"]);
    expect(status).toBe(202);
    expect(sharingBody.parse(started).sharing).toMatchObject({ state: "preparing", spaceId: null });
    await runTransfersOf(root);
    const { spaceId } = await sharingOf(owner, root);
    expect(await sharingOf(owner, root)).toMatchObject({ state: "shared" });

    const [, offers] = await answer(member, "GET", "/api/space-invitations");
    expect(offers).toMatchObject({
      invitations: [{ project: { id: root, name: "Cottage" }, inviterName: "Olga", role: "editor" }],
    });
    expect(await accept(member, root)).toEqual([200, { ok: true, spaceId, project: { id: root, name: "Cottage" } }]);

    const inSpace = (path: string) => `/api/spaces/${spaceId}${path}`;
    for (const id of [root, sub, task, page, file, event]) {
      expect((await call(member, "GET", inSpace(`/api/items/${id}`))).status, id).toBe(200);
    }
    const ownerSocket = await listen(owner);
    const memberSocket = await listen(member);
    try {
      for (const id of [task, file, event]) {
        // A File keeps the extension in its name.
        const name = id === file ? "offer.pdf" : "Changed";
        expect(await rename(member, inSpace(`/api/items/${id}`), name), id).toBe(200);
        await vi.waitFor(() => expect(ownerSocket.changed).toContain(`${spaceId}:${id}`));
      }
      const text = { placement: "end", markdown: "Sow in May" };
      expect((await call(member, "POST", inSpace(`/api/items/${page}/page/insert`), text)).status).toBe(200);
      await vi.waitFor(() => expect(ownerSocket.changed).toContain(`${spaceId}:${page}`));
      // The member has written neither of these, so only the owner's change can explain a frame about them.
      for (const id of [root, sub]) {
        expect(await rename(owner, inSpace(`/api/items/${id}`), "Renamed"), id).toBe(200);
        await vi.waitFor(() => expect(memberSocket.changed).toContain(`${spaceId}:${id}`));
      }
    } finally {
      ownerSocket.close();
      memberSocket.close();
    }

    expect((await answer(owner, "POST", `/api/projects/${root}/sharing/end`, { trash: false }))[0]).toBe(202);
    await runTransfersOf(root);
    expect((await call(member, "GET", inSpace(`/api/items/${task}`))).status).toBe(404);
    expect((await call(member, "GET", `/api/projects/${root}/sharing`)).status).toBe(404);
    expect(await sharingOf(owner, root)).toMatchObject({ state: "none", spaceId: null });
    for (const id of [root, sub, task, page, file, event]) {
      expect((await call(owner, "GET", `/api/items/${id}`)).status, id).toBe(200);
    }
  });

  it("answers every request of the sharing with the fields of the contract, and every refusal with its code", async () => {
    const owner = await newCaller();
    const stranger = await newCaller();
    const guest = await newCaller();
    const root = await owner.world.newProject({ name: "Garden" });
    const sub = await owner.world.newProject({ name: "Beds" });
    await owner.world.setParent(sub, root);
    const invitations = [{ email: guest.email, role: "editor" }];
    const state = (projectId: string, over: object) => ({
      sharing: {
        projectId,
        rootProjectId: root,
        rootProjectName: "Garden",
        state: "shared",
        role: "owner",
        spaceId: expect.any(String),
        progress: null,
        failure: null,
        ...over,
      },
    });
    const refused = (code: string) => ({ error: expect.objectContaining({ code }) });
    type Case = [string, Caller, Method, string, unknown, number, unknown];
    const run = async (cases: Case[]) => {
      for (const [name, caller, method, path, body, status, expected] of cases) {
        expect(await answer(caller, method, `/api/projects/${path}`, body), name).toEqual([status, expected]);
      }
    };

    await run([
      [
        "state of an unshared one",
        owner,
        "GET",
        `${root}/sharing`,
        undefined,
        200,
        state(root, { state: "none", spaceId: null }),
      ],
      [
        "state of a subproject",
        owner,
        "GET",
        `${sub}/sharing`,
        undefined,
        200,
        state(sub, { rootProjectId: sub, rootProjectName: "Beds", state: "none", spaceId: null }),
      ],
      ["a stranger's state", stranger, "GET", `${root}/sharing`, undefined, 404, refused("not_found")],
      ["a stranger's preview", stranger, "GET", `${root}/sharing/preview`, undefined, 404, refused("not_found")],
      ["a stranger's share", stranger, "POST", `${root}/sharing`, { invitations }, 404, refused("not_found")],
      ["a stranger's end", stranger, "POST", `${root}/sharing/end`, { trash: false }, 404, refused("not_found")],
      [
        "end of an unshared one",
        owner,
        "POST",
        `${root}/sharing/end`,
        { trash: false },
        409,
        refused("project_not_shared"),
      ],
      ["no invitation", owner, "POST", `${root}/sharing`, { invitations: [] }, 400, refused("validation_failed")],
      [
        "too many invitations",
        owner,
        "POST",
        `${root}/sharing`,
        { invitations: Array.from({ length: 21 }, () => invitations[0]) },
        400,
        refused("validation_failed"),
      ],
      [
        "an unknown role",
        owner,
        "POST",
        `${root}/sharing`,
        { invitations: [{ email: guest.email, role: "owner" }] },
        400,
        refused("validation_failed"),
      ],
      [
        "a switch that is no boolean",
        owner,
        "POST",
        `${root}/sharing`,
        { invitations, calendarWriteThrough: 1 },
        400,
        refused("validation_failed"),
      ],
      ["a flag that is no boolean", owner, "POST", `${root}/sharing/end`, {}, 400, refused("validation_failed")],
      [
        "share",
        owner,
        "POST",
        `${root}/sharing`,
        { invitations },
        202,
        state(root, { state: "preparing", spaceId: null, progress: expect.anything() }),
      ],
      [
        "share repeated with another body",
        owner,
        "POST",
        `${root}/sharing`,
        {},
        202,
        state(root, { state: "preparing", spaceId: null, progress: expect.anything() }),
      ],
      [
        "a subproject on its way",
        owner,
        "GET",
        `${sub}/sharing`,
        undefined,
        200,
        state(sub, { state: "preparing", spaceId: null, progress: expect.anything() }),
      ],
      [
        "share of a subproject on its way",
        owner,
        "POST",
        `${sub}/sharing`,
        { invitations },
        409,
        refused("project_transfer_running"),
      ],
    ]);
    await runTransfersOf(root);
    await accept(guest, root);
    await run([
      ["shared", owner, "GET", `${root}/sharing`, undefined, 200, state(root, {})],
      ["shared, subproject", owner, "GET", `${sub}/sharing`, undefined, 200, state(sub, {})],
      ["shared, member", guest, "GET", `${root}/sharing`, undefined, 200, state(root, { role: "editor" })],
      ["share of a finished one", owner, "POST", `${root}/sharing`, {}, 202, state(root, {})],
      [
        "share of a shared subproject",
        owner,
        "POST",
        `${sub}/sharing`,
        { invitations },
        409,
        refused("project_shared"),
      ],
      ["a member's share", guest, "POST", `${root}/sharing`, { invitations }, 403, refused("space_owner_required")],
      ["a member's preview", guest, "GET", `${root}/sharing/preview`, undefined, 403, refused("space_owner_required")],
      ["a member's end", guest, "POST", `${root}/sharing/end`, { trash: false }, 403, refused("space_owner_required")],
      [
        "end of a subproject",
        owner,
        "POST",
        `${sub}/sharing/end`,
        { trash: false },
        409,
        refused("project_not_shared"),
      ],
      [
        "preview of the shared one",
        owner,
        "GET",
        `${root}/sharing/preview`,
        undefined,
        200,
        { preview: { projectId: root, blocked: "partOfShared", blockedEvents: [], contents: null } },
      ],
      [
        "preview of its subproject",
        owner,
        "GET",
        `${sub}/sharing/preview`,
        undefined,
        200,
        { preview: { projectId: sub, blocked: "partOfShared", blockedEvents: [], contents: null } },
      ],
      [
        "end",
        owner,
        "POST",
        `${root}/sharing/end`,
        { trash: false },
        202,
        state(root, { state: "ending", progress: expect.anything() }),
      ],
      [
        "end repeated",
        owner,
        "POST",
        `${root}/sharing/end`,
        { trash: true },
        202,
        state(root, { state: "ending", progress: expect.anything() }),
      ],
      [
        "preview while ending",
        owner,
        "GET",
        `${root}/sharing/preview`,
        undefined,
        200,
        { preview: { projectId: root, blocked: "transferRunning", blockedEvents: [], contents: null } },
      ],
      ["a member while ending", guest, "GET", `${root}/sharing`, undefined, 200, state(root, { role: "editor" })],
    ]);
    await runTransfersOf(root);
    await run([
      ["after the end", owner, "GET", `${root}/sharing`, undefined, 200, state(root, { state: "none", spaceId: null })],
      ["a member after the end", guest, "GET", `${root}/sharing`, undefined, 404, refused("not_found")],
      ["end after the end", owner, "POST", `${root}/sharing/end`, { trash: false }, 409, refused("project_not_shared")],
    ]);
  });

  it("answers the root's state for every subproject of a shared project, however it got there", async () => {
    const owner = await newCaller();
    const member = await newCaller();
    const root = await owner.world.newProject({ name: "Garden" });
    const before = await owner.world.newProject({ name: "Before" });
    await owner.world.setParent(before, root);
    await share(owner, root, [member, "editor"]);
    await runTransfersOf(root);
    await accept(member, root);
    const { spaceId } = await sharingOf(owner, root);
    const created = async (name: string): Promise<string> => {
      const [, database] = await answer(owner, "GET", `/api/spaces/${spaceId}/api/databases`);
      const projects = z
        .object({
          databases: z.array(
            z.object({ id: z.string(), key: z.string().nullable(), ownerModuleId: z.string().nullable() }),
          ),
        })
        .parse(database)
        .databases.find((candidate) => (candidate.key ?? candidate.ownerModuleId) === "projects")!;
      const [status, item] = await answer(owner, "POST", `/api/spaces/${spaceId}/api/databases/${projects.id}/items`, {
        properties: { name },
      });
      expect(status).toBe(201);
      return z.object({ id: z.string() }).parse(item).id;
    };
    const made = await created("Made");
    const moved = await created("Moved");
    const inSpace = (path: string) => `/api/spaces/${spaceId}/api/items/${path}`;
    // Made beside the others, it hangs on the root; from there it goes under the subproject that was there before.
    expect((await call(owner, "DELETE", inSpace(`${moved}/relations/parent/${root}`))).status).toBe(200);
    expect((await call(owner, "PUT", inSpace(`${moved}/relations/parent/${before}`), {})).status).toBe(200);

    for (const id of [before, made, moved]) {
      expect((await call(member, "GET", inSpace(id))).status, id).toBe(200);
      expect(await sharingOf(owner, id), id).toMatchObject({ rootProjectId: root, state: "shared", role: "owner" });
      expect(await sharingOf(member, id), id).toMatchObject({ rootProjectId: root, state: "shared", role: "editor" });
    }
  });

  it("renames the hidden space with the project", async () => {
    const { owner, editor, root, spaceId } = await sharedProject();

    expect(await rename(owner, `/api/spaces/${spaceId}/api/items/${root}`, "Orchard")).toBe(200);

    expect((await sharingOf(editor, root)).rootProjectName).toBe("Orchard");
    const [, spaces] = await answer(editor, "GET", "/api/spaces");
    expect(spaces).toMatchObject({
      spaces: [{ id: spaceId, name: "Orchard", project: { id: root, name: "Orchard" } }],
    });
  });

  it("names the project when a task in it is assigned", async () => {
    const { owner, editor, root, spaceId } = await sharedProject("Cottage");
    const [, spaces] = await answer(editor, "GET", `/api/spaces/${spaceId}/api/databases`);
    const databases = z
      .object({ databases: z.array(z.object({ id: z.string(), ownerModuleId: z.string().nullable() })) })
      .parse(spaces).databases;
    const tasks = databases.find((database) => database.ownerModuleId === "tasks")!.id;
    const [status, created] = await answer(editor, "POST", `/api/spaces/${spaceId}/api/databases/${tasks}/items`, {
      properties: { name: "Order tiles", assignees: [owner.userId] },
    });
    expect([status, created]).toMatchObject([201, {}]);
    expect(root).toBeTruthy();

    const { rows } = await adminPool.query<{ row: string }>(
      "SELECT to_jsonb(n)::text AS row FROM notifications n WHERE kind = 'task_assigned' AND tenant_id = $1",
      [spaceId],
    );
    expect(rows.map((found) => found.row)).toEqual([expect.stringContaining("in the project Cottage")]);
  });

  it("tells each member the end of the sharing removed once, naming the project", async () => {
    const { owner, editor, viewer, root } = await sharedProject("Cottage");

    expect((await answer(owner, "POST", `/api/projects/${root}/sharing/end`, { trash: false }))[0]).toBe(202);
    await runTransfersOf(root);
    await runTransfersOf(root);

    expect(await titlesOf(editor, "space_deleted")).toEqual([expect.stringContaining("Cottage")]);
    expect(await titlesOf(viewer, "space_deleted")).toEqual([expect.stringContaining("Cottage")]);
    expect(await titlesOf(owner, "space_deleted")).toEqual([]);
  });

  it("mails each invitation once, however often the share is asked for", async () => {
    const owner = await newCaller();
    const guest = await newCaller();
    const other = await newCaller();
    const root = await owner.world.newProject({ name: "Garden" });
    mails = [];
    const leaseSeconds: number[] = [];
    // A mail server that uses up the lease before it answers, and fails the first time.
    beforeMail = async () => {
      const { rows } = await adminPool.query<{ seconds: number }>(
        "SELECT extract(epoch FROM lease_until - now())::int AS seconds FROM project_transfers WHERE project_item_id = $1",
        [root],
      );
      leaseSeconds.push(rows[0]!.seconds);
      await adminPool.query(
        "UPDATE project_transfers SET lease_until = now() + interval '1 second' WHERE project_item_id = $1",
        [root],
      );
      if (leaseSeconds.length === 1) throw new Error("The mail server is away");
    };

    try {
      await share(owner, root, [guest, "editor"], [other, "viewer"]);
      await share(owner, root, [guest, "editor"]);
      expect(mails).toEqual([]);
      await runTransfersOf(root);
      expect(mails).toHaveLength(1);
      const [{ id }] = (await transfersOf(adminPool, root)) as [StoredTransfer];
      await letLeaseRunOut(adminPool, id);
      await runTransfersOf(root);
      await runTransfersOf(root);
      await share(owner, root, [guest, "editor"]);
    } finally {
      beforeMail = undefined;
    }

    expect(mails.map((mail) => mail.to).sort()).toEqual([guest.email, other.email].sort());
    expect(leaseSeconds).toHaveLength(3);
    for (const seconds of leaseSeconds) expect(seconds).toBeGreaterThan(200);
    for (const caller of [guest, other]) expect(await titlesOf(caller, "space_invitation")).toHaveLength(1);
    const { rows: payloads } = await adminPool.query<{ payload: unknown }>(
      "SELECT payload FROM notifications WHERE user_id = ANY($1::uuid[]) AND kind = 'space_invitation'",
      [[guest.userId, other.userId]],
    );
    expect(payloads).toEqual([
      { payload: { inviterUserId: owner.userId } },
      { payload: { inviterUserId: owner.userId } },
    ]);
  });

  it("leaves an invitation unsent when neither a notification nor a mail went out", async () => {
    const owner = await newCaller();
    const guest = await newCaller();
    const root = await owner.world.newProject({ name: "Garden" });
    const stranger = `${randomUUID()}@example.test`;
    beforeMail = async () => {
      throw new Error("The mail server is away");
    };

    try {
      await answer(owner, "POST", `/api/projects/${root}/sharing`, {
        invitations: [
          { email: guest.email, role: "editor" },
          { email: stranger, role: "editor" },
        ],
      });
      await runTransfersOf(root);
      const [{ id }] = (await transfersOf(adminPool, root)) as [StoredTransfer];
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await letLeaseRunOut(adminPool, id);
        await runTransfersOf(root);
      }
    } finally {
      beforeMail = undefined;
    }

    const { rows } = await adminPool.query<{ email: string; sent: boolean }>(
      "SELECT email, sent_at IS NOT NULL AS sent FROM space_invitations WHERE email = ANY($1::text[])",
      [[guest.email, stranger]],
    );
    // The guest was notified; nothing reached the address without an account.
    expect(rows.sort((a, b) => Number(b.sent) - Number(a.sent))).toEqual([
      { email: guest.email, sent: true },
      { email: stranger, sent: false },
    ]);
    expect((await transfersOf(adminPool, root))[0]).toMatchObject({ state: "done" });
  });

  it("tells the owner once of an acceptance and never of a declined invitation", async () => {
    const owner = await newCaller();
    const guest = await newCaller({ displayName: "Gita" });
    const other = await newCaller();
    const root = await owner.world.newProject({ name: "Garden" });
    await share(owner, root, [guest, "editor"], [other, "viewer"]);
    await runTransfersOf(root);
    const offer = await offerOf(guest, root);

    await answer(guest, "POST", `/api/space-invitations/${offer}/accept`);
    await answer(guest, "POST", `/api/space-invitations/${offer}/accept`);
    await answer(other, "POST", `/api/space-invitations/${await offerOf(other, root)}/decline`);

    await vi.waitFor(async () => {
      expect(await titlesOf(owner, "project_invitation_accepted")).toEqual(['Gita joined the project "Garden"']);
    });
  });

  it("shows a member the names of the others and no address", async () => {
    const { owner, editor, viewer, spaceId } = await sharedProject();
    const members = async (caller: Caller) => (await answer(caller, "GET", `/api/spaces/${spaceId}/members`))[1];

    expect(await members(editor)).toMatchObject({
      members: [
        { userId: owner.userId, displayName: "Olga", email: null },
        { userId: editor.userId, displayName: "Eda", email: null },
        { userId: viewer.userId, displayName: null, email: viewer.email },
      ],
    });
    expect(await members(owner)).toMatchObject({
      members: [{ email: owner.email }, { email: editor.email }, { email: viewer.email }],
    });
  });

  it.each([
    { calendarWriteThrough: undefined, writeThrough: true },
    { calendarWriteThrough: false, writeThrough: false },
  ])(
    "writes an editor's change into the owner's calendar only while the switch is on, set to $writeThrough by the share",
    async ({ calendarWriteThrough, writeThrough }) => {
      const owner = await newCaller();
      const editor = await newCaller();
      const root = await owner.world.newProject({ name: "Garden" });
      const fake = new FakeCalendarProvider();
      fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
      fake.putEvent("work", remoteEvent("lunch", { name: "Lunch", date: "2027-03-14" }));
      await syncAccountCalendars(runtimePool, owner.tenantId, owner.userId, fake);
      const event = await syncedEventId(adminPool, owner.tenantId, "lunch");
      await owner.world.link("events", "project", event, root);
      await answer(owner, "POST", `/api/projects/${root}/sharing`, {
        invitations: [{ email: editor.email, role: "editor" }],
        calendarWriteThrough,
      });
      await runTransfersOf(root);
      await accept(editor, root);
      const { spaceId } = await sharingOf(owner, root);
      const route = `/api/spaces/${spaceId}/api/calendar/write-through`;
      /** Whether the editor's rename was taken, and the name the provider has after the queued pushes. */
      const renamed = async (name: string) => {
        const status = await rename(editor, `/api/spaces/${spaceId}/api/items/${event}`, name);
        await runQueuedBoundEventPushes(adminPool, runtimePool, spaceId!, fake.registry());
        return [status === 200, fake.event("work", "lunch").fields.name];
      };

      expect(await answer(owner, "GET", route)).toEqual([200, { writeThrough, connectedEvents: 1 }]);
      expect(await answer(editor, "GET", route)).toMatchObject([200, { connectedEvents: 0 }]);
      expect(await renamed("First")).toEqual([writeThrough, writeThrough ? "First" : "Lunch"]);
      expect(await answer(owner, "PUT", route, { writeThrough: !writeThrough })).toEqual([
        200,
        { writeThrough: !writeThrough, connectedEvents: 1 },
      ]);
      expect(await renamed("Second")).toEqual([!writeThrough, writeThrough ? "First" : "Second"]);
    },
  );

  it("refuses the 201st invitation of a day, writes nothing and gives back what it took", async () => {
    const owner = await newCaller();
    const root = await owner.world.newProject({ name: "Garden" });
    for (let i = 0; i < 199; i += 1) throttle.record("projectShareInvite", owner.userId);
    const counts = async () =>
      (
        await adminPool.query(
          "SELECT (SELECT count(*) FROM tenants) AS tenants, (SELECT count(*) FROM project_transfers) AS transfers, (SELECT count(*) FROM space_invitations) AS invitations",
        )
      ).rows;
    const before = await counts();
    const guests = ["a@example.test", "b@example.test"].map((email) => ({ email, role: "editor" }));

    const [status] = await answer(owner, "POST", `/api/projects/${root}/sharing`, { invitations: guests });

    expect(status).toBe(429);
    expect(await counts()).toEqual(before);
    // The one invitation left of the day was given back, and the share with it.
    const one = await answer(owner, "POST", `/api/projects/${root}/sharing`, { invitations: guests.slice(0, 1) });
    expect(one[0]).toBe(202);
  });

  it("refuses the 101st share of a day before anything is written", async () => {
    const owner = await newCaller();
    const root = await owner.world.newProject({ name: "Garden" });
    for (let i = 0; i < 100; i += 1) throttle.record("projectShare", owner.userId);
    const counts = async () =>
      (
        await adminPool.query(
          "SELECT (SELECT count(*) FROM tenants) AS tenants, (SELECT count(*) FROM project_transfers) AS transfers, (SELECT count(*) FROM space_invitations) AS invitations",
        )
      ).rows;
    const before = await counts();

    const [status] = await share(owner, root, [owner, "editor"]);

    expect(status).toBe(429);
    expect(await counts()).toEqual(before);
    expect(await runInTenant(owner.tenantId, async () => (await sharingOf(owner, root)).state)).toBe("none");
  });
});
