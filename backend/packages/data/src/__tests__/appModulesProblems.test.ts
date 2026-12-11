import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { Pool } from "pg";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { setTenantAiBudget } from "../aiGateway/tenantAiBudgetsStore.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import {
  enqueueLibraryMetadataProcessing,
  handleProcessLibraryMetadataTask,
  type LibraryMetadataFetcher,
  type LibraryMetadataJobConfig,
} from "../library/libraryMetadataJob.js";
import type { BlobStorageWriter } from "../mail/blobStorage.js";
import { handleNotificationFanoutTask } from "../notifications/notificationFanoutJob.js";
import {
  getNotificationById,
  listResolvedNotificationIds,
  listUnreadNotificationsForUser,
  markAllNotificationsRead,
  resolveNotificationsBySource,
  visitNotification,
  type NotificationRow,
} from "../notifications/notificationsStore.js";
import { patchNotificationPreferences } from "../notifications/notificationPreferencesStore.js";
import { getOverviewSummary } from "../overview/overviewSummary.js";
import { upsertWebPushSubscription } from "../push/pushSubscriptionsStore.js";
import type { PushSenders } from "../push/pushSenders.js";
import { seedSystem } from "../seed/seedSystem.js";
import { BOOKS_MODULE_ID, MOVIES_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { raiseProblem, resolveProblem } from "../semp/sempProblemsStore.js";
import { automationProblemKey } from "../semp/sourceProblemKeys.js";
import { getSempStatusReport } from "../semp/sempStatusReport.js";
import { getSempStatusSummary } from "../semp/sempStatusSummary.js";
import { getProfileAccountSummary } from "../tenancy/profileAccountSummary.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../testSupport/testDb.js";
import { purgeExpiredTrash } from "../trash/purgeExpiredTrash.js";

const BOOKS_CONFIG: LibraryMetadataJobConfig = { source: "openLibrary", coverKey: "cover" };
const MOVIES_CONFIG: LibraryMetadataJobConfig = { source: "tmdb", coverKey: "cover" };

/** A Friday afternoon in Europe/Prague, outside any sleep window that would hold a push. */
const FAN_OUT_AT = new Date("2026-10-16T14:00:00+02:00");

/** A tenant with a Book and a Movie whose metadata jobs failed, and a backup problem that names no item. */
interface World {
  id: string;
  userId: string;
  booksDatabaseId: string;
  moviesDatabaseId: string;
  bookId: string;
  movieId: string;
}

/** The notifications of the failed jobs, by the item they name or the problem they announce. */
interface WorldNotifications {
  bookAutomationError: string;
  bookProblem: string;
  movieAutomationError: string;
  movieProblem: string;
  /** The notification of the backup problem, which names no item. */
  backupProblem: string;
}

const sorted = (ids: readonly string[]): string[] => [...ids].sort();
const allOf = (notifications: WorldNotifications): string[] => sorted(Object.values(notifications));
const booksOf = (n: WorldNotifications): string[] => sorted([n.bookAutomationError, n.bookProblem]);
const withoutBooksOf = (n: WorldNotifications): string[] =>
  sorted([n.movieAutomationError, n.movieProblem, n.backupProblem]);

let admin: Pool;
let runtime: Pool;

const failingFetcher: LibraryMetadataFetcher = async () => {
  throw new Error("source unavailable");
};

function inTenant<T>(world: Pick<World, "id">, fn: () => Promise<T>): Promise<T> {
  return runInTenant(world.id, fn);
}

/** The production `PATCH /api/app-modules`. */
function setModules(world: Pick<World, "id">, modules: { books?: boolean; movies?: boolean }): Promise<void> {
  return setAppModulesForTest(runtime, world.id, modules);
}

/** Enqueues the metadata job of `itemId` as the Library does, then runs it with a source that fails. */
async function failMetadataJob(
  world: Pick<World, "id">,
  input: { databaseId: string; itemId: string; config: LibraryMetadataJobConfig; jobId: string },
): Promise<void> {
  const payload = { itemId: input.itemId, databaseId: input.databaseId, config: input.config };
  await inTenant(world, () => withTransaction(runtime, (client) => enqueueLibraryMetadataProcessing(client, payload)));
  await expect(
    inTenant(world, () =>
      handleProcessLibraryMetadataTask(runtime, payload, failingFetcher, { job: { id: input.jobId } }),
    ),
  ).rejects.toThrow("Library metadata processing failed");
}

async function createItem(world: Pick<World, "id">, databaseId: string, name: string): Promise<string> {
  const item = await inTenant(world, () => createChokePoint(runtime).createItem({ databaseId, properties: { name } }));
  return item.id;
}

async function buildWorld(): Promise<World> {
  const id = await createTestTenant(admin);
  const user = await runAsSystem("app modules problems test user", () =>
    createUser(admin, { email: `${randomUUID()}@example.test`, passwordHash: "unused", locale: "en", tenantId: id }),
  );
  await runInTenant(id, () => seedSystem(runtime));
  // A tenant without a budget row lists `aiBudgetMissing`, which would shift every count.
  await runAsSystem("app modules problems test budget", () =>
    withTransaction(runtime, (client) =>
      setTenantAiBudget(client, { tenantId: id, updatedBy: user.id, dailyCapUsd: null, monthlyCapUsd: null }),
    ),
  );
  await setModules({ id }, { books: true, movies: true });
  const databaseId = (moduleId: string) =>
    inTenant({ id }, () =>
      withTransaction(runtime, async (client) => {
        const database = await getDatabaseByModuleId(client, moduleId);
        if (!database) throw new Error(`The ${moduleId} database was not seeded`);
        return database.id;
      }),
    );
  const booksDatabaseId = await databaseId(BOOKS_MODULE_ID);
  const moviesDatabaseId = await databaseId(MOVIES_MODULE_ID);
  const bookId = await createItem({ id }, booksDatabaseId, "Dune");
  const movieId = await createItem({ id }, moviesDatabaseId, "Alien");
  const world: World = { id, userId: user.id, booksDatabaseId, moviesDatabaseId, bookId, movieId };
  await failMetadataJob(world, { databaseId: booksDatabaseId, itemId: bookId, config: BOOKS_CONFIG, jobId: "books-1" });
  await failMetadataJob(world, {
    databaseId: moviesDatabaseId,
    itemId: movieId,
    config: MOVIES_CONFIG,
    jobId: "movies-1",
  });
  await inTenant(world, () =>
    withTransaction(runtime, (client) =>
      raiseProblem(client, {
        userId: user.id,
        category: "backup",
        kind: "backupRestore",
        severity: "critical",
        sourceTable: "observability_checks",
        sourceId: randomUUID(),
        dedupeKey: "backup:restoreTest",
      }),
    ),
  );
  return world;
}

async function notificationsOf(world: World): Promise<WorldNotifications> {
  const { rows } = await admin.query<{
    id: string;
    kind: string;
    source_id: string;
    problem_source_id: string | null;
    problem_category: string | null;
  }>(
    `SELECT n.id, n.kind, n.source_id, p.source_id::text AS problem_source_id, p.category AS problem_category
       FROM notifications n
       LEFT JOIN semp_problems p ON n.kind = 'semp_problem' AND p.id::text = n.source_id
      WHERE n.tenant_id = $1 AND n.user_id = $2`,
    [world.id, world.userId],
  );
  const find = (kind: string, itemId: string): string => {
    const row = rows.find(
      (candidate) =>
        candidate.kind === kind &&
        (kind === "automation_error" ? candidate.source_id : candidate.problem_source_id) === itemId,
    );
    if (!row) throw new Error(`No ${kind} notification of ${itemId}`);
    return row.id;
  };
  const backup = rows.find((row) => row.problem_category === "backup");
  if (!backup) throw new Error("No notification of the backup problem");
  return {
    bookAutomationError: find("automation_error", world.bookId),
    bookProblem: find("semp_problem", world.bookId),
    movieAutomationError: find("automation_error", world.movieId),
    movieProblem: find("semp_problem", world.movieId),
    backupProblem: backup.id,
  };
}

function unreadOf(world: World, pool: Pool = runtime): Promise<NotificationRow[]> {
  return inTenant(world, () => withTransaction(pool, (client) => listUnreadNotificationsForUser(client, world.userId)));
}

async function unreadIdsOf(world: World, pool: Pool = runtime): Promise<string[]> {
  return (await unreadOf(world, pool)).map((notification) => notification.id).sort();
}

async function readAtOf(notificationId: string): Promise<Date | null> {
  const { rows } = await admin.query<{ read_at: Date | null }>("SELECT read_at FROM notifications WHERE id = $1", [
    notificationId,
  ]);
  const row = rows[0];
  if (!row) throw new Error(`No notification ${notificationId}`);
  return row.read_at;
}

async function activeProblemCountOf(world: World, itemId: string): Promise<number> {
  const { rows } = await admin.query<{ count: string }>(
    "SELECT count(*) FROM semp_problems WHERE tenant_id = $1 AND source_id = $2 AND resolved_at IS NULL",
    [world.id, itemId],
  );
  return Number(rows[0]?.count);
}

/** The count each reader of the problems gives: the report, its summary, the Overview and the profile. */
const PROBLEM_COUNTS = {
  "the status report": (world: World) => inTenant(world, () => getSempStatusReport(runtime)).then((r) => r.activeCount),
  "the status summary": (world: World) =>
    inTenant(world, () => getSempStatusSummary(runtime)).then((summary) => summary.activeCount),
  "the Overview": (world: World) =>
    inTenant(world, () => getOverviewSummary(runtime, { ownerUserId: world.userId })).then((o) => o.problemCount),
  "the profile": (world: World) =>
    inTenant(world, () => getProfileAccountSummary(runtime, { userId: world.userId })).then((p) => p.problemCount),
};

function reportOf(world: World) {
  return inTenant(world, () => getSempStatusReport(runtime));
}

async function sourcesOfReport(world: World): Promise<string[]> {
  return (await reportOf(world)).problems.map((problem) => problem.source.id ?? "").sort();
}

/** The Library problem of a database recovers, as the metadata job resolves it once no item of it is in error. */
function recoverAutomationProblem(world: Pick<World, "id">, databaseId: string): Promise<void> {
  return inTenant(world, () =>
    withTransaction(runtime, async (client) => {
      await resolveProblem(client, { dedupeKey: automationProblemKey(databaseId), resolutionKind: "recovered" });
    }),
  );
}

/** The ids of the problems the status report lists as resolved, newest first. */
async function resolvedRecentIdsOf(world: World): Promise<string[]> {
  return (await reportOf(world)).resolvedRecent.map((entry) => entry.id);
}

async function problemIdOf(world: World, itemId: string): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    "SELECT id FROM semp_problems WHERE tenant_id = $1 AND source_id = $2",
    [world.id, itemId],
  );
  const row = rows[0];
  if (!row) throw new Error(`No problem of ${itemId}`);
  return row.id;
}

