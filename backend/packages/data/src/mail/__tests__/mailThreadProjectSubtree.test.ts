import "../../domainWriteHooks.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ValidationError } from "../../errors.js";
import { PROJECT_TREE_MAX_DEPTH } from "../../projects/projectTree.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import {
  MOVE_FIXTURE_OWN_ADDRESS,
  createMoveFixtureIngest,
  createMoveFixtureMailbox,
  moveFixtureThreadOf,
  type MoveFixtureMailbox,
} from "../../testSupport/mailThreadMoveFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { LocalFsBlobStorageWriter } from "../blobStorage.js";
import {
  createMailThreadChangesRouteHandler,
  createMailThreadFacetsRouteHandler,
  createMailThreadListRouteHandler,
} from "../mailThreadRoutes.js";

// Seeding the system databases of two tenants is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 180_000;

interface MailWorld {
  world: ProjectTreeWorld;
  mailbox: MoveFixtureMailbox;
  /** A second mailbox, for the threads a mailbox or folder filter has to tell from those of `mailbox`. */
  otherMailbox: MoveFixtureMailbox;
  ingest: ReturnType<typeof createMoveFixtureIngest>;
  threadCount: number;
}

interface NewThread {
  threadId: string;
  threadItemId: string;
}

let admin: Pool;
let runtime: Pool;
let storageRoot: string;
let mine: MailWorld;
let theirs: MailWorld;

async function mailWorldOf(tenantId: string): Promise<MailWorld> {
  const world = await createProjectTreeWorld(runtime, tenantId);
  const mailbox = await world.run(() =>
    createMoveFixtureMailbox(runtime, { name: "Mailbox", kind: "gmail", ownAddress: MOVE_FIXTURE_OWN_ADDRESS }),
  );
  const otherMailbox = await world.run(() =>
    createMoveFixtureMailbox(runtime, { name: "Other mailbox", kind: "gmail" }),
  );
  return {
    world,
    mailbox,
    otherMailbox,
    ingest: createMoveFixtureIngest(runtime, new LocalFsBlobStorageWriter(storageRoot)),
    threadCount: 0,
  };
}

interface NewThreadOptions {
  /** The mailbox that holds the thread; the first one by default. */
  mailbox?: MoveFixtureMailbox;
  /** The thread's message is read; unread by default. */
  read?: boolean;
}

/** A conversation in the Inbox, related to `projectId` through `Threads.project` when it is given. */
async function newThread(
  mail: MailWorld,
  projectId: string | null,
  options: NewThreadOptions = {},
): Promise<NewThread> {
  mail.threadCount += 1;
  const count = mail.threadCount;
  const threadId = await mail.world.run(async () => {
    const emailId = await mail.ingest({
      id: `<subtree-${count}@example.test>`,
      day: 1 + (count % 28),
      mailbox: options.mailbox ?? mail.mailbox,
      folders: ["inbox"],
      subject: `Subject ${count}`,
      ...(options.read === true ? { flags: ["\\Seen"] } : {}),
    });
    return moveFixtureThreadOf(runtime, emailId);
  });
  const threadItemId = await mail.world.run(async () => {
    const { rows } = await runtime.query<{ item_id: string | null }>(
      "SELECT item_id FROM mail_threads WHERE tenant_id = app_tenant_default() AND id = $1",
      [threadId],
    );
    const itemId = rows[0]?.item_id;
    if (!itemId) throw new Error("The thread has no Threads item");
    return itemId;
  });
  if (projectId !== null) await mail.world.link("threads", "project", threadItemId, projectId);
  return { threadId, threadItemId };
}

const sorted = (ids: Iterable<string>): string[] => [...ids].sort();

/** One list page of the Inbox view as ids, with the cursor to ask the delta from. */
async function listView(mail: MailWorld, query: string): Promise<{ ids: string[]; cursor: string }> {
  const { body } = await mail.world.run(() =>
    createMailThreadListRouteHandler(runtime)({ req: { url: `/api/mail/threads?box=inbox&limit=200&${query}` } }),
  );
  return { ids: sorted(body.threads.map((thread) => thread.threadId)), cursor: body.changesCursor };
}

