import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { bindToTenantZero, getTestPool, inTenantZero, resetDatabase } from "../testSupport/testDb.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { seedSystem } from "../seed/seedSystem.js";
import type { QueryViewResult } from "../views/viewQuery.js";

// Thursday 22 Oct 2026 in the seeded tenant zone (Europe/Prague).
const NOW = new Date("2026-10-22T10:00:00Z");

/** Values a `number` property accepts on write although they are not numbers, or that Postgres cannot read. */
const UNREADABLE_NUMBERS: Array<[string, unknown]> = [
  ["amount text", "12 EUR"],
  ["empty text", ""],
  ["boolean", true],
  ["object", { amount: 1 }],
  ["numeric overflow", "1e999999"],
  ["too many digits", "1".repeat(300)],
  ["not-a-number text", "NaN"],
];

/** Values a `date` property accepts on write although they are not dates. */
const UNREADABLE_DATES: Array<[string, unknown]> = [
  ["words", "next week"],
  ["empty text", ""],
  ["boolean", true],
  ["month out of range", "2026-13-45"],
  ["day out of range", "2026-02-30"],
];

let pool: Pool;
let cp: ChokePoint;
let databaseId: string;

async function seed(title: string, properties: Record<string, unknown>): Promise<string> {
  return (await cp.createItem({ databaseId, properties: { title, ...properties } })).id;
}

async function collectPages(
  sort: Array<{ property: string; direction: "asc" | "desc" }>,
  limit: number,
): Promise<{ ids: string[]; pages: number }> {
  const ids: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  for (;;) {
    const result: QueryViewResult = await cp.queryDatabaseItems(databaseId, { sort, limit, cursor });
    pages += 1;
    ids.push(...result.items.map((item) => item.id));
    if (result.nextCursor === null) return { ids, pages };
    cursor = result.nextCursor;
    if (pages > 30) throw new Error("paging did not terminate");
  }
}

async function titles(filter: unknown): Promise<string[]> {
  const page = await cp.listItems(databaseId, { filter, now: NOW });
  return page.items.map((item) => String(item.properties.title)).sort();
}

