import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pool } from "pg";
import { runAsSystem, runInTenant, type AiGatewayClientPort } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUser } from "../../auth/usersStore.js";
import { createChokePoint } from "../../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { withTransaction } from "../../db/pool.js";
import { setInvalidationHook, type InvalidationEvent } from "../../realtimeHook.js";
import { createSpace } from "../../tenancy/createSpace.js";
import { activateMembership } from "../../tenancy/membershipsStore.js";
import { provisionTenant } from "../../tenancy/provisionTenant.js";
import { deleteSpace } from "../../tenancy/spaceDeletion.js";
import { transferSpaceOwnership } from "../../tenancy/spaceMembers.js";
import { holdTransaction, outcomeOf } from "../../testSupport/heldTransaction.js";
import { waitForBackendBlockedBy } from "../../testSupport/lockWaits.js";
import { createMailProjectTreeWorld, type MailProjectTreeWorld } from "../../testSupport/mailProjectTreeFixtures.js";
import {
  createMoveFixtureIngest,
  createMoveFixtureMailbox,
  MOVE_FIXTURE_OWN_ADDRESS,
  moveFixtureThreadOf,
  type MoveFixtureMailbox,
} from "../../testSupport/mailThreadMoveFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { LocalFsBlobStorageWriter } from "../blobStorage.js";
import { reassignThread } from "../mailMessageMetaStore.js";
import { lockMailThreadMutation } from "../mailThreadMutationGuard.js";
import {
  createMailThreadArchiveRouteHandler,
  createMailThreadChangesRouteHandler,
  createMailThreadDetailRouteHandler,
  createMailThreadFacetsRouteHandler,
  createMailThreadListRouteHandler,
  createMailThreadReadRouteHandler,
  createMailThreadTrashRouteHandler,
} from "../mailThreadRoutes.js";
import {
  createMailThreadSpaceProjectClearRouteHandler,
  createMailThreadSpaceProjectSetRouteHandler,
} from "../mailThreadSpaceProjectRoutes.js";
import { triageThreadProject } from "../threadProjectTriage.js";

const SPACE_NAME = "Shared";
/** A cutoff every trashed row is older than. */
const EVERYTHING_EXPIRED = new Date("2999-01-01T00:00:00Z");

interface Member {
  userId: string;
  tenantId: string;
}

let admin: Pool;
let pool: Pool;
let storageRoot: string;
let owner: Member;
let spaceId: string;
/** Two projects of the space, unrelated to each other. */
let garden: string;
let kitchen: string;
let mailbox: MoveFixtureMailbox;
let ingest: ReturnType<typeof createMoveFixtureIngest>;

async function newMember(): Promise<Member> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const user = await createUser(admin, { email: `${randomUUID()}@example.test`, passwordHash: "unused", tenantId });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, tenantId };
}

const newSpace = (member: Member): Promise<string> =>
  createSpace(pool, { ownerUserId: member.userId, name: SPACE_NAME });

/** A member of the space with a personal tenant of their own. */
async function newSpaceMember(role: "editor" | "viewer"): Promise<Member> {
  const member = await newMember();
  await runAsSystem("test", () =>
    withTransaction(pool, (client) => activateMembership(client, spaceId, member.userId, role)),
  );
  return member;
}

const transfer = (from: Member, to: Member): Promise<void> =>
  runAsSystem("test", () =>
    transferSpaceOwnership(pool, { spaceId, actorUserId: from.userId, newOwnerUserId: to.userId }),
  );

/** Run inside the tenant the database belongs to. */
async function databaseId(moduleId: string): Promise<string> {
  const database = await withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`Missing ${moduleId}`);
  return database.id;
}

const newItem = (tenantId: string, moduleId: string, name: string): Promise<string> =>
  runInTenant(tenantId, async () => {
    const item = await createChokePoint(pool).createItem({
      databaseId: await databaseId(moduleId),
      properties: { name },
    });
    return item.id;
  });

