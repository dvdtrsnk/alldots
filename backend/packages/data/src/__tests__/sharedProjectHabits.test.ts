import "../domainWriteHooks.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAsSystem, runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { hashPassword } from "../auth/passwordHash.js";
import { ForbiddenError, NotFoundError } from "../errors.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import {
  createHabitDetailRouteHandler,
  createHabitsListRouteHandler,
  createTaskHabitDisableRouteHandler,
  createTaskHabitEnableRouteHandler,
} from "../tasks/taskHabitRoutes.js";
import { deactivateTaskRecurrenceSeries, replaceTaskRecurrenceRule } from "../tasks/taskRecurrenceStore.js";
import { deleteOwnAccount } from "../tenancy/deleteAccount.js";
import { leaveSpace, removeSpaceMember } from "../tenancy/spaceMembers.js";
import { handleTenantExportTask } from "../tenancy/tenantExportJob.js";
import { requestTenantExport } from "../tenancy/tenantExportsStore.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import { endShare, purgeDeletedTenants, shareWithEditor } from "../testSupport/projectReturnFixtures.js";
import { newShareOwner, runTransferStrictly, type ShareOwner } from "../testSupport/projectTransferFixtures.js";
import { readZip } from "../testSupport/readZip.js";
import { createSeriesOccurrence, startTaskSeries } from "../testSupport/taskSeriesFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A person's habits on the tasks of a shared project.

/** The days of history the long series has, and every how many of them one is done. */
const HISTORY_DAYS = 365;
const DONE_EVERY = 5;

let adminPool: Pool;
let pool: Pool;
let exportsDir: string;
let owner: ShareOwner;
let editor: ShareOwner;
let viewer: ShareOwner;
let spaceId: string;
let projectId: string;
let longSeries: string;
let seriesTaskId: string;
/** A habit of the owner whose series has lost its row: only its stored days say it belongs to the project. */
let rowlessSeries: string;
let historyBeforeShare: unknown;

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

/** A request of `person`, in their own tenant or, with a `role`, as a member of the space. */
function as<T>(person: ShareOwner, role: SpaceMemberRole | null, work: () => Promise<T>): Promise<T> {
  return role === null
    ? runInTenant(person.tenantId, work)
    : runInSpace(spaceId, { userId: person.userId, role }, work);
}

const identityOf = (person: ShareOwner) => ({ user: { id: person.userId } });

const enable = (person: ShareOwner, role: SpaceMemberRole | null, seriesId = longSeries) =>
  as(person, role, () =>
    createTaskHabitEnableRouteHandler(pool)({ params: { seriesId }, identity: identityOf(person) }),
  );
const disable = (person: ShareOwner, role: SpaceMemberRole | null, seriesId = longSeries) =>
  as(person, role, () =>
    createTaskHabitDisableRouteHandler(pool)({ params: { seriesId }, identity: identityOf(person) }),
  );
const list = async (person: ShareOwner, role: SpaceMemberRole | null) =>
  (
    await as(person, role, () =>
      createHabitsListRouteHandler(pool)({ req: { url: "/api/habits?days=400" }, identity: identityOf(person) }),
    )
  ).body.habits;
const detail = async (person: ShareOwner, role: SpaceMemberRole | null, seriesId = longSeries) =>
  (
    await as(person, role, () =>
      createHabitDetailRouteHandler(pool)({
        params: { seriesId },
        req: { url: `/api/habits/${seriesId}?days=400` },
        identity: identityOf(person),
      }),
    )
  ).body.habit;

/** What of a habit the share and the return must keep. */
async function historyOf(person: ShareOwner, role: SpaceMemberRole | null) {
  const habits = await list(person, role);
  return habits
    .map(({ seriesId, enabledOn, endedOn, status, schedule, stats, days }) => ({
      seriesId,
      enabledOn,
      endedOn,
      status,
      schedule,
      stats,
      days,
    }))
    .sort((a, b) => a.seriesId.localeCompare(b.seriesId));
}

async function habitOwners(tenantId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ user_id: string }>(
    "SELECT DISTINCT user_id FROM task_habits WHERE tenant_id = $1 ORDER BY user_id",
    [tenantId],
  );
  return rows.map((row) => row.user_id);
}

async function newSeries(name: string, anchor: string, doneDays: readonly string[]) {
  const { cp } = owner.world;
  const databaseId = owner.world.databaseId("tasks");
  return owner.world.run(async () => {
    const task = await cp.createItem({ databaseId, properties: { name, date: anchor } });
    await owner.world.link("projects", "tasks", projectId, task.id);
    const seriesId = await startTaskSeries(pool, {
      databaseId,
      itemId: task.id,
      mode: "fixed",
      rule: { kind: "days" },
    });
    for (const occurrenceDate of doneDays) {
      const id = await createSeriesOccurrence(pool, { databaseId, seriesId, occurrenceDate, status: "done" });
      await owner.world.link("projects", "tasks", projectId, id);
    }
    return { seriesId, taskId: task.id };
  });
}