describe("stored values that do not read as their property's type", () => {
  beforeEach(async () => {
    pool ??= getTestPool();
    await resetDatabase(pool);
    await inTenantZero(() => seedSystem(pool));
    cp = bindToTenantZero(createChokePoint(pool));
    databaseId = (await cp.createDatabase({ name: "Expenses" })).id;
    await cp.createProperty({ databaseId, key: "title", name: "Title", type: "text" });
    await cp.createProperty({ databaseId, key: "amount", name: "Amount", type: "number" });
    await cp.createProperty({ databaseId, key: "due", name: "Due", type: "date" });
    await cp.createProperty({ databaseId, key: "until", name: "Until", type: "date" });
  });

  afterAll(async () => {
    await pool?.end();
  });

  describe("sorting a number property", () => {
    async function seedAmounts(): Promise<{ readable: Record<string, string>; unreadable: string[] }> {
      const readable: Record<string, string> = {};
      for (const [title, amount] of [
        ["negative", -3.5],
        ["five", 5],
        ["numericText", "7"],
        ["twelve", 12],
      ] as const) {
        readable[title] = await seed(title, { amount });
      }
      const unreadable: string[] = [];
      for (const [label, amount] of UNREADABLE_NUMBERS) unreadable.push(await seed(label, { amount }));
      unreadable.push(await seed("missing", {}));
      return { readable, unreadable: unreadable.sort() };
    }

    it.each([
      ["asc", ["negative", "five", "numericText", "twelve"]],
      ["desc", ["twelve", "numericText", "five", "negative"]],
    ] as const)(
      "answers a %s sort with every unreadable value last, and pages through each row exactly once",
      async (direction, readableOrder) => {
        const { readable, unreadable } = await seedAmounts();
        const expected = [...readableOrder.map((title) => readable[title]!), ...unreadable];
        const sort = [{ property: "amount", direction }];

        const unpaged = await cp.queryDatabaseItems(databaseId, { sort });
        expect(unpaged.items.map((item) => item.id)).toEqual(expected);

        for (const limit of [1, 2, 3, 4]) {
          const paged = await collectPages(sort, limit);
          expect(paged.ids, `limit ${limit}`).toEqual(expected);
        }
      },
    );

    it("sorts a stored view by the property", async () => {
      const { readable, unreadable } = await seedAmounts();
      const view = await cp.createView({
        databaseId,
        type: "table",
        name: "By amount",
        config: { sort: [{ property: "amount", direction: "asc" }] },
      });

      const page = await cp.queryViewItems(view.id, {});

      expect(page.items.map((item) => item.id)).toEqual([
        readable.negative,
        readable.five,
        readable.numericText,
        readable.twelve,
        ...unreadable,
      ]);
    });
  });

  describe("sorting a date property", () => {
    async function seedDues(): Promise<{ readable: Record<string, string>; unreadable: string[] }> {
      const readable: Record<string, string> = {};
      for (const [title, due] of [
        ["dateOnly", "2026-01-03"],
        ["timestamp", "2026-02-01T10:00:00Z"],
        ["later", "2026-03-01"],
      ] as const) {
        readable[title] = await seed(title, { due });
      }
      const unreadable: string[] = [];
      for (const [label, due] of UNREADABLE_DATES) unreadable.push(await seed(label, { due }));
      unreadable.push(await seed("missing", {}));
      return { readable, unreadable: unreadable.sort() };
    }

    it.each([
      ["asc", ["dateOnly", "timestamp", "later"]],
      ["desc", ["later", "timestamp", "dateOnly"]],
    ] as const)(
      "answers a %s sort with every unreadable value last, and pages through each row exactly once",
      async (direction, readableOrder) => {
        const { readable, unreadable } = await seedDues();
        const expected = [...readableOrder.map((title) => readable[title]!), ...unreadable];
        const sort = [{ property: "due", direction }];

        const unpaged = await cp.queryDatabaseItems(databaseId, { sort });
        expect(unpaged.items.map((item) => item.id)).toEqual(expected);

        for (const limit of [1, 2, 3, 4]) {
          const paged = await collectPages(sort, limit);
          expect(paged.ids, `limit ${limit}`).toEqual(expected);
        }
      },
    );

    it("groups a stored view by the property", async () => {
      const { readable, unreadable } = await seedDues();
      const view = await cp.createView({
        databaseId,
        type: "table",
        name: "By due",
        config: { groupBy: "due" },
      });

      const page = await cp.queryViewItems(view.id, {});

      expect(page.items.map((item) => item.id)).toEqual([
        readable.dateOnly,
        readable.timestamp,
        readable.later,
        ...unreadable,
      ]);
    });
  });

  describe("filtering a date property", () => {
    beforeEach(async () => {
      await seed("past", { due: "2026-10-01" });
      await seed("today", { due: "2026-10-22T08:00:00Z" });
      await seed("future", { due: "2026-12-01" });
      for (const [label, due] of UNREADABLE_DATES) await seed(label, { due });
    });

    it.each([
      ["before a day", { type: "before", property: "due", value: "2026-10-10" }, ["past"]],
      ["after a day", { type: "after", property: "due", value: "2026-11-01" }, ["future"]],
      ["on_or_before a day", { type: "on_or_before", property: "due", value: "2026-10-22" }, ["past", "today"]],
      ["on_or_after a day", { type: "on_or_after", property: "due", value: "2026-10-22" }, ["future", "today"]],
      [
        "date_range of days",
        { type: "date_range", property: "due", value: { from: "2026-10-01", to: "2026-10-22" } },
        ["past", "today"],
      ],
      ["before an instant", { type: "before", property: "due", value: "2026-10-10T00:00:00Z" }, ["past"]],
      ["after an instant", { type: "after", property: "due", value: "2026-11-01T00:00:00Z" }, ["future"]],
      ["date_relative today", { type: "date_relative", property: "due", preset: "today" }, ["today"]],
      ["date_relative past", { type: "date_relative", property: "due", preset: "past" }, ["past"]],
      ["date_relative beforeNow", { type: "date_relative", property: "due", preset: "beforeNow" }, ["past", "today"]],
      ["date_relative thisWeek", { type: "date_relative", property: "due", preset: "thisWeek" }, ["today"]],
    ] as const)("matches only the readable dates for %s", async (_label, filter, expected) => {
      expect(await titles(filter)).toEqual([...expected]);
    });

    it("reads an unreadable end date as the start date for a date_relative range", async () => {
      await seed("endBad", { due: "2026-10-22", until: "2026-13-45" });
      await seed("endWords", { due: "2026-10-23", until: "next week" });

      expect(await titles({ type: "date_relative", property: "due", preset: "today", endProperty: "until" })).toEqual([
        "endBad",
        "today",
      ]);
    });

    it("negating a date filter still answers", async () => {
      const matched = await titles({ type: "not", node: { type: "before", property: "due", value: "2026-10-10" } });

      expect(matched).toEqual(expect.arrayContaining(["future", "today"]));
      expect(matched).not.toContain("past");
    });
  });
});