async function deltaOf(mail: MailWorld, since: string, query: string) {
  const { body } = await mail.world.run(() =>
    createMailThreadChangesRouteHandler(runtime)({
      req: { url: `/api/mail/threads/changes?box=inbox&since=${since}&${query}` },
    }),
  );
  return {
    reset: body.reset,
    threads: sorted(body.threads.map((thread) => thread.threadId)),
    removed: sorted(body.removed),
    cursor: body.cursor,
  };
}

/** The project counts of the filter bar, by project id. */
async function facetCounts(mail: MailWorld, query = ""): Promise<Map<string, number>> {
  const { body } = await mail.world.run(() =>
    createMailThreadFacetsRouteHandler(runtime)({ req: { url: `/api/mail/threads/facets${query}` } }),
  );
  return new Map(body.projects.items.map((entry) => [entry.id, entry.count]));
}

/** The view as a delta's client rebuilds it: the rows it held, with the answer applied. */
function replay(held: readonly string[], answer: { threads: readonly string[]; removed: readonly string[] }): string[] {
  const rebuilt = new Set(held);
  for (const id of answer.removed) rebuilt.delete(id);
  for (const id of answer.threads) rebuilt.add(id);
  return sorted(rebuilt);
}

/**
 * Takes the view's cursor, runs `change`, and answers the delta from that cursor together with the view as the delta's
 * client would rebuild it and as a fresh list reads it. A delta that misses a thread makes the two differ.
 */
async function deltaAfter(mail: MailWorld, query: string, change: () => Promise<unknown>) {
  const before = await listView(mail, query);
  await change();
  const answer = await deltaOf(mail, before.cursor, query);
  const after = await listView(mail, query);
  return { before: before.ids, after: after.ids, rebuilt: replay(before.ids, answer), answer };
}

