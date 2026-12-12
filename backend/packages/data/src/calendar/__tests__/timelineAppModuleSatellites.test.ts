import "../../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runInTenant } from "@alldots/shared";
import { createChokePoint, type ChokePoint } from "../../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { createViewTypeRegistry } from "../../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../../db/pool.js";
import { seedSystem } from "../../seed/seedSystem.js";
import { EVENTS_MODULE_ID, PROJECTS_MODULE_ID, TASKS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { setAppModulesForTest } from "../../testSupport/appModuleFixtures.js";
import { createSeriesOccurrence, startTaskSeries } from "../../testSupport/taskSeriesFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import type { TaskRecurrenceRule } from "../../tasks/taskRecurrenceRule.js";
import { readCalendarTimeline } from "../timelineRead.js";

// The Books system project is a satellite while `books` is off: it exists only for that app module and is hidden with
// it. An Event or a Task that links to it kept the edge, and the calendar timeline, which every reader of the calendar
// shares (the person, the agent tool and `/mcp`), must leave it out as if the edge did not exist.

const daily: TaskRecurrenceRule = { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] };
const DAY = "2026-10-16";
const RANGE = { from: DAY, to: "2026-10-18" } as const;
// A second daily series, clear of RANGE so the entries of the first test keep their count: it starts at a Home-linked
// Task, and the occurrence stored after it, edited last, links to Books.
const WALK_DAY = "2026-11-02";
const WALK_RANGE = { from: WALK_DAY, to: "2026-11-04" } as const;

let admin: Pool;
let pool: Pool;
let cp: ChokePoint;
let tenantId: string;

interface World {
  booksProjectId: string;
  homeProjectId: string;
  eventId: string;
  taskId: string;
  seriesFirstId: string;
  walkSeriesId: string;
  walkFirstId: string;
  walkLatestId: string;
}

let world: World;

const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(tenantId, fn);

async function databaseId(moduleId: string): Promise<string> {
  const database = await inTenant(() => withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId)));
  if (!database) throw new Error(`No ${moduleId} database`);
  return database.id;
}

async function relate(sourceDatabaseId: string, key: string, sourceId: string, targetId: string): Promise<void> {
  const property = (await inTenant(() => cp.listProperties(sourceDatabaseId))).find((entry) => entry.key === key);
  if (!property) throw new Error(`No ${key} property`);
  await inTenant(() =>
    cp.createRelation({ relationPropertyId: property.id, callerItemId: sourceId, targetItemId: targetId }),
  );
}