function fakeStorage(): BlobStorageWriter {
  return {
    writeStream: () => Promise.reject(new Error("not used by the purge")),
    readStream: () => {
      throw new Error("not used by the purge");
    },
    delete: async () => {},
  };
}

/**
 * Trashes the item, ages it past the retention (raw SQL: the choke point stamps the transaction's `now()`) and runs
 * the production purge sweep, which deletes it and its `item_automation` row. The Library problem keeps naming it.
 */
async function purgeItem(world: Pick<World, "id">, databaseId: string, itemId: string): Promise<void> {
  await inTenant(world, () => createChokePoint(runtime).softDeleteItem(databaseId, itemId));
  await admin.query("UPDATE items SET deleted_at = now() - interval '31 days' WHERE id = $1", [itemId]);
  expect(await inTenant(world, () => purgeExpiredTrash(runtime, fakeStorage()))).toBe(1);
  const { rows } = await admin.query("SELECT 1 FROM items WHERE id = $1", [itemId]);
  expect(rows).toEqual([]);
}

beforeAll(async () => {
  admin = getTestPool();
  runtime = await createRuntimeRolePool(admin, "alldots_data");
});

afterAll(async () => {
  await runtime?.end();
  await admin?.end();
});

let own: World;
let foreign: World;
let ownNotifications: WorldNotifications;
let foreignNotifications: WorldNotifications;

