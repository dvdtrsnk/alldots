import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { Settings } from "luxon";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createChokePoint, type ChokePoint } from "../../chokePoint/chokePoint.js";
import { createViewTypeRegistry } from "../../chokePoint/viewTypeRegistry.js";
import { ConflictError, NotFoundError, ValidationError } from "../../errors.js";
import { seedSystem } from "../../seed/seedSystem.js";
import { createTaskRecurrenceSetRouteHandler, createTaskRecurrenceSkipRouteHandler } from "../taskRecurrenceRoutes.js";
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

describe("task rules that start on their own days, end, and skip", () => {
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

  it("moves a Saturday task to the first weekday of a rule that skips weekends", async () => {
    const id = await task({ date: "2026-12-05" });
    const response = await put(id, { mode: "fixed", rule: { kind: "days", interval: 4, skipWeekends: true } });
    expect(response.item.properties).toMatchObject({ date: "2026-12-09", occurrenceDate: "2026-12-09" });
    expect(await series()).toMatchObject({ anchor_date: "2026-12-09", active: true });
  });

  it("moves a task to the first listed date on or after it, and refuses a list wholly before it", async () => {
    const id = await task({ date: "2026-12-05" });
    const response = await put(id, { mode: "fixed", rule: { kind: "dates", dates: ["2026-12-24", "2026-12-10"] } });
    expect(response.item.properties).toMatchObject({
      date: "2026-12-10",
      recurrence: { rule: { kind: "dates", dates: ["2026-12-10", "2026-12-24"] } },
    });
    const other = await task({ date: "2026-12-05" });
    const error = await failure(put(other, { mode: "fixed", rule: { kind: "dates", dates: ["2026-12-01"] } }));
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).details).toEqual({ field: "rule" });
  });

  it("keeps the date of a task already on the rule's own day", async () => {
    const id = await task({ date: "2026-12-07" });
    const response = await put(id, { mode: "fixed", rule: { kind: "days", skipWeekends: true } });
    expect(response.item.properties).toMatchObject({ date: "2026-12-07", occurrenceDate: "2026-12-07" });
  });

  it("creates no instance after the last counted occurrence of a fixed rule", async () => {
    const id = await task({ date: "2026-12-07" });
    await put(id, { mode: "fixed", rule: { kind: "days", count: 2 } });
    await completeCurrent("2026-12-07");
    expect((await tasks()).map((row) => row.properties.date)).toEqual(["2026-12-07", "2026-12-08"]);
    await completeCurrent("2026-12-08");
    const rows = await tasks();
    expect(rows.map((row) => [row.properties.date, row.properties.status])).toEqual([
      ["2026-12-07", "done"],
      ["2026-12-08", "done"],
    ]);
  });

  it("creates no instance past the until date", async () => {
    const id = await task({ date: "2026-12-07" });
    await put(id, { mode: "fixed", rule: { kind: "weekdays", days: ["mon"], until: "2026-12-13" } });
    await completeCurrent("2026-12-07");
    expect(await tasks()).toHaveLength(1);
  });

  it("stops a floating rule once its stored occurrences reach the count", async () => {
    const id = await task({ date: "2026-12-07" });
    await put(id, { mode: "floating", rule: { unit: "days", n: 3, count: 2 } });
    await completeCurrent("2026-12-07");
    expect((await tasks()).map((row) => row.properties.date)).toEqual(["2026-12-07", "2026-12-10"]);
    await completeCurrent("2026-12-10");
    expect(await tasks()).toHaveLength(2);
  });

  it("skips the current occurrence to the next date without a record of the skipped one", async () => {
    const id = await task({ date: "2026-12-07" });
    const created = await put(id, { mode: "fixed", rule: { kind: "weekdays", days: ["mon", "thu"] } });
    const response = await skip(id);
    expect(response.status).toBe(200);
    expect(response.item.id).toBe(id);
    expect(response.item.properties).toMatchObject({
      date: "2026-12-10",
      occurrenceDate: "2026-12-10",
      status: "notDone",
      seriesId: created.item.properties.seriesId,
    });
    expect(await tasks()).toHaveLength(1);
    expect(await series()).toMatchObject({ item_id: id, anchor_date: "2026-12-07" });
  });

  it("skips once for a repeat with the same Idempotency-Key and answers the first skip again", async () => {
    const id = await task({ date: "2026-12-07" });
    await put(id, { mode: "fixed", rule: { kind: "weekdays", days: ["mon", "thu"] } });
    const keyedSkip = (key: string) =>
      runInTenant(tenant, () =>
        createTaskRecurrenceSkipRouteHandler(pool)({
          params: { id },
          body: undefined,
          identity,
          req: { headers: { "idempotency-key": key } },
        }),
      );

    const first = await keyedSkip("skip-1");
    const repeat = await keyedSkip("skip-1");

    expect(first.item.properties).toMatchObject({ date: "2026-12-10", occurrenceDate: "2026-12-10" });
    expect(repeat).toEqual(first);
    expect(await tasks()).toEqual([
      expect.objectContaining({ id, properties: expect.objectContaining({ date: "2026-12-10" }) }),
    ]);

    const unkeyed = await skip(id);
    expect(unkeyed.item.properties).toMatchObject({ date: "2026-12-14" });
  });

  it("skips a floating occurrence by its own step", async () => {
    const id = await task({ date: "2026-12-07" });
    await put(id, { mode: "floating", rule: { unit: "weeks", n: 2 } });
    expect((await skip(id)).item.properties).toMatchObject({ date: "2026-12-21", occurrenceDate: "2026-12-21" });
  });

  it("refuses to skip the last occurrence on occurrenceDate and leaves it as it was", async () => {
    const id = await task({ date: "2026-12-07" });
    await put(id, { mode: "fixed", rule: { kind: "dates", dates: ["2026-12-07"] } });
    const error = await failure(skip(id));
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).details).toEqual({ field: "occurrenceDate" });
    expect((await tasks())[0]?.properties).toMatchObject({ date: "2026-12-07", status: "notDone" });
  });

  it("refuses to skip a task without a series, a closed occurrence and a past one on their fields", async () => {
    const plain = await task({ date: "2026-12-07" });
    const plainError = await failure(skip(plain));
    expect(plainError).toBeInstanceOf(ValidationError);
    expect((plainError as ValidationError).details).toEqual({ field: "id" });

    const id = await task({ date: "2026-12-07" });
    await put(id, { mode: "fixed", rule: { kind: "days" } });
    await completeCurrent("2026-12-07");
    const closedError = await failure(skip(id));
    expect(closedError).toBeInstanceOf(ValidationError);
    expect((closedError as ValidationError).details).toEqual({ field: "status" });

    const { item_id } = await series();
    await runInTenant(tenant, () =>
      cp.updateItem({ databaseId: tasksId, itemId: item_id, propertiesPatch: { status: "wontDo" } }),
    );
    const current = (await series()).item_id;
    await runInTenant(tenant, () =>
      pool.query(`UPDATE items SET properties = properties || '{"status":"done"}'::jsonb WHERE id = $1`, [current]),
    );
    const statusError = await failure(skip(current));
    expect(statusError).toBeInstanceOf(ValidationError);
    expect((statusError as ValidationError).details).toEqual({ field: "status" });
  });

  it("answers a missing task with not found", async () => {
    await expect(skip(randomUUID())).rejects.toBeInstanceOf(NotFoundError);
  });

  it("refuses with a conflict when the next date already has a stored occurrence", async () => {
    const id = await task({ date: "2026-12-07" });
    const created = await put(id, { mode: "fixed", rule: { kind: "days" } });
    const other = await task({ date: "2026-12-08" });
    await runInTenant(tenant, () =>
      pool.query(
        `UPDATE items SET properties = properties || jsonb_build_object('seriesId', $2::text, 'occurrenceDate', '2026-12-08')
         WHERE id = $1`,
        [other, created.item.properties.seriesId],
      ),
    );
    await expect(skip(id)).rejects.toBeInstanceOf(ConflictError);
  });
});
