import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { Settings } from "luxon";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createChokePoint, type ChokePoint } from "../../chokePoint/chokePoint.js";
import { createViewTypeRegistry } from "../../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../../db/pool.js";
import { ValidationError } from "../../errors.js";
import { seedSystem } from "../../seed/seedSystem.js";
import {
  createTaskRecurrenceClearRouteHandler,
  createTaskRecurrenceSetRouteHandler,
  createTaskRecurrenceSkipRouteHandler,
} from "../taskRecurrenceRoutes.js";
import { createTaskOccurrenceMaterializeRouteHandler } from "../taskOccurrenceRoutes.js";
import { projectTaskOccurrences } from "../projectTaskOccurrences.js";
import { closeMissedOccurrence } from "../closeMissedOccurrences.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";

let admin: Pool;
let pool: Pool;
let tenant: string;
let cp: ChokePoint;
let tasksId: string;
const identity = { user: { id: randomUUID() } };

const seriesRow = z.object({ item_id: z.string(), anchor_date: z.string(), rule: z.unknown(), active: z.boolean() });
const itemRow = z.object({ id: z.string(), properties: z.record(z.string(), z.unknown()) });

function put(id: string, body: unknown) {
  return runInTenant(tenant, () => createTaskRecurrenceSetRouteHandler(pool)({ params: { id }, body, identity }));
}

function skip(id: string) {
  return runInTenant(tenant, () =>
    createTaskRecurrenceSkipRouteHandler(pool)({ params: { id }, body: undefined, identity }),
  );
}

async function task(properties: Record<string, unknown>): Promise<string> {
  return (
    await runInTenant(tenant, () => cp.createItem({ databaseId: tasksId, properties: { name: "Task", ...properties } }))
  ).id;
}

async function series(): Promise<z.infer<typeof seriesRow>> {
  return runInTenant(tenant, async () => {
    const { rows } = await pool.query<Record<string, unknown>>(
      "SELECT item_id, anchor_date::text, rule, active FROM task_recurrence",
    );
    if (rows.length !== 1) throw new Error(`Expected one series, got ${rows.length}`);
    return seriesRow.parse(rows[0]);
  });
}

/** The tenant's tasks, ordered by their date. */
async function tasks(): Promise<Array<z.infer<typeof itemRow>>> {
  return runInTenant(tenant, async () => {
    const { rows } = await pool.query<Record<string, unknown>>(
      `SELECT id, properties FROM items WHERE database_id = $1 AND deleted_at IS NULL ORDER BY properties->>'date', id`,
      [tasksId],
    );
    return rows.map((row) => itemRow.parse(row));
  });
}

/** Completes the series' current occurrence on `today`. */
async function completeCurrent(today: string): Promise<void> {
  const { item_id } = await series();
  const previousNow = Settings.now;
  Settings.now = () => Date.parse(`${today}T12:00:00Z`);
  try {
    await runInTenant(tenant, () =>
      cp.updateItem({ databaseId: tasksId, itemId: item_id, propertiesPatch: { status: "done" } }),
    );
  } finally {
    Settings.now = previousNow;
  }
}

async function failure(write: Promise<unknown>): Promise<unknown> {
  return write.then(
    () => {
      throw new Error("Expected the write to fail");
    },
    (thrown: unknown) => thrown,
  );
}

/** A user's write unless `system` is set. */
function update(itemId: string, propertiesPatch: Record<string, unknown>, system = false) {
  const userId = identity.user.id;
  return runInTenant(tenant, () =>
    system
      ? cp.updateItem({ databaseId: tasksId, itemId, propertiesPatch })
      : cp.updateItem({ databaseId: tasksId, itemId, propertiesPatch }, userId, userId, { writerKind: "user" }),
  );
}

function materialize(seriesId: string, date: string, body: unknown) {
  return runInTenant(tenant, () =>
    createTaskOccurrenceMaterializeRouteHandler(pool)({ params: { seriesId, date }, body, identity }),
  );
}

/** The series' projected days in `[from, to]`, each with whether it is virtual. */
async function projected(from: string, to: string, today = from): Promise<string[]> {
  const entries = await runInTenant(tenant, () =>
    pool.connect().then(async (client) => {
      try {
        return await projectTaskOccurrences(client, { from, to, today });
      } finally {
        client.release();
      }
    }),
  );
  return entries.map((entry) => `${entry.occurrenceDate}${entry.virtual ? "" : "*"}`);
}

async function seriesId(): Promise<string> {
  const current = (await tasks()).find((row) => row.properties.status === "notDone");
  const id = current?.properties.seriesId;
  if (typeof id !== "string") throw new Error("No open occurrence of a series");
  return id;
}