beforeEach(async () => {
  await resetDatabase(admin);
  own = await buildWorld();
  foreign = await buildWorld();
  ownNotifications = await notificationsOf(own);
  foreignNotifications = await notificationsOf(foreign);
});

describe("the problems of a disabled app module", () => {
  it("lists the Book problem next to the Movie problem and the backup problem while Books is on", async () => {
    const report = await reportOf(own);
    expect(report.activeCount).toBe(3);
    expect(await sourcesOfReport(own)).toEqual(expect.arrayContaining([own.bookId, own.movieId]));
    expect(report.problems.map((problem) => problem.category).sort()).toEqual(["automation", "automation", "backup"]);
  });

  it("leaves the Book problem out of the report and shows it again unchanged once Books is on", async () => {
    const before = await reportOf(own);
    const bookEntry = before.problems.find((problem) => problem.source.id === own.bookId);
    expect(bookEntry).toMatchObject({ category: "automation", severity: "warning", mergedCount: 1 });

    await setModules(own, { books: false });
    const closed = await reportOf(own);
    expect(closed.problems.map((problem) => problem.source.id)).not.toContain(own.bookId);
    expect(closed.problems).toEqual(before.problems.filter((problem) => problem.source.id !== own.bookId));
    expect(closed.activeCount).toBe(before.activeCount - 1);

    await setModules(own, { books: true });
    expect(await reportOf(own)).toEqual(before);
  });

  it.each(Object.entries(PROBLEM_COUNTS))(
    "leaves the Book problem out of %s and counts it again once Books is on",
    async (_name, count) => {
      expect(await count(own)).toBe(3);

      await setModules(own, { books: false });
      expect(await count(own)).toBe(2);

      await setModules(own, { books: true });
      expect(await count(own)).toBe(3);
    },
  );

  it("resolves and deletes nothing while the app module is off", async () => {
    await setModules(own, { books: false });
    expect(await activeProblemCountOf(own, own.bookId)).toBe(1);

    await setModules(own, { books: true });
    expect(await activeProblemCountOf(own, own.bookId)).toBe(1);
  });

  it("leaves the Movie problem and the backup problem listed whichever app module is off", async () => {
    await setModules(own, { books: false });
    expect(await sourcesOfReport(own)).toContain(own.movieId);
    expect((await reportOf(own)).problems.some((problem) => problem.category === "backup")).toBe(true);

    await setModules(own, { books: true, movies: false });
    expect(await sourcesOfReport(own)).toContain(own.bookId);
    expect(await sourcesOfReport(own)).not.toContain(own.movieId);
    expect((await reportOf(own)).problems.some((problem) => problem.category === "backup")).toBe(true);
  });

  it("follows the switch of its own tenant only", async () => {
    await setModules(own, { books: false });

    expect(await sourcesOfReport(own)).not.toContain(own.bookId);
    expect(await sourcesOfReport(foreign)).toContain(foreign.bookId);
    for (const count of Object.values(PROBLEM_COUNTS)) {
      expect(await count(own)).toBe(2);
      expect(await count(foreign)).toBe(3);
    }
  });
});