/** What each Event, Task and occurrence of the range says about its project, whatever the entry. */
async function shownProjects(range: { from: string; to: string } = RANGE): Promise<{ id: string; project: unknown }[]> {
  const timeline = await inTenant(() =>
    withTransaction(pool, (client) => readCalendarTimeline(client, { ...range, shape: "full" })),
  );
  return timeline.items.flatMap((entry) =>
    entry.kind === "event" || entry.kind === "task" ? [{ id: entry.id, project: entry.project }] : [],
  );
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${DAY}T08:00:00.000Z`));
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  cp = createChokePoint(pool);
  tenantId = await createTestTenant(admin);
  await runInTenant(tenantId, () => seedSystem(pool, createViewTypeRegistry()));

  const books = await inTenant(() => cp.listDatabases()).then((databases) =>
    databases.find((database) => database.ownerModuleId === "books"),
  );
  if (!books?.ownerProjectItemId) throw new Error("Books owns no system project");
  const [eventsId, tasksId, projectsId] = await Promise.all([
    databaseId(EVENTS_MODULE_ID),
    databaseId(TASKS_MODULE_ID),
    databaseId(PROJECTS_MODULE_ID),
  ]);
  const create = (database: string, properties: Record<string, unknown>) =>
    inTenant(() => cp.createItem({ databaseId: database, properties }));

  const home = await create(projectsId, { name: "Home", color: "#34C759" });
  const event = await create(eventsId, { name: "Books meeting", date: DAY, timeFrom: "09:00", timeTo: "10:00" });
  const task = await create(tasksId, { name: "Read a chapter", date: DAY, timeFrom: "11:00", timeTo: "11:30" });
  const first = await create(tasksId, { name: "Stretch", date: DAY, timeFrom: "07:00", timeTo: "07:15" });
  await inTenant(() => startTaskSeries(pool, { databaseId: tasksId, itemId: first.id, mode: "fixed", rule: daily }));
  await relate(eventsId, "project", event.id, books.ownerProjectItemId);
  await relate(tasksId, "project", task.id, books.ownerProjectItemId);
  await relate(tasksId, "project", first.id, books.ownerProjectItemId);
  // A project that stays visible, so the answer tells a hidden project from a project that no entry has.
  const withHome = await create(tasksId, { name: "Tidy up", date: DAY, timeFrom: "12:00", timeTo: "12:30" });
  await relate(tasksId, "project", withHome.id, home.id);

  const walkFirst = await create(tasksId, { name: "Walk", date: WALK_DAY, timeFrom: "07:30", timeTo: "07:45" });
  const walkSeriesId = await inTenant(() =>
    startTaskSeries(pool, { databaseId: tasksId, itemId: walkFirst.id, mode: "fixed", rule: daily }),
  );
  await relate(tasksId, "project", walkFirst.id, home.id);
  const walkLatestId = await inTenant(() =>
    createSeriesOccurrence(pool, {
      databaseId: tasksId,
      seriesId: walkSeriesId,
      occurrenceDate: "2026-11-03",
      status: "notDone",
    }),
  );
  await relate(tasksId, "project", walkLatestId, books.ownerProjectItemId);

  world = {
    booksProjectId: books.ownerProjectItemId,
    homeProjectId: home.id,
    eventId: event.id,
    taskId: task.id,
    seriesFirstId: first.id,
    walkSeriesId,
    walkFirstId: walkFirst.id,
    walkLatestId,
  };
}, 120_000);

beforeEach(async () => {
  await inTenant(() => setAppModulesForTest(pool, { books: false }));
});

afterEach(async () => {
  await inTenant(() => setAppModulesForTest(pool, { books: false }));
});

afterAll(async () => {
  vi.useRealTimers();
  await pool?.end();
  await admin?.end();
});

describe("the calendar timeline and the system project of a disabled app module", () => {
  it("shows no project on an Event, a Task, a stored occurrence or a virtual one while books is off", async () => {
    const shown = await shownProjects();

    const projects = Object.fromEntries(shown.map(({ id, project }) => [id, project]));
    expect(projects[world.eventId]).toBeNull();
    expect(projects[world.taskId]).toBeNull();
    expect(projects[world.seriesFirstId]).toBeNull();
    expect(shown.filter(({ id }) => id.includes("@")).map(({ project }) => project)).toEqual([null, null]);
    expect(JSON.stringify(shown)).not.toContain(world.booksProjectId);
    expect(shown.filter(({ project }) => project !== null).map(({ project }) => project)).toEqual([
      { id: world.homeProjectId, name: "Home", color: "#34C759" },
    ]);
  });

  it("shows the Books project on the same entries once books is on", async () => {
    await inTenant(() => setAppModulesForTest(pool, { books: true }));

    const shown = await shownProjects();

    const withBooks = shown.filter(({ project }) => (project as { id?: string } | null)?.id === world.booksProjectId);
    expect(withBooks.map(({ id }) => id).sort()).toEqual(
      [
        world.eventId,
        world.taskId,
        world.seriesFirstId,
        ...shown.filter(({ id }) => id.includes("@")).map(({ id }) => id),
      ].sort(),
    );
  });
});

describe("the project a series shows when its latest-edited occurrence links to the system project of a disabled app module", () => {
  /** The three entries of the Walk series in the range, in the order of the timeline; the first series runs on too. */
  async function walkProjects(): Promise<{ id: string; project: unknown }[]> {
    const ids = [world.walkFirstId, world.walkLatestId, `${world.walkSeriesId}@2026-11-04`];
    const walk = (await shownProjects(WALK_RANGE)).filter(({ id }) => ids.includes(id));
    expect(walk.map(({ id }) => id).sort()).toEqual([...ids].sort());
    return walk;
  }

  it("shows the project of the latest-edited occurrence that has a visible one on every occurrence, as if the Books edge did not exist", async () => {
    const walk = await walkProjects();

    expect(walk.map(({ project }) => project)).toEqual(
      Array(3).fill({ id: world.homeProjectId, name: "Home", color: "#34C759" }),
    );
    expect(JSON.stringify(await shownProjects(WALK_RANGE))).not.toContain(world.booksProjectId);
  });

  it("shows the project of the latest-edited occurrence on every occurrence once books is on", async () => {
    await inTenant(() => setAppModulesForTest(pool, { books: true }));

    const walk = await walkProjects();

    expect(walk.map(({ project }) => (project as { id?: string } | null)?.id)).toEqual(
      Array(3).fill(world.booksProjectId),
    );
  });
});
