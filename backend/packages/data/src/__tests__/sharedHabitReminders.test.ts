import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { createRemindersFeedRouteHandler } from "../calendar/remindersFeedRouteHandler.js";
import { createHabitsListRouteHandler, createTaskHabitEnableRouteHandler } from "../tasks/taskHabitRoutes.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import { shareWithEditor } from "../testSupport/projectReturnFixtures.js";
import { newShareOwner, type ShareOwner } from "../testSupport/projectTransferFixtures.js";
import { startTaskSeries } from "../testSupport/taskSeriesFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// The reminder of a task that is a habit, before and after its project is shared.

const DAY = "2027-03-10";

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;
let editor: ShareOwner;
let spaceId: string;
let taskId: string;
let seriesId: string;
let beforeShare: Awaited<ReturnType<typeof remindersOf>>;

/** A request of `person`, in their own tenant or, with a `role`, as a member of the space. */
function as<T>(person: ShareOwner, role: SpaceMemberRole | null, work: () => Promise<T>): Promise<T> {
  return role === null
    ? runInTenant(person.tenantId, work)
    : runInSpace(spaceId, { userId: person.userId, role }, work);
}

const identityOf = (person: ShareOwner) => ({ user: { id: person.userId } });

const remindersOf = async (person: ShareOwner, role: SpaceMemberRole | null) =>
  (
    await as(person, role, () =>
      createRemindersFeedRouteHandler(pool)({ req: { url: `/api/calendar/reminders?from=${DAY}T00:00:00Z&hours=24` } }),
    )
  ).body;

const habitsOf = async (person: ShareOwner, role: SpaceMemberRole | null) =>
  (
    await as(person, role, () =>
      createHabitsListRouteHandler(pool)({ req: { url: "/api/habits?days=30" }, identity: identityOf(person) }),
    )
  ).body.habits.map((habit) => habit.seriesId);

const startHabit = (person: ShareOwner, role: SpaceMemberRole | null) =>
  as(person, role, () =>
    createTaskHabitEnableRouteHandler(pool)({ params: { seriesId }, identity: identityOf(person) }),
  );

const setNotifications = (person: ShareOwner, role: SpaceMemberRole, notifications: boolean) =>
  as(person, role, () =>
    owner.world.cp.setPersonalValues({ itemId: taskId, values: { notifications } }, person.userId, person.userId, {
      writerKind: "user",
    }),
  );

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  owner = await newShareOwner(adminPool, pool);
  editor = await newShareOwner(adminPool, pool);
  for (const { tenantId } of [owner, editor]) {
    await runInTenant(tenantId, () => setAppModulesForTest(pool, { habits: true }));
  }
  const { world } = owner;
  const databaseId = world.databaseId("tasks");
  const projectId = await world.run(() => world.newProject({ name: "Household" }));
  await world.run(async () => {
    const properties = { name: "Stretch", date: DAY, timeFrom: "07:00", notifications: true };
    ({ id: taskId } = await world.cp.createItem({ databaseId, properties }));
    await world.link("projects", "tasks", projectId, taskId);
    seriesId = await startTaskSeries(pool, { databaseId, itemId: taskId, mode: "fixed", rule: { kind: "days" } });
  });
  await startHabit(owner, null);
  beforeShare = await remindersOf(owner, null);
  ({ spaceId } = await shareWithEditor(adminPool, pool, owner, projectId, editor));
}, 300_000);

afterAll(async () => {
  await resetDatabase(adminPool);
  await pool?.end();
  await adminPool?.end();
});

it("reminds the owner of a habit's task after the share as before it, and a member by their own choice alone", async () => {
  expect(beforeShare).toMatchObject([{ itemId: taskId, kind: "task", title: "Stretch" }]);
  expect(await habitsOf(owner, "owner")).toEqual([seriesId]);
  expect(await remindersOf(owner, "owner")).toEqual(beforeShare);

  await startHabit(editor, "editor");
  expect(await habitsOf(editor, "editor")).toEqual([seriesId]);
  expect(await remindersOf(editor, "editor")).toEqual([]);

  await setNotifications(editor, "editor", true);
  expect(await remindersOf(editor, "editor")).toEqual(beforeShare);

  await setNotifications(owner, "owner", false);
  expect(await remindersOf(owner, "owner")).toEqual([]);
  expect(await remindersOf(editor, "editor")).toEqual(beforeShare);
});