describe("the resolved problems of a disabled app module", () => {
  it("leaves the recovered Book problem out of resolvedRecent and lists it again unchanged once Books is on", async () => {
    await recoverAutomationProblem(own, own.booksDatabaseId);
    await recoverAutomationProblem(own, own.moviesDatabaseId);
    const bookProblemId = await problemIdOf(own, own.bookId);
    const movieProblemId = await problemIdOf(own, own.movieId);
    const before = (await reportOf(own)).resolvedRecent;
    expect(before.map((entry) => entry.id).sort()).toEqual([bookProblemId, movieProblemId].sort());

    await setModules(own, { books: false });
    const closed = (await reportOf(own)).resolvedRecent;
    expect(closed).toEqual(before.filter((entry) => entry.id !== bookProblemId));

    await setModules(own, { books: true });
    expect((await reportOf(own)).resolvedRecent).toEqual(before);
  });

  it("follows the switch of its own tenant only", async () => {
    await recoverAutomationProblem(own, own.booksDatabaseId);
    await recoverAutomationProblem(foreign, foreign.booksDatabaseId);

    await setModules(own, { books: false });

    expect(await resolvedRecentIdsOf(own)).toEqual([]);
    expect(await resolvedRecentIdsOf(foreign)).toEqual([await problemIdOf(foreign, foreign.bookId)]);
  });
});