/** Each task as `occurrenceDate/date:status`. */
async function occurrences(): Promise<string[]> {
  return (await tasks()).map(
    (row) => `${String(row.properties.occurrenceDate)}/${String(row.properties.date)}:${String(row.properties.status)}`,
  );
}

async function setAnchor(date: string): Promise<void> {
  await runInTenant(tenant, async () => {
    await admin.query(
      `UPDATE items SET properties = properties || jsonb_build_object('date', $1::text, 'occurrenceDate', $1::text)
       WHERE database_id = $2`,
      [date, tasksId],
    );
    await admin.query("UPDATE task_recurrence SET anchor_date = $1::date", [date]);
  });
}

describe("moved, skipped and closed-ahead occurrences of a task series", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data");
  });

  beforeEach(async () => {
    await resetDatabase(admin);
    tenant = await createTestTenant(admin);
    await runInTenant(tenant, () => seedSystem(pool, createViewTypeRegistry()));
    cp = createChokePoint(pool);
    tasksId = await runInTenant(tenant, async () => {
      const { rows } = await pool.query<{ id: string }>(
        "SELECT id FROM databases WHERE system AND owner_module_id = 'tasks'",
      );
      if (!rows[0]) throw new Error("Tasks not seeded");
      return rows[0].id;
    });
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.end();
  });

  it.each([
    ["weekdays Monday to Friday", { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] }, "2026-12-07"],
    ["the 15th of each month", { kind: "monthDates", dates: [15] }, "2026-12-15"],
    ["the last Friday of a month", { kind: "nthWeekday", n: -1, weekday: "fri" }, "2026-12-25"],
    ["every 24 December", { kind: "yearDates", month: 12, day: 24 }, "2026-12-24"],
    ["the fourth Thursday of November", { kind: "yearNthWeekday", month: 11, n: 4, weekday: "thu" }, "2027-11-25"],
  ])("moves a Saturday task to the first day of %s", async (_label, rule, first) => {
    const id = await task({ date: "2026-12-05" });
    const response = await put(id, { mode: "fixed", rule });
    expect(response.item.properties).toMatchObject({ date: first, occurrenceDate: first });
    expect(await series()).toMatchObject({ anchor_date: first });
  });

  it("keeps a task already on one of the rule's days", async () => {
    const id = await task({ date: "2026-12-05" });
    const response = await put(id, { mode: "fixed", rule: { kind: "weekdays", days: ["sat"] } });
    expect(response.item.properties).toMatchObject({ date: "2026-12-05", occurrenceDate: "2026-12-05" });
  });

  it("starts again without the dates the series skipped before", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { preset: "weekly" });
    await skip(id);
    await runInTenant(tenant, () =>
      createTaskRecurrenceClearRouteHandler(pool)({ params: { id }, body: undefined, req: {}, identity }),
    );
    const skipped = async () => (await admin.query("SELECT skipped_dates::text[] AS dates FROM task_recurrence")).rows;
    expect(await skipped()).toEqual([{ dates: ["2026-12-05"] }]);
    await put(id, { preset: "daily" });
    expect(await skipped()).toEqual([{ dates: [] }]);
  });

  it("projects no virtual occurrence on a skipped date", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { preset: "weekly" });
    await skip(id);
    expect(await projected("2026-12-05", "2026-12-19")).toEqual(["2026-12-12*", "2026-12-19"]);
  });

  it("refuses to store an occurrence on a skipped date", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { preset: "weekly" });
    await skip(id);
    const thrown = await failure(materialize(await seriesId(), "2026-12-05", { status: "done" }));
    expect(thrown).toBeInstanceOf(ValidationError);
    expect(thrown).toMatchObject({ details: { field: "occurrenceDate" } });
  });

  it("shows no virtual occurrence on the rule dates a moved occurrence passed", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { preset: "weekly" });
    await update(id, { date: "2026-12-14" });
    expect(await projected("2026-12-05", "2026-12-26")).toEqual(["2026-12-05*", "2026-12-19", "2026-12-26"]);
  });

  it.each([
    ["starts after its occurrence date", "2026-12-19", "2026-12-26", ["2026-12-12*", "2026-12-26"]],
    ["holds only the day it was moved to", "2026-12-21", "2026-12-21", ["2026-12-12*"]],
  ])("returns an occurrence moved past the next rule date in a range that %s", async (_label, from, to, expected) => {
    const id = await task({ date: "2026-12-12" });
    await put(id, { preset: "weekly" });
    await update(id, { date: "2026-12-21" });
    expect(await projected(from, to)).toEqual(expected);
  });

  it("advances an occurrence moved later from the day it was moved to, and records the dates it passed", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { preset: "weekly" });
    await update(id, { date: "2026-12-14" });
    await completeCurrent("2026-12-05");
    expect(await occurrences()).toEqual(["2026-12-05/2026-12-14:done", "2026-12-19/2026-12-19:notDone"]);
    expect(await projected("2026-12-05", "2026-12-26")).toEqual(["2026-12-05*", "2026-12-19*", "2026-12-26"]);
  });

  it("advances an occurrence moved earlier from its own occurrence date", async () => {
    const id = await task({ date: "2026-12-12" });
    await put(id, { preset: "weekly" });
    await update(id, { date: "2026-12-10" });
    await completeCurrent("2026-12-10");
    expect(await occurrences()).toEqual(["2026-12-12/2026-12-10:done", "2026-12-19/2026-12-19:notDone"]);
  });

  it("skips an occurrence moved later to the rule's first date after the day it was moved to", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { preset: "weekly" });
    await update(id, { date: "2026-12-14" });
    const response = await skip(id);
    expect(response.item.properties).toMatchObject({ date: "2026-12-19", occurrenceDate: "2026-12-19" });
    expect(await projected("2026-12-05", "2026-12-26")).toEqual(["2026-12-19*", "2026-12-26"]);
  });

  it("passes over a later occurrence already completed in the calendar when the current one is completed", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { preset: "weekly" });
    await materialize(await seriesId(), "2026-12-12", { status: "done" });
    await completeCurrent("2026-12-05");
    expect(await occurrences()).toEqual([
      "2026-12-05/2026-12-05:done",
      "2026-12-12/2026-12-12:done",
      "2026-12-19/2026-12-19:notDone",
    ]);
    expect((await series()).item_id).toBe((await tasks())[2]!.id);
  });

  it("skips past a later occurrence already completed in the calendar", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { preset: "weekly" });
    await materialize(await seriesId(), "2026-12-12", { status: "wontDo" });
    const response = await skip(id);
    expect(response.item.properties).toMatchObject({ date: "2026-12-19", occurrenceDate: "2026-12-19" });
  });

  it("makes a later open occurrence stored in the calendar the current one instead of creating another", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { preset: "weekly" });
    const stored = await materialize(await seriesId(), "2026-12-12", {});
    await completeCurrent("2026-12-05");
    expect(await occurrences()).toEqual(["2026-12-05/2026-12-05:done", "2026-12-12/2026-12-12:notDone"]);
    expect((await series()).item_id).toBe(stored.item.id);
  });

  it("stores an occurrence completed in the calendar with the series' rule, so it reads as repeating", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { preset: "weekly" });
    const stored = await materialize(await seriesId(), "2026-12-12", { status: "done" });
    expect(stored.item.properties.recurrence).toEqual({
      preset: "weekly",
      mode: "fixed",
      rule: { kind: "weekdays", days: ["sat"] },
    });
  });

  it("skips a later open occurrence stored in the calendar without making it the current one", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { preset: "weekly" });
    const stored = await materialize(await seriesId(), "2026-12-12", {});
    const response = await skip(stored.item.id);
    expect(response.item.properties).toMatchObject({ date: "2026-12-19", occurrenceDate: "2026-12-19" });
    expect((await series()).item_id).toBe(id);
    expect(await projected("2026-12-05", "2026-12-26")).toEqual(["2026-12-05*", "2026-12-19*", "2026-12-26"]);
  });

  it("projects a floating series from its current occurrence, with what its count leaves", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { mode: "floating", rule: { unit: "days", n: 3, count: 3 } });
    await completeCurrent("2026-12-06");
    expect(await occurrences()).toEqual(["2026-12-05/2026-12-05:done", "2026-12-09/2026-12-09:notDone"]);
    expect(await projected("2026-12-05", "2026-12-31")).toEqual(["2026-12-05*", "2026-12-09*", "2026-12-12"]);
  });

  it("follows a missed floating occurrence with one due today, not on a day already past", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { mode: "floating", rule: { unit: "days", n: 2 } });
    await setAnchor("2026-12-02");
    await runInTenant(tenant, async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await closeMissedOccurrence(client, tasksId, id, "2026-12-05");
        await client.query("COMMIT");
      } finally {
        client.release();
      }
    });
    expect(await occurrences()).toEqual(["2026-12-02/2026-12-02:missed", "2026-12-05/2026-12-05:notDone"]);
  });

  it("follows a missed fixed occurrence with the latest rule date on or before today", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { mode: "fixed", rule: { kind: "days", interval: 4 } });
    await setAnchor("2026-12-01");
    await runInTenant(tenant, async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await closeMissedOccurrence(client, tasksId, id, "2026-12-07");
        await client.query("COMMIT");
      } finally {
        client.release();
      }
    });
    expect(await occurrences()).toEqual(["2026-12-01/2026-12-01:missed", "2026-12-05/2026-12-05:notDone"]);
  });

  describe("with a date ahead that the series skips", () => {
    let id: string;

    beforeEach(async () => {
      id = await task({ date: "2026-12-05" });
      await put(id, { preset: "daily" });
      await skipAhead("2026-12-06");
    });

    async function skipAhead(date: string): Promise<void> {
      const { rowCount } = await admin.query("UPDATE task_recurrence SET skipped_dates = ARRAY[$1::date]", [date]);
      expect(rowCount).toBe(1);
    }

    function closeOn(today: string): Promise<void> {
      return runInTenant(tenant, () =>
        withTransaction(pool, (client) => closeMissedOccurrence(client, tasksId, id, today)),
      );
    }

    it("completes to the date after it", async () => {
      await completeCurrent("2026-12-05");
      expect(await occurrences()).toEqual(["2026-12-05/2026-12-05:done", "2026-12-07/2026-12-07:notDone"]);
    });

    it("moves a skipped occurrence to the date after it", async () => {
      await skip(id);
      expect(await occurrences()).toEqual(["2026-12-07/2026-12-07:notDone"]);
    });

    it("leaves the open occurrence until a date it does not skip is due", async () => {
      await closeOn("2026-12-06");
      expect(await occurrences()).toEqual(["2026-12-05/2026-12-05:notDone"]);
      await closeOn("2026-12-07");
      expect(await occurrences()).toEqual(["2026-12-05/2026-12-05:missed", "2026-12-07/2026-12-07:notDone"]);
    });

    it("follows a missed occurrence with the last date before the skipped ones", async () => {
      await skipAhead("2026-12-08");
      await closeOn("2026-12-08");
      expect(await occurrences()).toEqual(["2026-12-05/2026-12-05:missed", "2026-12-07/2026-12-07:notDone"]);
    });

    it("leaves the open occurrence when the date before the skipped one is done", async () => {
      await skipAhead("2026-12-07");
      await materialize(await seriesId(), "2026-12-06", { status: "done" });
      await closeOn("2026-12-07");
      expect(await occurrences()).toEqual(["2026-12-05/2026-12-05:notDone", "2026-12-06/2026-12-06:done"]);
    });

    it("stores no floating occurrence on it", async () => {
      await runInTenant(tenant, () =>
        admin.query(`UPDATE task_recurrence SET mode = 'floating', rule = '{"unit":"days","n":1}'::jsonb`),
      );
      await closeOn("2026-12-06");
      expect(await occurrences()).toEqual(["2026-12-05/2026-12-05:notDone"]);
      await completeCurrent("2026-12-05");
      expect(await occurrences()).toEqual(["2026-12-05/2026-12-05:done", "2026-12-07/2026-12-07:notDone"]);
    });
  });

  it("carries a new name and time of the current occurrence to the series and its next occurrence", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { preset: "daily" });
    await update(id, { name: "Renamed", timeFrom: "09:30" });
    expect((await projected("2026-12-06", "2026-12-06"))[0]).toBe("2026-12-06");
    const virtual = await runInTenant(tenant, () =>
      pool.connect().then(async (client) => {
        try {
          return await projectTaskOccurrences(client, { from: "2026-12-06", to: "2026-12-06", today: "2026-12-05" });
        } finally {
          client.release();
        }
      }),
    );
    expect(virtual[0]).toMatchObject({ virtual: true, properties: { name: "Renamed", timeFrom: "09:30" } });
    await completeCurrent("2026-12-05");
    expect((await tasks())[1]!.properties).toMatchObject({ name: "Renamed", timeFrom: "09:30", status: "notDone" });
  });

  it("leaves the series alone when the system writes the current occurrence's name", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { preset: "daily" });
    await update(id, { name: "System name" }, true);
    await completeCurrent("2026-12-05");
    expect((await tasks())[1]!.properties).toMatchObject({ name: "Task" });
  });

  it("leaves the series alone when an occurrence other than the current one is renamed", async () => {
    const id = await task({ date: "2026-12-05" });
    await put(id, { preset: "daily" });
    await completeCurrent("2026-12-05");
    await update(id, { name: "Only this day" });
    expect((await tasks())[1]!.properties).toMatchObject({ name: "Task" });
    await completeCurrent("2026-12-06");
    expect((await tasks())[2]!.properties).toMatchObject({ name: "Task" });
  });
});