const trashItem = (tenantId: string, moduleId: string, itemId: string): Promise<void> =>
  runInTenant(tenantId, async () => {
    expect(await createChokePoint(pool).softDeleteItem(await databaseId(moduleId), itemId)).not.toBeNull();
  });

const asOwner = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(owner.tenantId, fn);

interface TestThread {
  threadId: string;
  emailId: string;
}

let messages = 0;

/** A conversation of one message in the owner's Inbox; each is newer than the one before it. */
function newThread(): Promise<TestThread> {
  messages += 1;
  return asOwner(async () => {
    const id = `<${messages}-${randomUUID()}@example.test>`;
    const emailId = await ingest({ id, day: messages, mailbox, folders: ["inbox"] });
    return { threadId: await moveFixtureThreadOf(pool, emailId), emailId };
  });
}

/** Sends `body` as `member`, in that member's personal tenant. */
const put = (threadId: string, body: unknown, member = owner) =>
  runInTenant(member.tenantId, () =>
    createMailThreadSpaceProjectSetRouteHandler(pool)({
      params: { threadId },
      body,
      identity: { user: { id: member.userId } },
    }),
  );

const link = (threadId: string, projectId: string) => put(threadId, { spaceId, projectId });

const unlink = (threadId: string, member = owner) =>
  runInTenant(member.tenantId, () => createMailThreadSpaceProjectClearRouteHandler(pool)({ params: { threadId } }));

const viewOf = (projectId: string, space = spaceId): string => `spaceId=${space}&spaceProjectId=${projectId}`;

const list = async (query = "", member = owner) =>
  (
    await runInTenant(member.tenantId, () =>
      createMailThreadListRouteHandler(pool)({ req: { url: `/api/mail/threads?${query}` } }),
    )
  ).body;

const listedIds = async (query = "", member = owner): Promise<string[]> =>
  (await list(query, member)).threads.map((thread) => thread.threadId);

const changes = async (since: string, query = "") =>
  (
    await asOwner(() =>
      createMailThreadChangesRouteHandler(pool)({
        req: { url: `/api/mail/threads/changes?since=${since}&${query}` },
      }),
    )
  ).body;

/** The delta as the links of its rows and the ids removed from the view. */
async function delta(since: string, query = "") {
  const body = await changes(since, query);
  return {
    reset: body.reset,
    threads: body.threads.map((thread) => ({ threadId: thread.threadId, spaceProject: thread.spaceProject })),
    removed: body.removed,
  };
}

const spaceProjectOf = async (threadId: string) =>
  (
    await asOwner(() =>
      createMailThreadDetailRouteHandler(pool)({ params: { threadId }, req: { url: `/api/mail/threads/${threadId}` } }),
    )
  ).body.spaceProject;

/** What is stored, read as the superuser: whom the link is shown to does not matter here. */
async function storedLinks(): Promise<{ threadId: string; spaceId: string; projectId: string }[]> {
  const { rows } = await admin.query<{ threadId: string; spaceId: string; projectId: string }>(
    `SELECT thread_id AS "threadId", space_tenant_id AS "spaceId", project_item_id AS "projectId"
       FROM mail_thread_space_links ORDER BY thread_id`,
  );
  return rows;
}

const merge = (from: TestThread, to: TestThread): Promise<void> =>
  asOwner(() => withTransaction(pool, (client) => reassignThread(client, from.threadId, to.threadId)));