describe("the Library problem of a disabled app module whose first failing item was purged", () => {
  beforeEach(async () => {
    await purgeItem(own, own.booksDatabaseId, own.bookId);
  });

  it("leaves the problem, its count and its notification out while Books is off and brings them back once it is on", async () => {
    const problemId = await problemIdOf(own, own.bookId);
    expect(await activeProblemCountOf(own, own.bookId)).toBe(1);
    for (const count of Object.values(PROBLEM_COUNTS)) expect(await count(own)).toBe(3);
    expect((await reportOf(own)).problems.map((problem) => problem.id)).toContain(problemId);
    expect(await unreadIdsOf(own)).toContain(ownNotifications.bookProblem);

    await setModules(own, { books: false });
    expect((await reportOf(own)).problems.map((problem) => problem.id)).not.toContain(problemId);
    for (const count of Object.values(PROBLEM_COUNTS)) expect(await count(own)).toBe(2);
    expect(await unreadIdsOf(own)).not.toContain(ownNotifications.bookProblem);
    expect(await inTenant(own, () => getNotificationById(runtime, ownNotifications.bookProblem))).toBeNull();
    expect(await activeProblemCountOf(own, own.bookId)).toBe(1);

    await setModules(own, { books: true });
    expect((await reportOf(own)).problems.map((problem) => problem.id)).toContain(problemId);
    for (const count of Object.values(PROBLEM_COUNTS)) expect(await count(own)).toBe(3);
    expect(await unreadIdsOf(own)).toContain(ownNotifications.bookProblem);
  });

  it("leaves the recovered problem out of resolvedRecent while Books is off", async () => {
    await recoverAutomationProblem(own, own.booksDatabaseId);
    const problemId = await problemIdOf(own, own.bookId);
    expect(await resolvedRecentIdsOf(own)).toEqual([problemId]);

    await setModules(own, { books: false });
    expect(await resolvedRecentIdsOf(own)).toEqual([]);

    await setModules(own, { books: true });
    expect(await resolvedRecentIdsOf(own)).toEqual([problemId]);
  });

  it("leaves the problem of the other app module listed", async () => {
    await setModules(own, { books: false });
    expect(await sourcesOfReport(own)).toContain(own.movieId);
  });
});