describe("the mail thread views of a project and its subprojects", () => {
  beforeAll(async () => {
    admin = getTestPool();
    runtime = await createRuntimeRolePool(admin, "alldots_data", { max: 8 });
    await resetDatabase(admin);
    storageRoot = await mkdtemp(join(tmpdir(), "alldots-mail-thread-subtree-"));
    mine = await mailWorldOf(await createTestTenant(admin));
    theirs = await mailWorldOf(await createTestTenant(admin));
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await runtime.end();
    await admin.end();
    await rm(storageRoot, { recursive: true, force: true });
  });

  describe("the includeSubprojects parameter", () => {
    // A value appended to `includeSubprojects=`: the last three make the parameter occur twice.
    const refusals = [
      ["yes"],
      ["TRUE"],
      ["False"],
      ["1"],
      [""],
      ["true&includeSubprojects=false"],
      ["true&includeSubprojects=true"],
      ["true&includeSubprojects=1"],
    ];

    it.each(refusals)("refuses %j on the list with a 400 naming the field", async (value) => {
      const answer = mine.world.run(() =>
        createMailThreadListRouteHandler(runtime)({
          req: { url: `/api/mail/threads?projectId=${randomUUID()}&includeSubprojects=${value}` },
        }),
      );
      await expect(answer).rejects.toBeInstanceOf(ValidationError);
      await expect(answer).rejects.toMatchObject({ details: { field: "includeSubprojects" } });
    });

    it.each(refusals)("refuses %j on the delta with a 400 naming the field", async (value) => {
      const { cursor } = await listView(mine, "");
      const answer = mine.world.run(() =>
        createMailThreadChangesRouteHandler(runtime)({
          req: { url: `/api/mail/threads/changes?since=${cursor}&includeSubprojects=${value}` },
        }),
      );
      await expect(answer).rejects.toBeInstanceOf(ValidationError);
      await expect(answer).rejects.toMatchObject({ details: { field: "includeSubprojects" } });
    });

    it.each(refusals)("refuses %j on the facets with a 400 naming the field", async (value) => {
      const answer = mine.world.run(() =>
        createMailThreadFacetsRouteHandler(runtime)({
          req: { url: `/api/mail/threads/facets?includeSubprojects=${value}` },
        }),
      );
      await expect(answer).rejects.toBeInstanceOf(ValidationError);
      await expect(answer).rejects.toMatchObject({ details: { field: "includeSubprojects" } });
    });

    it("answers a request without it as one with true, and takes the explicit values", async () => {
      const [parent, child] = await mine.world.newChain(2);
      const own = await newThread(mine, parent!);
      const below = await newThread(mine, child!);
      const absent = await listView(mine, `projectId=${parent}`);
      const explicit = await listView(mine, `projectId=${parent}&includeSubprojects=true`);
      const only = await listView(mine, `projectId=${parent}&includeSubprojects=false`);
      expect(absent.ids).toEqual(sorted([own.threadId, below.threadId]));
      expect(explicit.ids).toEqual(absent.ids);
      expect(only.ids).toEqual([own.threadId]);
    });
  });

  describe("the list", () => {
    it("holds the threads of the project and of its subprojects at every depth, and a subproject's view only its own", async () => {
      const chain = await mine.world.newChain(4);
      const threads = [] as NewThread[];
      for (const project of chain) threads.push(await newThread(mine, project));
      const outside = await newThread(mine, await mine.world.newProject());
      await newThread(mine, null);
      const ids = threads.map((thread) => thread.threadId);

      for (const [depth, project] of chain.entries()) {
        const view = await listView(mine, `projectId=${project}`);
        expect(view.ids, `the view of level ${depth + 1}`).toEqual(sorted(ids.slice(depth)));
        expect(view.ids).not.toContain(outside.threadId);
      }
    });

    it("equals the own threads of the project plus the own threads of every descendant", async () => {
      // A tree with two branches below the project: P > A > B and P > C.
      const [parent, a, b] = await mine.world.newChain(3);
      const c = await mine.world.newProject();
      await mine.world.setParent(c, parent!);
      for (const project of [parent!, a!, b!, c]) {
        await newThread(mine, project);
        await newThread(mine, project);
      }
      const own = async (project: string) =>
        (await listView(mine, `projectId=${project}&includeSubprojects=false`)).ids;

      const wide = await listView(mine, `projectId=${parent}&includeSubprojects=true`);
      const expected = new Set<string>();
      for (const project of [parent!, a!, b!, c]) for (const id of await own(project)) expected.add(id);
      expect(wide.ids).toEqual(sorted(expected));
      expect(wide.ids).toHaveLength(8);
      expect(await own(parent!)).toHaveLength(2);
    });

    it("leaves out a trashed subproject and everything below it, and takes them back on restore", async () => {
      const [top, middle, bottom] = await mine.world.newChain(3);
      const topThread = await newThread(mine, top!);
      const middleThread = await newThread(mine, middle!);
      const bottomThread = await newThread(mine, bottom!);
      const view = `projectId=${top}`;
      expect((await listView(mine, view)).ids).toEqual(
        sorted([topThread.threadId, middleThread.threadId, bottomThread.threadId]),
      );

      await mine.world.trash(middle!);
      expect((await listView(mine, view)).ids).toEqual([topThread.threadId]);

      await mine.world.restore(middle!);
      expect((await listView(mine, view)).ids).toEqual(
        sorted([topThread.threadId, middleThread.threadId, bottomThread.threadId]),
      );
    });

    it("follows a move: the threads leave the old parent's view and enter the new one's", async () => {
      const oldParent = await mine.world.newProject();
      const newParent = await mine.world.newProject();
      const moved = await mine.world.newProject();
      const movedThread = await newThread(mine, moved);
      await mine.world.setParent(moved, oldParent);
      expect((await listView(mine, `projectId=${oldParent}`)).ids).toEqual([movedThread.threadId]);
      expect((await listView(mine, `projectId=${newParent}`)).ids).toEqual([]);

      await mine.world.setParent(moved, newParent);
      expect((await listView(mine, `projectId=${oldParent}`)).ids).toEqual([]);
      expect((await listView(mine, `projectId=${newParent}`)).ids).toEqual([movedThread.threadId]);
    });

    it("keeps the filters of the view next to the project scope, each excluding exactly the threads it names", async () => {
      const [parent, child] = await mine.world.newChain(2);
      const unreadOwn = await newThread(mine, parent!);
      const readBelow = await newThread(mine, child!, { read: true });
      const otherMailboxBelow = await newThread(mine, child!, { mailbox: mine.otherMailbox });
      const everything = sorted([unreadOwn.threadId, readBelow.threadId, otherMailboxBelow.threadId]);
      const scoped = (filter: string) => listView(mine, `projectId=${parent}&${filter}`).then((view) => view.ids);

      expect(await scoped("includeSubprojects=true")).toEqual(everything);
      expect(await scoped("unread=true")).toEqual(sorted([unreadOwn.threadId, otherMailboxBelow.threadId]));
      expect(await scoped(`mailboxId=${mine.mailbox.id}`)).toEqual(sorted([unreadOwn.threadId, readBelow.threadId]));
      expect(await scoped(`mailboxId=${mine.otherMailbox.id}`)).toEqual([otherMailboxBelow.threadId]);
      expect(await scoped(`folderId=${mine.mailbox.folders.inbox}`)).toEqual(
        sorted([unreadOwn.threadId, readBelow.threadId]),
      );
      expect(await scoped(`folderId=${mine.otherMailbox.folders.inbox}`)).toEqual([otherMailboxBelow.threadId]);
      expect(await scoped(`mailboxId=${randomUUID()}`)).toEqual([]);
      // The filters narrow the subproject's own view alike, and its scope is its own subtree.
      expect((await listView(mine, `projectId=${child}&unread=true`)).ids).toEqual([otherMailboxBelow.threadId]);
      expect((await listView(mine, `projectId=${child}`)).ids).toEqual(
        sorted([readBelow.threadId, otherMailboxBelow.threadId]),
      );
    });
  });

  describe("the facets", () => {
    it("counts a project with the threads of its subprojects by default and its own with includeSubprojects=false", async () => {
      const [parent, child, grandchild] = await mine.world.newChain(3);
      await newThread(mine, parent!);
      await newThread(mine, child!);
      await newThread(mine, child!);
      await newThread(mine, grandchild!);

      const wide = await facetCounts(mine);
      expect([wide.get(parent!), wide.get(child!), wide.get(grandchild!)]).toEqual([4, 3, 1]);
      expect(await facetCounts(mine, "?includeSubprojects=true")).toEqual(wide);
      const own = await facetCounts(mine, "?includeSubprojects=false");
      expect([own.get(parent!), own.get(child!), own.get(grandchild!)]).toEqual([1, 2, 1]);
    });

    it("counts a project as large as its list, and a project with threads only below it appears", async () => {
      const [parent, child] = await mine.world.newChain(2);
      await newThread(mine, child!);
      const counts = await facetCounts(mine);
      expect(counts.get(parent!)).toBe((await listView(mine, `projectId=${parent}`)).ids.length);
      expect(counts.get(parent!)).toBe(1);
      expect((await facetCounts(mine, "?includeSubprojects=false")).has(parent!)).toBe(false);
    });

    it("counts a thread of the deepest level for every project of the chain, and the list of the root holds it", async () => {
      // The facets walk up from each project with a bound of their own, apart from the walk down of the list.
      const chain = await mine.world.newChain(PROJECT_TREE_MAX_DEPTH);
      const deepest = await newThread(mine, chain.at(-1)!);

      const counts = await facetCounts(mine);
      for (const [depth, project] of chain.entries()) expect(counts.get(project), `level ${depth + 1}`).toBe(1);
      expect((await listView(mine, `projectId=${chain[0]}`)).ids).toEqual([deepest.threadId]);
    });

    it("stops at a trashed project: its threads and the threads below it count for no ancestor", async () => {
      const [top, middle, bottom] = await mine.world.newChain(3);
      await newThread(mine, top!);
      await newThread(mine, middle!);
      await newThread(mine, bottom!);
      expect((await facetCounts(mine)).get(top!)).toBe(3);

      await mine.world.trash(middle!);
      const trashed = await facetCounts(mine);
      expect(trashed.get(top!)).toBe(1);
      expect(trashed.has(middle!)).toBe(false);
      expect(trashed.get(bottom!)).toBe(1);

      await mine.world.restore(middle!);
      expect((await facetCounts(mine)).get(top!)).toBe(3);
    });
  });

  describe("the delta of a view with the subprojects", () => {
    const view = (project: string) => `projectId=${project}`;

    /** A parent with one thread of its own, a subproject with a thread and a grandchild with one, and a separate project. */
    async function scenario() {
      const parent = await mine.world.newProject();
      const [child, grandchild] = await mine.world.newChain(2);
      const other = await mine.world.newProject();
      return {
        parent,
        child: child!,
        grandchild: grandchild!,
        other,
        parentThread: await newThread(mine, parent),
        childThread: await newThread(mine, child!),
        grandchildThread: await newThread(mine, grandchild!),
      };
    }

    it("lists the threads of a subproject put under the project, to the last level, as entered", async () => {
      const s = await scenario();
      const result = await deltaAfter(mine, view(s.parent), () => mine.world.setParent(s.child, s.parent));
      expect(result.before).toEqual([s.parentThread.threadId]);
      expect(result.after).toEqual(
        sorted([s.parentThread.threadId, s.childThread.threadId, s.grandchildThread.threadId]),
      );
      expect(result.answer.reset).toBe(false);
      expect(result.answer.threads).toEqual(sorted([s.childThread.threadId, s.grandchildThread.threadId]));
      expect(result.rebuilt).toEqual(result.after);
    });

    it("names the threads of a subproject moved elsewhere as removed from the old parent's view and entered into the new one's", async () => {
      const s = await scenario();
      await mine.world.setParent(s.child, s.parent);
      const oldParentBefore = await listView(mine, view(s.parent));
      const newParentBefore = await listView(mine, view(s.other));
      expect(newParentBefore.ids).toEqual([]);

      await mine.world.setParent(s.child, s.other);

      const moved = sorted([s.childThread.threadId, s.grandchildThread.threadId]);
      const oldParentDelta = await deltaOf(mine, oldParentBefore.cursor, view(s.parent));
      expect(oldParentDelta).toMatchObject({ reset: false, threads: [], removed: moved });
      const newParentDelta = await deltaOf(mine, newParentBefore.cursor, view(s.other));
      expect(newParentDelta).toMatchObject({ reset: false, threads: moved, removed: [] });
      expect(replay(oldParentBefore.ids, oldParentDelta)).toEqual((await listView(mine, view(s.parent))).ids);
      expect(replay(newParentBefore.ids, newParentDelta)).toEqual((await listView(mine, view(s.other))).ids);
    });

    it("names the threads of a subproject whose parent is cleared as removed", async () => {
      const s = await scenario();
      await mine.world.setParent(s.child, s.parent);
      const result = await deltaAfter(mine, view(s.parent), () => mine.world.setParent(s.child, null));
      expect(result.after).toEqual([s.parentThread.threadId]);
      expect(result.answer.removed).toEqual(sorted([s.childThread.threadId, s.grandchildThread.threadId]));
      expect(result.rebuilt).toEqual(result.after);
    });

    it.each([
      ["from the parent's side", "add"],
      ["from the child's side", "put"],
    ] as const)("follows a subproject added %s, and one removed from the parent's side", async (_name, how) => {
      const s = await scenario();
      const added = await deltaAfter(mine, view(s.parent), () =>
        how === "add" ? mine.world.addSubproject(s.parent, s.child) : mine.world.putParent(s.child, s.parent),
      );
      expect(added.rebuilt).toEqual(added.after);
      expect(added.after).toHaveLength(3);
      expect(added.answer.threads).toEqual(sorted([s.childThread.threadId, s.grandchildThread.threadId]));

      const removed = await deltaAfter(mine, view(s.parent), () => mine.world.removeSubproject(s.parent, s.child));
      expect(removed.rebuilt).toEqual(removed.after);
      expect(removed.after).toEqual([s.parentThread.threadId]);
      expect(removed.answer.removed).toEqual(sorted([s.childThread.threadId, s.grandchildThread.threadId]));
    });

    it("names the threads below a trashed subproject as removed, though none of them has a change of its own", async () => {
      const [top, middle, bottom] = await mine.world.newChain(3);
      const topThread = await newThread(mine, top!);
      // The middle project has no thread: the threads below it change only through the walk down the tree.
      const bottomThread = await newThread(mine, bottom!);
      const trashed = await deltaAfter(mine, view(top!), () => mine.world.trash(middle!));
      expect(trashed.before).toEqual(sorted([topThread.threadId, bottomThread.threadId]));
      expect(trashed.after).toEqual([topThread.threadId]);
      expect(trashed.answer.removed).toEqual([bottomThread.threadId]);
      expect(trashed.rebuilt).toEqual(trashed.after);

      const restored = await deltaAfter(mine, view(top!), () => mine.world.restore(middle!));
      expect(restored.after).toEqual(sorted([topThread.threadId, bottomThread.threadId]));
      expect(restored.answer.threads).toEqual([bottomThread.threadId]);
      expect(restored.rebuilt).toEqual(restored.after);
    });

    it("keeps a view without the subprojects consistent through the same changes", async () => {
      const s = await scenario();
      const ownView = `${view(s.parent)}&includeSubprojects=false`;
      const moved = await deltaAfter(mine, ownView, () => mine.world.setParent(s.child, s.parent));
      expect(moved.before).toEqual([s.parentThread.threadId]);
      expect(moved.after).toEqual([s.parentThread.threadId]);
      expect(moved.answer.threads).toEqual([]);
      expect(moved.rebuilt).toEqual(moved.after);
    });

    it("stamps nothing of the tree for a project without a parent that is trashed, or for a rename", async () => {
      const root = await mine.world.newProject();
      const below = await mine.world.newProject();
      await mine.world.setParent(below, root);
      const rootThread = await newThread(mine, root);
      await newThread(mine, below);
      const since = (await listView(mine, view(root))).cursor;

      await mine.world.run(() =>
        mine.world.cp.updateItem({
          databaseId: mine.world.projectsDatabaseId,
          itemId: root,
          propertiesPatch: { name: "Renamed" },
        }),
      );
      expect(await deltaOf(mine, since, view(root))).toMatchObject({ reset: false, threads: [rootThread.threadId] });

      const afterRename = (await listView(mine, view(root))).cursor;
      await mine.world.trash(root);
      // The root has no ancestor, so no view loses a thread of the subproject by it; only its own thread changes.
      const trashed = await deltaOf(mine, afterRename, view(root));
      expect(trashed.reset).toBe(false);
      expect([...trashed.threads, ...trashed.removed]).toEqual([rootThread.threadId]);
    });

    it("stamps nothing for a project that has no thread below it", async () => {
      const parent = await mine.world.newProject();
      const child = await mine.world.newProject();
      const since = (await listView(mine, view(parent))).cursor;
      await mine.world.setParent(child, parent);
      expect(await deltaOf(mine, since, view(parent))).toEqual({
        reset: false,
        threads: [],
        removed: [],
        cursor: since,
      });
    });
  });

  describe("another tenant", () => {
    it("has no project of the other tenant to scope a list or a delta by, and counts none of them in its facets", async () => {
      const [theirParent, theirChild] = await theirs.world.newChain(2);
      const theirThread = await newThread(theirs, theirChild!);
      expect((await listView(theirs, `projectId=${theirParent}`)).ids).toEqual([theirThread.threadId]);

      const myProject = await mine.world.newProject();
      const missing = randomUUID();
      for (const query of ["", "&includeSubprojects=true", "&includeSubprojects=false"]) {
        const foreignView = await listView(mine, `projectId=${theirParent}${query}`);
        const missingView = await listView(mine, `projectId=${missing}${query}`);
        expect(foreignView.ids).toEqual([]);
        expect(foreignView.ids).toEqual(missingView.ids);

        // A change of this tenant after both cursors, so each delta has a thread to judge against its project.
        const created = await newThread(mine, myProject);
        expect((await deltaOf(mine, foreignView.cursor, "")).threads).toEqual([created.threadId]);
        const foreignDelta = await deltaOf(mine, foreignView.cursor, `projectId=${theirParent}${query}`);
        const missingDelta = await deltaOf(mine, missingView.cursor, `projectId=${missing}${query}`);
        expect(foreignDelta).toMatchObject({ reset: false, threads: [] });
        expect(foreignDelta).toEqual(missingDelta);
      }
      const facets = await facetCounts(mine);
      expect(facets.has(theirParent!)).toBe(false);
      expect(facets.has(theirChild!)).toBe(false);
    });

    it("keeps a move of its tree out of the changes of this tenant", async () => {
      const oldParent = await theirs.world.newProject();
      const newParent = await theirs.world.newProject();
      const moved = await theirs.world.newProject();
      await newThread(theirs, moved);
      await theirs.world.setParent(moved, oldParent);
      const mySince = (await listView(mine, "")).cursor;
      const theirSince = (await listView(theirs, `projectId=${oldParent}`)).cursor;

      await theirs.world.setParent(moved, newParent);

      expect(await deltaOf(mine, mySince, "")).toEqual({ reset: false, threads: [], removed: [], cursor: mySince });
      const theirDelta = await deltaOf(theirs, theirSince, `projectId=${oldParent}`);
      expect(theirDelta.reset).toBe(false);
      expect(theirDelta.removed).toHaveLength(1);
    });
  });
});