async function setHabits(person: ShareOwner, enabled: boolean): Promise<void> {
  await runInTenant(person.tenantId, () => setAppModulesForTest(pool, { habits: enabled }));
}

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  exportsDir = await mkdtemp(join(tmpdir(), "alldots-habit-export-"));
  owner = await newShareOwner(adminPool, pool);
  editor = await newShareOwner(adminPool, pool);
  viewer = await newShareOwner(adminPool, pool);
  for (const person of [owner, editor, viewer]) await setHabits(person, true);
  projectId = await owner.world.run(() => owner.world.newProject({ name: "Household" }));

  const done = Array.from({ length: HISTORY_DAYS / DONE_EVERY }, (_, i) => daysAgo(HISTORY_DAYS - 1 - i * DONE_EVERY));
  ({ seriesId: longSeries, taskId: seriesTaskId } = await newSeries("Stretch", daysAgo(HISTORY_DAYS), done));
  ({ seriesId: rowlessSeries } = await newSeries("Water", daysAgo(3), [daysAgo(2), daysAgo(1)]));
  await enable(owner, null);
  await enable(owner, null, rowlessSeries);
  await adminPool.query("DELETE FROM task_recurrence WHERE series_id = $1", [rowlessSeries]);
  historyBeforeShare = await historyOf(owner, null);

  ({ spaceId } = await shareWithEditor(adminPool, pool, owner, projectId, editor));
  await runInTenant(spaceId, () =>
    withTransaction(pool, (client) => activateMembership(client, spaceId, viewer.userId, "viewer")),
  );
}, 300_000);

afterAll(async () => {
  await resetDatabase(adminPool);
  await pool?.end();
  await adminPool?.end();
  if (exportsDir) await rm(exportsDir, { recursive: true, force: true });
});

describe("habits in a shared project", () => {
  it("keeps the owner's habits and their numbers over the share", async () => {
    expect(historyBeforeShare).toMatchObject([{}, {}]);
    expect(await historyOf(owner, "owner")).toEqual(historyBeforeShare);
    expect(await list(owner, null)).toEqual([]);
    expect(await habitOwners(spaceId)).toEqual([owner.userId]);
    expect(await habitOwners(owner.tenantId)).toEqual([]);
  });

  it("gives each member a habit of their own that no other reads or ends", async () => {
    expect(await list(editor, "editor")).toEqual([]);
    await expect(detail(editor, "editor")).rejects.toBeInstanceOf(NotFoundError);
    await expect(disable(editor, "editor")).rejects.toBeInstanceOf(NotFoundError);

    await enable(editor, "editor");
    expect((await list(editor, "editor")).map((habit) => habit.seriesId)).toEqual([longSeries]);
    // Days counted are the completions of the shared task, whoever made them.
    expect((await detail(editor, "editor")).stats.doneCount).toBe(HISTORY_DAYS / DONE_EVERY);

    await disable(editor, "editor");
    expect((await detail(editor, "editor")).status).toBe("ended");
    expect((await detail(owner, "owner")).status).toBe("active");
    await enable(editor, "editor");
  });

  it("lets a viewer start and end a habit, but not complete the task", async () => {
    await expect(enable(viewer, "viewer")).resolves.toMatchObject({ status: 200 });
    await expect(disable(viewer, "viewer")).resolves.toMatchObject({ status: 200 });
    expect((await detail(viewer, "viewer")).status).toBe("ended");
    await expect(
      as(viewer, "viewer", async () => {
        const { rows } = await pool.query<{ database_id: string }>("SELECT database_id FROM items WHERE id = $1", [
          seriesTaskId,
        ]);
        return owner.world.cp.updateItem({
          databaseId: rows[0]!.database_id,
          itemId: seriesTaskId,
          propertiesPatch: { status: "done" },
        });
      }),
    ).rejects.toMatchObject({ code: "space_read_only" });
  });

  it("refuses the member who switched Habits off, and no other", async () => {
    await setHabits(editor, false);
    for (const call of [
      () => enable(editor, "editor"),
      () => disable(editor, "editor"),
      () => list(editor, "editor"),
      () => detail(editor, "editor"),
    ]) {
      await expect(call()).rejects.toBeInstanceOf(ForbiddenError);
      await expect(call()).rejects.toMatchObject({ code: "app_module_disabled" });
    }
    expect(await list(owner, "owner")).toHaveLength(2);
    await setHabits(editor, true);
  });

  it("exports the owner's habits of the space and nobody else's", async () => {
    const files = new LocalFsBlobStorageWriter(exportsDir);
    const exportId = await as(owner, "owner", () =>
      withTransaction(pool, async (client) => (await requestTenantExport(client, owner.userId)).export.id),
    );
    await runInTenant(spaceId, () => handleTenantExportTask(pool, { files, mailAttachments: files }, { exportId }, {}));
    const archive = readZip(await readFile(join(exportsDir, `${spaceId}/exports/${exportId}.zip`)));
    const lines = archive.get("tables/task_habits.jsonl")?.toString("utf8").trim().split("\n") ?? [];
    expect(lines.map((line) => (JSON.parse(line) as { user_id: string }).user_id)).toEqual([
      owner.userId,
      owner.userId,
    ]);
  });

  it("deletes the habits of a member who leaves or is removed, and keeps the others'", async () => {
    expect(await habitOwners(spaceId)).toEqual([owner.userId, editor.userId, viewer.userId].sort());
    await runAsSystem("test", () => leaveSpace(pool, spaceId, viewer.userId));
    expect(await habitOwners(spaceId)).toEqual([owner.userId, editor.userId].sort());
    await runAsSystem("test", () =>
      removeSpaceMember(pool, { spaceId, actorUserId: owner.userId, memberUserId: editor.userId }),
    );
    expect(await habitOwners(spaceId)).toEqual([owner.userId]);
  });

  it("brings the owner's habits back with the same numbers and drops the others'", async () => {
    await runInTenant(spaceId, () =>
      withTransaction(pool, (client) => activateMembership(client, spaceId, editor.userId, "editor")),
    );
    await enable(editor, "editor");
    const inSpace = await historyOf(owner, "owner");
    expect(inSpace).toEqual(historyBeforeShare);

    const transfer = await endShare(pool, owner, projectId);
    await runTransferStrictly(pool, transfer.id);

    expect(await historyOf(owner, null)).toEqual(historyBeforeShare);
    expect(await habitOwners(owner.tenantId)).toEqual([owner.userId]);
    expect(await habitOwners(spaceId)).toEqual([]);
    expect(await list(editor, null)).toEqual([]);
  });
});