describe("the notifications of a disabled app module", () => {
  it("lists every notification unread while Books is on", async () => {
    const unread = await unreadOf(own);
    expect(unread.map((notification) => notification.id).sort()).toEqual(allOf(ownNotifications));
    expect(unread.every((notification) => notification.readAt === null)).toBe(true);
  });

  it("leaves the Book notifications out of the unread list and lists them unread, unchanged, once Books is on", async () => {
    const before = await unreadOf(own);

    await setModules(own, { books: false });
    expect(await unreadIdsOf(own)).toEqual(withoutBooksOf(ownNotifications));

    await setModules(own, { books: true });
    expect(await unreadOf(own)).toEqual(before);
  });

  it("does not mark a hidden notification read when all are marked read, and reads it once Books is on", async () => {
    await setModules(own, { books: false });
    const marked = await inTenant(own, () =>
      withTransaction(runtime, (client) => markAllNotificationsRead(client, own.userId)),
    );
    expect(marked.map((notification) => notification.id).sort()).toEqual(withoutBooksOf(ownNotifications));
    expect(await readAtOf(ownNotifications.bookAutomationError)).toBeNull();
    expect(await readAtOf(ownNotifications.bookProblem)).toBeNull();

    await setModules(own, { books: true });
    expect(await unreadIdsOf(own)).toEqual(booksOf(ownNotifications));
  });

  it("answers a visit of a hidden notification as an unknown one and leaves it unread", async () => {
    await setModules(own, { books: false });
    const visit = (id: string) =>
      inTenant(own, () => withTransaction(runtime, (client) => visitNotification(client, own.userId, id)));

    expect(await visit(ownNotifications.bookAutomationError)).toBeNull();
    expect(await visit(ownNotifications.bookProblem)).toBeNull();
    expect(await readAtOf(ownNotifications.bookAutomationError)).toBeNull();
    expect(await readAtOf(ownNotifications.bookProblem)).toBeNull();
    expect(await visit(ownNotifications.movieProblem)).toMatchObject({ id: ownNotifications.movieProblem });
    expect(await readAtOf(ownNotifications.movieProblem)).not.toBeNull();

    await setModules(own, { books: true });
    expect(await visit(ownNotifications.bookProblem)).toMatchObject({ id: ownNotifications.bookProblem });
    expect(await readAtOf(ownNotifications.bookProblem)).not.toBeNull();
  });

  it("does not hand out a hidden notification by its id", async () => {
    const byId = (id: string) => inTenant(own, () => getNotificationById(runtime, id));

    await setModules(own, { books: false });
    expect(await byId(ownNotifications.bookAutomationError)).toBeNull();
    expect(await byId(ownNotifications.bookProblem)).toBeNull();
    expect(await byId(ownNotifications.movieProblem)).toMatchObject({ id: ownNotifications.movieProblem });

    await setModules(own, { books: true });
    expect(await byId(ownNotifications.bookAutomationError)).toMatchObject({
      id: ownNotifications.bookAutomationError,
    });
    expect(await byId(ownNotifications.bookProblem)).toMatchObject({ id: ownNotifications.bookProblem });
  });

  it("resolves a hidden notification with its source and lists it as resolved only while Books is on", async () => {
    const resolved = () =>
      inTenant(own, () =>
        withTransaction(runtime, (client) =>
          listResolvedNotificationIds(client, own.userId, "1970-01-01T00:00:00.000Z", 500),
        ),
      );
    await setModules(own, { books: false });
    await inTenant(own, () =>
      withTransaction(runtime, (client) =>
        resolveNotificationsBySource(client, { sourceTable: "item_automation", sourceId: own.bookId }),
      ),
    );

    const { rows } = await admin.query<{ resolved_at: Date | null }>(
      "SELECT resolved_at FROM notifications WHERE id = $1",
      [ownNotifications.bookAutomationError],
    );
    expect(rows[0]?.resolved_at).not.toBeNull();
    expect((await resolved()).map((entry) => entry.id)).toEqual([]);

    await setModules(own, { books: true });
    expect((await resolved()).map((entry) => entry.id)).toEqual([ownNotifications.bookAutomationError]);
  });

  it("follows the switch of its own tenant only, also on a pool that sees both tenants", async () => {
    await setModules(own, { books: false });

    for (const pool of [runtime, admin]) {
      expect(await unreadIdsOf(own, pool)).toEqual(withoutBooksOf(ownNotifications));
      expect(await unreadIdsOf(foreign, pool)).toEqual(allOf(foreignNotifications));
    }

    await setModules(own, { books: true });
    await setModules(foreign, { books: false });
    for (const pool of [runtime, admin]) {
      expect(await unreadIdsOf(own, pool)).toEqual(allOf(ownNotifications));
      expect(await unreadIdsOf(foreign, pool)).toEqual(withoutBooksOf(foreignNotifications));
    }
  });
});

