import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { runInSpace, runInTenant } from "@alldots/shared";
import { createCalendarTimelineRouteHandler } from "../calendar/timelineRouteHandler.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { endShare, shareWithEditor, type SharedProject } from "../testSupport/projectReturnFixtures.js";
import { newShareOwner, runTransferStrictly, type ShareOwner } from "../testSupport/projectTransferFixtures.js";
import { startTaskSeries } from "../testSupport/taskSeriesFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// The tasks of a project that is shared are its owner's, so the owner's days stay and the others' stay empty of them.

pinServerDay("2026-12-01");

const RANGE = "from=2026-11-20&to=2026-12-10";

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;
let project: string;
let tasks: string[];
let notified: number;

async function dayOf(run: <T>(fn: () => Promise<T>) => Promise<T>): Promise<string[]> {
  const { body } = await run(() =>
    createCalendarTimelineRouteHandler(pool)({ req: { url: `/api/calendar/timeline?${RANGE}` } }),
  );
  const entry = z.looseObject({ id: z.string(), kind: z.string(), date: z.string().optional() });
  const { items } = z.object({ items: z.array(entry) }).parse(body);
  // Sleep, birthdays and holidays are the person's own and no part of the project.
  return items
    .filter((shown) => shown.kind === "task" || shown.kind === "trace")
    .map((shown) => `${shown.id} ${shown.date}`)
    .sort();
}

const ownDay = () => dayOf((fn) => runInTenant(owner.tenantId, fn, owner.userId));

const spaceDay = (shared: SharedProject, userId: string, role: "owner" | "editor") =>
  dayOf((fn) => runInSpace(shared.spaceId, { userId, role }, fn));

async function assigneesOfAll(): Promise<unknown[]> {
  const { rows } = await adminPool.query<{ assignees: unknown }>(
    "SELECT properties -> 'assignees' AS assignees FROM items WHERE id = ANY($1::uuid[]) ORDER BY id",
    [tasks],
  );
  return rows.map((row) => row.assignees);
}

async function notifications(): Promise<number> {
  const { rows } = await adminPool.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM notifications WHERE kind = 'task_assigned'",
  );
  return z.number().parse(rows[0]?.n);
}

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  owner = await newShareOwner(adminPool, pool);
  const { world } = owner;
  project = await world.newProject({ name: "Garden" });
  const sub = await world.newProject({ name: "Beds" });
  await world.setParent(sub, project);
  const open = await world.newLinkedItem("tasks", "project", project, { name: "Dig", date: "2026-12-02" });
  const finished = await world.newLinkedItem("tasks", "project", project, {
    name: "Plan",
    date: "2026-11-25",
    status: "done",
    completedOn: "2026-11-25",
  });
  const subtask = await world.newLinkedItem("tasks", "parent", open, { name: "Sharpen", date: "2026-12-03" });
  const repeating = await world.newLinkedItem("tasks", "project", sub, { name: "Water", date: "2026-12-01" });
  await world.run(() =>
    startTaskSeries(pool, {
      databaseId: world.databaseId("tasks"),
      itemId: repeating,
      mode: "fixed",
      rule: { kind: "days", interval: 2 },
    }),
  );
  tasks = [open, finished, subtask, repeating];
  notified = await notifications();
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

describe("a project that is shared, ended and shared again", () => {
  it.each(["the first sharing", "the sharing after the end"])(
    "assigns every task to the owner alone at %s and leaves it out of the invited member's days",
    async () => {
      const before = await ownDay();
      expect(before.length).toBeGreaterThan(tasks.length);
      expect(await assigneesOfAll()).toEqual(tasks.map(() => null));

      const shared = await shareWithEditor(adminPool, pool, owner, project);

      expect(await assigneesOfAll()).toEqual(tasks.map(() => [owner.userId]));
      expect(await notifications()).toBe(notified);
      expect(await spaceDay(shared, owner.userId, "owner")).toEqual(before);
      expect(await spaceDay(shared, shared.editor.userId, "editor")).toEqual([]);

      const end = await endShare(pool, owner, project);
      await runTransferStrictly(pool, end.id);

      expect(await assigneesOfAll()).toEqual(tasks.map(() => null));
      expect(await ownDay()).toEqual(before);
    },
  );
});
