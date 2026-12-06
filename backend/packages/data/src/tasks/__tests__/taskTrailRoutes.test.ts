import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { createChokePoint, type ChokePoint } from "../../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { createViewTypeRegistry } from "../../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../../db/pool.js";
import { seedSystem } from "../../seed/seedSystem.js";
import { EVENTS_MODULE_ID, TASKS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { createTaskDayTimeRouteHandler } from "../taskDayTimeRouteHandler.js";
import { createTaskHostEventPutRouteHandler } from "../taskHostEventRouteHandlers.js";
import { readTrail, timeForDay } from "../taskTrail.js";

const USER = { writerKind: "user" } as const;
const identity = { user: { id: randomUUID() } };
/** The server clock of every case: Tuesday 1 December 2026, 17:00 in Prague. */
const NOW = new Date("2026-12-01T16:00:00Z");

let admin: Pool;
let pool: Pool;
let cp: ChokePoint;
let tenant: string;
let tasksId: string;
let eventsId: string;

async function task(properties: Record<string, unknown>): Promise<{ id: string; properties: Record<string, unknown> }> {
  const item = await runInTenant(tenant, () =>
    cp.createItem({ databaseId: tasksId, properties: { name: "Task", ...properties } }, undefined, undefined, USER),
  );
  return { id: item.id, properties: item.properties };
}

async function stored(id: string): Promise<Record<string, unknown>> {
  const item = await runInTenant(tenant, () => cp.getItem(tasksId, id));
  if (!item) throw new Error("missing");
  return item.properties;
}

async function patch(id: string, propertiesPatch: Record<string, unknown>): Promise<Record<string, unknown>> {
  const current = await runInTenant(tenant, () => cp.getItem(tasksId, id));
  const updated = await runInTenant(tenant, () =>
    cp.updateItem(
      { databaseId: tasksId, itemId: id, ifVersion: current?.version, propertiesPatch },
      undefined,
      undefined,
      USER,
    ),
  );
  return updated.properties;
}

function setDayTime(id: string, day: string, body: unknown) {
  return runInTenant(tenant, () => createTaskDayTimeRouteHandler(pool)({ params: { id, day }, body, identity }));
}

describe("the trail of a task on a chain of days", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data");
  });
  beforeEach(async () => {
    await resetDatabase(admin);
    tenant = await createTestTenant(admin);
    await runInTenant(tenant, () => seedSystem(pool, createViewTypeRegistry()));
    cp = createChokePoint(pool);
    const ids = await runInTenant(tenant, () =>
      withTransaction(pool, async (client) => ({
        tasks: (await getDatabaseByModuleId(client, TASKS_MODULE_ID))?.id,
        events: (await getDatabaseByModuleId(client, EVENTS_MODULE_ID))?.id,
      })),
    );
    if (!ids.tasks || !ids.events) throw new Error("not seeded");
    tasksId = ids.tasks;
    eventsId = ids.events;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  afterAll(async () => {
    await pool?.end();
    await admin?.end();
  });

  it("lands a task planned on 28 November 18:00 on today at 18:00 with the planned day and time as its trail", async () => {
    const { id, properties } = await task({ date: "2026-11-28", timeFrom: "18:00" });
    expect(properties).toMatchObject({ date: "2026-12-01", timeFrom: "18:00", since: "2026-11-28" });
    const trail = readTrail((await stored(id)).sinceTime);
    expect(timeForDay(trail, "2026-11-28")).toEqual({ from: "18:00", to: null });
    expect(timeForDay(trail, "2026-11-30")).toEqual({ from: "18:00", to: null });
  });

  it("sets the time of a past day and every day after it, today included, and leaves the days before it", async () => {
    const { id } = await task({ date: "2026-11-28", timeFrom: "18:00" });
    const response = await setDayTime(id, "2026-11-29", { timeFrom: null, timeTo: null });
    expect(response).toEqual({
      status: 200,
      body: { taskId: id, day: "2026-11-29", timeFrom: null, timeTo: null },
    });
    const after = await stored(id);
    expect(after).toMatchObject({ date: "2026-12-01", timeFrom: null, timeTo: null });
    const trail = readTrail(after.sinceTime);
    expect(timeForDay(trail, "2026-11-28")).toEqual({ from: "18:00", to: null });
    expect(timeForDay(trail, "2026-11-30")).toEqual({ from: null, to: null });
    expect(trail.log.at(-1)).toMatchObject({ kind: "time", day: "2026-11-29" });
  });

  it("gives a closed task's past day a new time in its trail and leaves the task's own time", async () => {
    const { id } = await task({ date: "2026-11-28", timeFrom: "18:00" });
    await patch(id, { status: "wontDo", completedOn: "2026-12-01" });
    const response = await setDayTime(id, "2026-11-29", { timeFrom: "09:00", timeTo: "10:00" });
    expect(response.status).toBe(200);
    const after = await stored(id);
    expect(after).toMatchObject({ status: "wontDo", timeFrom: "18:00" });
    const trail = readTrail(after.sinceTime);
    expect(timeForDay(trail, "2026-11-29")).toEqual({ from: "09:00", to: "10:00" });
    expect(trail.log.at(-1)).toMatchObject({ kind: "time", day: "2026-11-29" });
  });

  it("logs the day a task lands on when a write gives it a day before today, and nothing when it stays on today", async () => {
    const { id } = await task({ date: "2026-11-28", timeFrom: "18:00" });
    const stayed = await patch(id, { date: "2026-11-30" });
    expect(stayed.date).toBe("2026-12-01");
    expect(readTrail(stayed.sinceTime).log.filter((entry) => entry.kind === "date")).toEqual([]);
    const moved = await patch(id, { date: "2026-12-03" });
    expect(readTrail(moved.sinceTime).log.at(-1)).toMatchObject({
      kind: "date",
      fromDay: "2026-12-01",
      day: "2026-12-03",
    });
    const back = await patch(id, { date: "2026-11-29" });
    expect(back.date).toBe("2026-12-01");
    expect(readTrail(back.sinceTime).log.at(-1)).toMatchObject({
      kind: "date",
      fromDay: "2026-12-03",
      day: "2026-12-01",
    });
  });

  it("records the time a user gives today as the time from today on, leaving the days before", async () => {
    const { id } = await task({ date: "2026-11-28", timeFrom: "18:00" });
    const after = await patch(id, { timeFrom: "20:00", timeTo: "21:00" });
    const trail = readTrail(after.sinceTime);
    expect(timeForDay(trail, "2026-11-30")).toEqual({ from: "18:00", to: null });
    expect(timeForDay(trail, "2026-12-01")).toEqual({ from: "20:00", to: "21:00" });
  });

  it("refuses a day before the chain starts, a day after today, a task without a chain and a bad time", async () => {
    const { id } = await task({ date: "2026-11-28", timeFrom: "18:00" });
    const trailBefore = (await stored(id)).sinceTime;
    await expect(setDayTime(id, "2026-11-27", { timeFrom: null })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(setDayTime(id, "2026-12-02", { timeFrom: null })).rejects.toMatchObject({ code: "validation_failed" });
    expect((await stored(id)).sinceTime).toEqual(trailBefore);
    const plain = await task({ date: "2026-12-05" });
    await expect(setDayTime(plain.id, "2026-12-05", { timeFrom: null })).rejects.toMatchObject({
      code: "validation_failed",
    });
    await expect(setDayTime(id, "2026-11-29", { timeFrom: "noon" })).rejects.toMatchObject({
      code: "validation_failed",
    });
    await expect(setDayTime(id, "2026-11-29", { timeTo: "10:00" })).rejects.toMatchObject({
      code: "validation_failed",
    });
  });

  it("closes on the day it is done or given up, and reopens on today with the chain from the first planned day", async () => {
    const { id } = await task({ date: "2026-11-28" });
    vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
    const dropped = await patch(id, { status: "wontDo", completedOn: "2026-11-30" });
    expect(dropped).toMatchObject({ status: "wontDo", completedOn: "2026-11-30" });
    vi.setSystemTime(NOW);
    const reopened = await patch(id, { status: "notDone" });
    expect(reopened).toMatchObject({ status: "notDone", completedOn: null, date: "2026-12-01", since: "2026-11-28" });
    expect(readTrail(reopened.sinceTime).log.at(-1)).toMatchObject({ kind: "reopened" });
  });

  it("notes the Event a task is put into in its trail", async () => {
    const { id } = await task({ date: "2026-12-01" });
    const event = await runInTenant(tenant, () =>
      cp.createItem(
        { databaseId: eventsId, properties: { name: "Focus", date: "2026-12-01" } },
        undefined,
        undefined,
        USER,
      ),
    );
    await runInTenant(tenant, () =>
      createTaskHostEventPutRouteHandler(pool)({ params: { id, eventId: event.id }, body: {}, identity }),
    );
    expect(readTrail((await stored(id)).sinceTime).log).toEqual([
      expect.objectContaining({ kind: "hosted", eventId: event.id, eventName: "Focus", day: "2026-12-01" }),
    ]);
  });
});