describe("the push of the notifications of a disabled app module", () => {
  let sendWebPush: Mock<PushSenders["sendWebPush"]>;
  let senders: PushSenders & { now: () => Date };

  beforeEach(async () => {
    sendWebPush = vi.fn<PushSenders["sendWebPush"]>().mockResolvedValue({ outcome: "delivered" });
    senders = { sendWebPush, sendApns: vi.fn(), now: () => FAN_OUT_AT };
    await inTenant(own, () =>
      withTransaction(runtime, async (client) => {
        // The Library problem is a warning; the default level pushes critical problems only.
        await patchNotificationPreferences(client, own.userId, { problemsLevel: "all" });
        await upsertWebPushSubscription(client, {
          userId: own.userId,
          sessionId: null,
          endpoint: `https://push.example/${randomUUID()}`,
          p256dh: "p256dh-key",
          authSecret: "auth-secret",
        });
      }),
    );
  });

  const fanOut = (notificationId: string) =>
    inTenant(own, () => handleNotificationFanoutTask(runtime, { notificationId }, senders));

  async function deliveryCount(): Promise<number> {
    const { rows } = await admin.query<{ count: string }>("SELECT count(*) FROM push_deliveries WHERE tenant_id = $1", [
      own.id,
    ]);
    return Number(rows[0]?.count);
  }

  /**
   * A new Book whose metadata job is enqueued and runs, and fails, while Books is already off: Books is switched off
   * first, then the whole job runs. The first Book's problem was resolved beforehand so that the failure raises a
   * problem and its notification instead of merging into one.
   */
  async function failBookJobWhileBooksIsOff(): Promise<{ automationError: string; problem: string }> {
    const itemId = await createItem(own, own.booksDatabaseId, "Neuromancer");
    await inTenant(own, () =>
      withTransaction(runtime, (client) =>
        resolveProblem(client, { dedupeKey: automationProblemKey(own.booksDatabaseId), resolutionKind: "recovered" }),
      ),
    );
    await setModules(own, { books: false });
    const known = new Set(Object.values(ownNotifications));
    await failMetadataJob(own, { databaseId: own.booksDatabaseId, itemId, config: BOOKS_CONFIG, jobId: "books-2" });
    const { rows } = await admin.query<{ id: string; kind: string }>(
      "SELECT id, kind FROM notifications WHERE tenant_id = $1 AND user_id = $2",
      [own.id, own.userId],
    );
    const created = rows.filter((row) => !known.has(row.id));
    const automationError = created.find((row) => row.kind === "automation_error");
    const problem = created.find((row) => row.kind === "semp_problem");
    if (!automationError || !problem) throw new Error("The failed job did not write both notifications");
    return { automationError: automationError.id, problem: problem.id };
  }

  it("pushes the problem of a Book while Books is on and sends no push for its automation_error", async () => {
    await fanOut(ownNotifications.bookProblem);
    await fanOut(ownNotifications.bookAutomationError);

    expect(sendWebPush).toHaveBeenCalledTimes(1);
    expect(sendWebPush).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ notificationId: ownNotifications.bookProblem, kind: "semp_problem" }),
    );
  });

  it("sends nothing for the notifications a job raised while Books is off, and claims no delivery", async () => {
    const created = await failBookJobWhileBooksIsOff();

    await fanOut(created.problem);
    await fanOut(created.automationError);

    expect(sendWebPush).not.toHaveBeenCalled();
    expect(await deliveryCount()).toBe(0);
    expect(await unreadIdsOf(own)).not.toContain(created.problem);
    expect(await unreadIdsOf(own)).not.toContain(created.automationError);

    await setModules(own, { books: true });
    expect(await unreadIdsOf(own)).toEqual(expect.arrayContaining([created.problem, created.automationError]));
    expect((await unreadOf(own)).every((notification) => notification.readAt === null)).toBe(true);
    await fanOut(created.problem);
    expect(sendWebPush).toHaveBeenCalledTimes(1);
    expect(sendWebPush).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ notificationId: created.problem, kind: "semp_problem" }),
    );
  });

  it("still pushes the problem of a Movie while Books is off", async () => {
    await setModules(own, { books: false });

    await fanOut(ownNotifications.movieProblem);

    expect(sendWebPush).toHaveBeenCalledTimes(1);
    expect(sendWebPush).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ notificationId: ownNotifications.movieProblem }),
    );
  });
});