describe("habits of a series that several members track", () => {
  const PASSWORD = "correct horse battery staple";
  let sharedSeries: string;

  /** The stored habit of every member who tracks the series. */
  async function storedHabits() {
    const { rows } = await adminPool.query<{ user_id: string; ended_on: Date | null; epochs: number }>(
      `SELECT user_id, ended_on, jsonb_array_length(schedule_epochs) AS epochs
         FROM task_habits WHERE tenant_id = $1 AND series_id = $2 ORDER BY user_id`,
      [spaceId, sharedSeries],
    );
    return rows;
  }

  beforeAll(async () => {
    projectId = await owner.world.run(() => owner.world.newProject({ name: "Garden" }));
    ({ seriesId: sharedSeries } = await newSeries("Weed", daysAgo(10), [daysAgo(9)]));
    ({ spaceId } = await shareWithEditor(adminPool, pool, owner, projectId, editor));
    await enable(owner, "owner", sharedSeries);
    await enable(editor, "editor", sharedSeries);
  }, 300_000);

  it("deletes the habits of a member whose account is deleted, and keeps the others'", async () => {
    const leaver = await newShareOwner(adminPool, pool);
    await setHabits(leaver, true);
    await adminPool.query("UPDATE users SET password_hash = $2 WHERE id = $1", [
      leaver.userId,
      await hashPassword(PASSWORD),
    ]);
    await runInTenant(spaceId, () =>
      withTransaction(pool, (client) => activateMembership(client, spaceId, leaver.userId, "editor")),
    );
    await enable(leaver, "editor", sharedSeries);
    expect(await storedHabits()).toHaveLength(3);

    await runAsSystem("test", () =>
      deleteOwnAccount(pool, { userId: leaver.userId, tenantId: leaver.tenantId, password: PASSWORD, ip: "127.0.0.1" }),
    );
    await runAsSystem("test", () => purgeDeletedTenants(pool));

    expect((await storedHabits()).map((habit) => habit.user_id)).toEqual([owner.userId, editor.userId].sort());
  });

  it("gives every member's habit a changed schedule and ends each with the series", async () => {
    await as(editor, "editor", () =>
      withTransaction(pool, (client) =>
        replaceTaskRecurrenceRule(client, sharedSeries, {
          mode: "fixed",
          rule: { kind: "weekdays", days: ["sat", "sun"] },
        }),
      ),
    );
    expect(await storedHabits()).toMatchObject([
      { epochs: 2, ended_on: null },
      { epochs: 2, ended_on: null },
    ]);

    await as(editor, "editor", () =>
      withTransaction(pool, (client) => deactivateTaskRecurrenceSeries(client, sharedSeries)),
    );
    expect((await storedHabits()).map((habit) => habit.ended_on !== null)).toEqual([true, true]);
  });
});