describe("the link of a mail thread to a project of a space", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data", { max: 8 });
    storageRoot = await mkdtemp(join(tmpdir(), "alldots-mail-thread-space-project-"));
  });

  beforeEach(async () => {
    await resetDatabase(admin);
    messages = 0;
    owner = await newMember();
    spaceId = await newSpace(owner);
    garden = await newItem(spaceId, "projects", "Garden");
    kitchen = await newItem(spaceId, "projects", "Kitchen");
    mailbox = await asOwner(() =>
      createMoveFixtureMailbox(pool, { name: "Personal", kind: "gmail", ownAddress: MOVE_FIXTURE_OWN_ADDRESS }),
    );
    ingest = createMoveFixtureIngest(pool, new LocalFsBlobStorageWriter(storageRoot));
  });

  afterEach(() => {
    setInvalidationHook(() => {});
  });

  afterAll(async () => {
    await pool.end();
    await admin.end();
    await rm(storageRoot, { recursive: true, force: true });
  });

  describe("set, replaced and removed", () => {
    it("shows the link on the row and the detail, finds the thread under that project alone, and reports each change to a cursor from before it", async () => {
      const { threadId } = await newThread();
      const other = await newThread();
      const linkedTo = (projectId: string) => ({ threadId, spaceProject: { spaceId, projectId } });
      const facets = () =>
        asOwner(() => createMailThreadFacetsRouteHandler(pool)({ req: { url: "/api/mail/threads/facets" } }));
      const facetsBefore = await facets();
      expect(await spaceProjectOf(threadId)).toBeNull();

      const unlinked = (await list()).changesCursor;
      expect(await link(threadId, garden)).toEqual({ status: 200, body: linkedTo(garden) });
      expect(await spaceProjectOf(threadId)).toEqual({ spaceId, projectId: garden });
      expect((await list()).threads.map((row) => [row.threadId, row.spaceProject])).toEqual([
        [other.threadId, null],
        [threadId, { spaceId, projectId: garden }],
      ]);
      expect((await list(viewOf(garden))).threads).toEqual(
        (await list()).threads.filter((row) => row.threadId === threadId),
      );
      expect(await listedIds(viewOf(kitchen))).toEqual([]);
      expect(await facets()).toEqual(facetsBefore);
      expect(await delta(unlinked)).toEqual({ reset: false, threads: [linkedTo(garden)], removed: [] });
      expect(await delta(unlinked, viewOf(garden))).toEqual({
        reset: false,
        threads: [linkedTo(garden)],
        removed: [],
      });

      const inGarden = (await list(viewOf(garden))).changesCursor;
      expect(await link(threadId, kitchen)).toEqual({ status: 200, body: linkedTo(kitchen) });
      expect(await spaceProjectOf(threadId)).toEqual({ spaceId, projectId: kitchen });
      expect(await listedIds(viewOf(garden))).toEqual([]);
      expect(await listedIds(viewOf(kitchen))).toEqual([threadId]);
      expect(await delta(inGarden, viewOf(garden))).toEqual({ reset: false, threads: [], removed: [threadId] });
      expect(await delta(inGarden, viewOf(kitchen))).toEqual({
        reset: false,
        threads: [linkedTo(kitchen)],
        removed: [],
      });
      expect(await storedLinks()).toEqual([{ threadId, spaceId, projectId: kitchen }]);

      const inKitchen = (await list(viewOf(kitchen))).changesCursor;
      expect(await unlink(threadId)).toEqual({ status: 200, body: { threadId, spaceProject: null } });
      expect(await spaceProjectOf(threadId)).toBeNull();
      expect(await listedIds(viewOf(kitchen))).toEqual([]);
      expect(await delta(inKitchen, viewOf(kitchen))).toEqual({ reset: false, threads: [], removed: [threadId] });
      expect(await delta(inKitchen)).toEqual({
        reset: false,
        threads: [{ threadId, spaceProject: null }],
        removed: [],
      });
      expect(await storedLinks()).toEqual([]);
    });

    it("answers a repeated request alike and records no second change", async () => {
      const { threadId } = await newThread();
      const events: InvalidationEvent[] = [];
      setInvalidationHook((event) => {
        if (event.scope === "mailThread") events.push(event);
      });

      const linked = await link(threadId, garden);
      const afterLink = (await list()).changesCursor;
      expect(await link(threadId, garden)).toEqual(linked);
      expect(await delta(afterLink)).toEqual({ reset: false, threads: [], removed: [] });
      expect(events).toEqual([{ scope: "mailThread", threadId }]);

      const removed = await unlink(threadId);
      const afterRemoval = (await list()).changesCursor;
      expect(await unlink(threadId)).toEqual(removed);
      expect(await delta(afterRemoval)).toEqual({ reset: false, threads: [], removed: [] });
      expect(events).toHaveLength(2);
    });

    it("acts on the live thread when it is given the id of one merged into it", async () => {
      const [first, second] = [await newThread(), await newThread()];
      await merge(second, first);

      expect((await link(second.threadId, garden)).body).toEqual({
        threadId: first.threadId,
        spaceProject: { spaceId, projectId: garden },
      });
      expect(await spaceProjectOf(second.threadId)).toEqual({ spaceId, projectId: garden });
      expect((await unlink(second.threadId)).body).toEqual({ threadId: first.threadId, spaceProject: null });
      expect(await storedLinks()).toEqual([]);
    });

    it("keeps the link when its project is moved to the trash of the space, and refuses to set it again", async () => {
      const { threadId } = await newThread();
      await link(threadId, garden);
      await trashItem(spaceId, "projects", garden);

      expect(await spaceProjectOf(threadId)).toEqual({ spaceId, projectId: garden });
      expect(await listedIds(viewOf(garden))).toEqual([threadId]);
      await expect(link(threadId, garden)).rejects.toMatchObject({ status: 400, details: { field: "projectId" } });
    });
  });

  describe("the filter pair", () => {
    it("applies every other filter on top, page by page", async () => {
      const [first, second, third] = [await newThread(), await newThread(), await newThread()];
      const unlinked = await newThread();
      for (const thread of [first, second, third]) await link(thread.threadId, garden);
      await asOwner(() =>
        createMailThreadReadRouteHandler(pool)({
          params: { threadId: second.threadId },
          body: { read: true },
          identity: { user: { id: owner.userId } },
        }),
      );
      const view = viewOf(garden);

      expect(await listedIds(view)).toEqual([third.threadId, second.threadId, first.threadId]);
      expect(await listedIds(`${view}&unread=true`)).toEqual([third.threadId, first.threadId]);
      expect(await listedIds("unread=true")).toEqual([unlinked.threadId, third.threadId, first.threadId]);
      expect(await listedIds(`${view}&box=flagged`)).toEqual([]);
      expect(await listedIds(`${view}&mailboxId=${mailbox.id}`)).toHaveLength(3);
      expect(await listedIds(`${view}&mailboxId=${randomUUID()}`)).toEqual([]);
      expect(await listedIds(`${view}&folderId=${mailbox.folders.inbox}`)).toHaveLength(3);
      expect(await listedIds(`${view}&folderId=${mailbox.folders.archive}`)).toEqual([]);
      expect(await listedIds(`${view}&personId=${randomUUID()}`)).toEqual([]);

      const page = await list(`${view}&limit=2`);
      expect(page.threads.map((row) => row.threadId)).toEqual([third.threadId, second.threadId]);
      expect(await listedIds(`${view}&limit=2&cursor=${page.nextCursor}`)).toEqual([first.threadId]);
    });

    it("holds no thread for the project's id with another space of the user", async () => {
      await link((await newThread()).threadId, garden);
      expect(await listedIds(viewOf(garden))).toHaveLength(1);
      expect(await listedIds(viewOf(garden, await newSpace(owner)))).toEqual([]);
    });

    it("does not reach the threads of a subproject", async () => {
      const { threadId } = await newThread();
      await runInTenant(spaceId, async () => {
        const chokePoint = createChokePoint(pool);
        const parent = (await chokePoint.listProperties(await databaseId("projects"))).find(
          (property) => property.key === "parent",
        );
        if (!parent) throw new Error("Projects has no parent");
        await chokePoint.createRelation(
          { relationPropertyId: parent.id, callerItemId: kitchen, targetItemId: garden },
          { writerKind: "user" },
        );
      });
      await link(threadId, kitchen);

      expect(await listedIds(`${viewOf(garden)}&includeSubprojects=true`)).toEqual([]);
      expect(await listedIds(viewOf(kitchen))).toEqual([threadId]);
    });

    it.each([
      ["a space without a project", () => `spaceId=${spaceId}`, "spaceProjectId"],
      ["a project without its space", () => `spaceProjectId=${garden}`, "spaceId"],
      ["the pair with a personal project", () => `${viewOf(garden)}&projectId=${randomUUID()}`, "projectId"],
      ["a malformed space", () => `spaceId=space&spaceProjectId=${garden}`, "spaceId"],
      ["a malformed project", () => `spaceId=${spaceId}&spaceProjectId=project`, "spaceProjectId"],
    ])("is refused by the list and by its changes for %s", async (_name, query, field) => {
      const since = (await list()).changesCursor;
      const refusal = { status: 400, code: "validation_failed", details: { field } };
      await expect(list(query())).rejects.toMatchObject(refusal);
      await expect(changes(since, query())).rejects.toMatchObject(refusal);
    });
  });

  describe("refused", () => {
    interface RefusalCase {
      name: string;
      /** Sends the request; `threadId` is a thread of the owner. */
      request: (threadId: string) => Promise<unknown>;
      refusal: Record<string, unknown>;
    }
    const notFound = { status: 404, code: "not_found" };
    const notTheProject = { status: 400, code: "validation_failed", details: { field: "projectId" } };

    const cases: RefusalCase[] = [
      {
        name: "a space the user is no member of",
        request: async (threadId) => {
          const foreignSpace = await newSpace(await newMember());
          const projectId = await newItem(foreignSpace, "projects", "Foreign");
          return put(threadId, { spaceId: foreignSpace, projectId });
        },
        refusal: notFound,
      },
      {
        name: "an unknown space",
        request: (threadId) => put(threadId, { spaceId: randomUUID(), projectId: garden }),
        refusal: notFound,
      },
      {
        name: "the user's own personal tenant",
        request: async (threadId) =>
          put(threadId, {
            spaceId: owner.tenantId,
            projectId: await newItem(owner.tenantId, "projects", "Personal"),
          }),
        refusal: notFound,
      },
      ...(["editor", "viewer"] as const).map((role) => ({
        name: `an ${role} of the space`,
        // The role is decided before the thread, so the owner's thread stands for the member's own.
        request: async (threadId: string) => put(threadId, { spaceId, projectId: garden }, await newSpaceMember(role)),
        refusal: { status: 403, code: "space_owner_required" },
      })),
      {
        name: "a project of another space of the user",
        request: async (threadId) => link(threadId, await newItem(await newSpace(owner), "projects", "Elsewhere")),
        refusal: notTheProject,
      },
      {
        name: "a project of the user's personal tenant",
        request: async (threadId) => link(threadId, await newItem(owner.tenantId, "projects", "Personal")),
        refusal: notTheProject,
      },
      {
        name: "a trashed project",
        request: async (threadId) => {
          await trashItem(spaceId, "projects", garden);
          return link(threadId, garden);
        },
        refusal: notTheProject,
      },
      {
        name: "an item of the space that is no project",
        request: async (threadId) => link(threadId, await newItem(spaceId, "tasks", "Task")),
        refusal: notTheProject,
      },
      {
        name: "an unknown thread",
        request: () => link(randomUUID(), garden),
        refusal: notFound,
      },
      {
        name: "a body without a project",
        request: (threadId) => put(threadId, { spaceId }),
        refusal: notTheProject,
      },
      {
        name: "a body with a field that is not read",
        request: (threadId) => put(threadId, { spaceId, projectId: garden, title: "Garden" }),
        refusal: { status: 400, code: "validation_failed" },
      },
      {
        name: "a body that is no object",
        request: (threadId) => put(threadId, null),
        refusal: { status: 400, code: "validation_failed", details: { field: "body" } },
      },
    ];

    it.each(cases)("$name: nothing is written and no change is recorded", async ({ request, refusal }) => {
      const { threadId } = await newThread();
      await link(threadId, kitchen);
      const since = (await list()).changesCursor;

      await expect(request(threadId)).rejects.toMatchObject(refusal);

      expect(await storedLinks()).toEqual([{ threadId, spaceId, projectId: kitchen }]);
      expect(await delta(since)).toEqual({ reset: false, threads: [], removed: [] });
    });

    it("does not let another user set or remove the link of a thread, though they own a space themselves", async () => {
      const { threadId } = await newThread();
      await link(threadId, garden);
      const other = await newMember();
      const theirSpace = await newSpace(other);
      const theirProject = await newItem(theirSpace, "projects", "Theirs");

      await expect(put(threadId, { spaceId: theirSpace, projectId: theirProject }, other)).rejects.toMatchObject(
        notFound,
      );
      await expect(unlink(threadId, other)).rejects.toMatchObject(notFound);
      await expect(unlink(randomUUID())).rejects.toMatchObject(notFound);
      expect(await storedLinks()).toEqual([{ threadId, spaceId, projectId: garden }]);
    });
  });

  describe("the ownership of the space", () => {
    it("hides the link from a previous owner, gives the new owner none, and shows it again once they own the space again", async () => {
      const { threadId } = await newThread();
      await link(threadId, garden);
      const successor = await newSpaceMember("editor");
      await transfer(owner, successor);

      expect(await spaceProjectOf(threadId)).toBeNull();
      expect((await list()).threads.map((row) => row.spaceProject)).toEqual([null]);
      expect(await listedIds(viewOf(garden))).toEqual([]);
      expect(await listedIds(viewOf(garden), successor)).toEqual([]);
      await expect(link(threadId, garden)).rejects.toMatchObject({ status: 403, code: "space_owner_required" });
      expect(await storedLinks()).toEqual([{ threadId, spaceId, projectId: garden }]);

      await transfer(successor, owner);
      expect(await spaceProjectOf(threadId)).toEqual({ spaceId, projectId: garden });
      expect(await listedIds(viewOf(garden))).toEqual([threadId]);
    });

    it("reports a thread that left the view with its space as removed once it changes", async () => {
      const { threadId } = await newThread();
      await link(threadId, garden);
      const since = (await list(viewOf(garden))).changesCursor;
      await transfer(owner, await newSpaceMember("editor"));
      await unlink(threadId);
      expect(await delta(since, viewOf(garden))).toEqual({ reset: false, threads: [], removed: [threadId] });
    });

    it("lets a previous owner remove the link", async () => {
      const { threadId } = await newThread();
      await link(threadId, garden);
      const successor = await newSpaceMember("viewer");
      await transfer(owner, successor);

      expect((await unlink(threadId)).body).toEqual({ threadId, spaceProject: null });
      expect(await storedLinks()).toEqual([]);
      await transfer(successor, owner);
      expect(await spaceProjectOf(threadId)).toBeNull();
    });

    it("hides the link to a deleted space and lets the user remove it", async () => {
      const { threadId } = await newThread();
      await link(threadId, garden);
      await runAsSystem("test", () =>
        deleteSpace(pool, { spaceId, actorUserId: owner.userId, confirmName: SPACE_NAME }),
      );

      expect(await spaceProjectOf(threadId)).toBeNull();
      expect(await listedIds(viewOf(garden))).toEqual([]);
      await expect(link(threadId, garden)).rejects.toMatchObject({ status: 404 });
      expect((await unlink(threadId)).body).toEqual({ threadId, spaceProject: null });
      expect(await storedLinks()).toEqual([]);
    });

    it("refuses a link whose space changed hands after its project was checked", async () => {
      const { threadId } = await newThread();
      const successor = await newSpaceMember("editor");
      const guard = await holdTransaction(asOwner, pool, (client) => lockMailThreadMutation(client));
      const write = outcomeOf(link(threadId, garden));
      try {
        await waitForBackendBlockedBy(admin, guard.pid);
        await transfer(owner, successor);
      } finally {
        guard.release();
        await guard.done;
      }

      expect(await write).toMatchObject({ status: 403, code: "space_owner_required" });
      expect(await storedLinks()).toEqual([]);
    });

    it("holds the ownership until the link is committed", async () => {
      const { threadId } = await newThread();
      const successor = await newSpaceMember("editor");
      // The write waits for the change counter after it took its membership, so it stops with the membership held.
      const counter = await holdTransaction(
        (fn) => runAsSystem("test", fn),
        admin,
        (client) =>
          client.query("SELECT 1 FROM mail_thread_change_counters WHERE tenant_id = $1 FOR UPDATE", [owner.tenantId]),
      );
      const write = outcomeOf(link(threadId, garden));
      let handover: Promise<unknown> | undefined;
      try {
        const writer = await waitForBackendBlockedBy(admin, counter.pid);
        handover = outcomeOf(transfer(owner, successor));
        await waitForBackendBlockedBy(admin, writer);
        expect(await storedLinks()).toEqual([]);
      } finally {
        counter.release();
        await counter.done;
      }

      expect([await write, await handover]).toEqual(["committed", "committed"]);
      expect(await storedLinks()).toEqual([{ threadId, spaceId, projectId: garden }]);
      expect(await spaceProjectOf(threadId)).toBeNull();
    });
  });

  describe("the lifecycle of the thread", () => {
    it.each([
      { linked: ["older"], survivor: "older", kept: "garden" },
      { linked: ["older"], survivor: "younger", kept: "garden" },
      { linked: ["younger"], survivor: "older", kept: "kitchen" },
      { linked: ["younger"], survivor: "younger", kept: "kitchen" },
      { linked: ["older", "younger"], survivor: "older", kept: "garden" },
      { linked: ["older", "younger"], survivor: "younger", kept: "garden" },
    ])("a merge into the $survivor thread with $linked linked keeps one link, to the $kept", async (scenario) => {
      const [older, younger] = [await newThread(), await newThread()];
      // The younger thread is linked first, so the age of the link decides nothing.
      if (scenario.linked.includes("younger")) await link(younger.threadId, kitchen);
      if (scenario.linked.includes("older")) await link(older.threadId, garden);
      const [loser, winner] = scenario.survivor === "older" ? [younger, older] : [older, younger];
      const projectId = scenario.kept === "garden" ? garden : kitchen;
      const since = (await list(viewOf(projectId))).changesCursor;

      await merge(loser, winner);

      expect(await storedLinks()).toEqual([{ threadId: winner.threadId, spaceId, projectId }]);
      expect(await delta(since, viewOf(projectId))).toEqual({
        reset: false,
        threads: [{ threadId: winner.threadId, spaceProject: { spaceId, projectId } }],
        removed: [loser.threadId],
      });
    });

    it("a merge keeps the link of the older thread though the user no longer owns its space", async () => {
      const [older, younger] = [await newThread(), await newThread()];
      await link(older.threadId, garden);
      const ownSpace = await newSpace(owner);
      const ownProject = await newItem(ownSpace, "projects", "Own");
      await put(younger.threadId, { spaceId: ownSpace, projectId: ownProject });
      await transfer(owner, await newSpaceMember("editor"));

      await merge(older, younger);

      expect(await storedLinks()).toEqual([{ threadId: younger.threadId, spaceId, projectId: garden }]);
      expect(await spaceProjectOf(younger.threadId)).toBeNull();
    });

    it.each([
      ["archiving", createMailThreadArchiveRouteHandler],
      ["trashing", createMailThreadTrashRouteHandler],
    ])("%s keeps the link", async (_name, createHandler) => {
      const { threadId } = await newThread();
      await link(threadId, garden);
      expect((await asOwner(() => createHandler(pool)({ params: { threadId } }))).status).toBe(200);
      expect(await listedIds()).toEqual([]);
      expect(await spaceProjectOf(threadId)).toEqual({ spaceId, projectId: garden });
    });

    it("the row goes with the last message deleted for good, and not before", async () => {
      const { threadId, emailId } = await newThread();
      const purge = async (itemId: string): Promise<void> => {
        await trashItem(owner.tenantId, "emails", itemId);
        await asOwner(() => createChokePoint(pool).purgeExpiredTrashSubtree(itemId, EVERYTHING_EXPIRED));
      };
      const { rows } = await admin.query<{ message_id: string }>(
        "SELECT message_id FROM mail_message_meta WHERE item_id = $1",
        [emailId],
      );
      const reply = await asOwner(() =>
        ingest({
          id: `<${randomUUID()}@example.test>`,
          day: 20,
          refs: rows.map((row) => row.message_id),
          mailbox,
          folders: ["inbox"],
        }),
      );
      expect(await asOwner(() => moveFixtureThreadOf(pool, reply))).toBe(threadId);
      await link(threadId, garden);

      await purge(emailId);
      expect(await storedLinks()).toEqual([{ threadId, spaceId, projectId: garden }]);
      await purge(reply);
      expect(await storedLinks()).toEqual([]);
    });
  });

  describe("the thread's personal project", () => {
    interface ProjectSource {
      name: string;
      /** Gives the linked thread a reason for one personal project and returns that project. */
      assign: (world: MailProjectTreeWorld, thread: { threadId: string; threadItemId: string }) => Promise<string>;
    }
    const answering = (projectId: string | null): AiGatewayClientPort => ({
      complete: async () => ({ content: { projectId, confidence: 0.95 }, usage: { inputTokens: 1, outputTokens: 1 } }),
    });

    const sources: ProjectSource[] = [
      {
        name: "the triage",
        assign: async (world, thread) => {
          const [project] = [await world.project("Website"), await world.project("Other")];
          const triaged = await world.tree.run(() =>
            triageThreadProject({ pool, gateway: answering(project) }, thread.threadItemId),
          );
          expect(triaged).toBe("assigned");
          return project;
        },
      },
      {
        name: "the signals of a project",
        assign: async (world, thread) => {
          const project = await world.project("Website");
          await world.saveSignals(project, { domains: ["acme.test"] });
          const triaged = await world.tree.run(() =>
            triageThreadProject({ pool, gateway: answering(null) }, thread.threadItemId),
          );
          expect(triaged).toBe("assignedFromSignals");
          return project;
        },
      },
      {
        name: "the company of the thread",
        assign: async (world, thread) => {
          const project = await world.project("Website");
          const company = await world.newCompany("Acme");
          await world.addProjectToCompany(project, company);
          await world.setThreadCompany(thread.threadItemId, company);
          await world.runPropagation();
          return project;
        },
      },
    ];

    it.each(sources)("comes from $name for a thread with a link too, and leaves the link", async ({ assign }) => {
      const world = await createMailProjectTreeWorld(pool, admin, owner.tenantId);
      const thread = await world.receive({ from: "jana@acme.test" });
      await link(thread.threadId, garden);
      expect(await world.threadProjects(thread.threadItemId)).toEqual([]);

      const project = await assign(world, thread);

      expect(await world.threadProjects(thread.threadItemId)).toEqual([project]);
      expect(await spaceProjectOf(thread.threadId)).toEqual({ spaceId, projectId: garden });
    });
  });
});
