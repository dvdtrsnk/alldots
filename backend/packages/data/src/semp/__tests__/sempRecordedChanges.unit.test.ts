import { describe, expect, it } from "vitest";
import type { SempRecordedChange } from "@alldots/shared";
import { mergeRecordedChanges, SEMP_EDIT_MAX_CHARS } from "../sempRecordedChanges.js";

const ITEM = "11111111-1111-4111-8111-111111111111";
const DATABASE = "22222222-2222-4222-8222-222222222222";

const change = (kind: SempRecordedChange["change"], rest: Partial<SempRecordedChange> = {}): SempRecordedChange => ({
  itemId: ITEM,
  databaseId: DATABASE,
  change: kind,
  changedKeys: [],
  edit: {},
  ...rest,
});

describe("merging what one reply wrote to an item", () => {
  it.each([
    ["created", "updated", "created"],
    ["created", "deleted", "deleted"],
    ["updated", "deleted", "deleted"],
    ["deleted", "restored", "updated"],
    ["restored", "updated", "restored"],
  ] as const)("reads %s then %s as %s", (first, next, expected) => {
    expect(mergeRecordedChanges([change(first), change(next)])[0]?.change).toBe(expected);
  });

  it("cannot revert deleting what the reply itself created", () => {
    expect(mergeRecordedChanges([change("created"), change("deleted")])[0]?.edit?.irreversible).toBe(true);
  });

  it("cannot revert deleting what the reply itself restored from the trash", () => {
    const [merged] = mergeRecordedChanges([change("restored", { edit: {} }), change("deleted", { edit: {} })]);

    expect(merged?.edit?.irreversible).toBe(true);
  });

  it("keeps the first value of a property and the last, and drops a pair that cancels out", () => {
    const edge = { relationPropertyId: DATABASE, targetItemId: ITEM };
    const [merged] = mergeRecordedChanges([
      change("updated", {
        edit: { properties: { name: { before: "a", after: "b" } }, relations: [{ ...edge, op: "put" }] },
      }),
      change("updated", {
        edit: { properties: { name: { before: "b", after: "c" } }, relations: [{ ...edge, op: "delete" }] },
      }),
    ]);

    expect(merged?.edit).toEqual({ properties: { name: { before: "a", after: "c" } } });
  });

  it.each([
    ["one write may not keep it", [change("updated"), change("updated", { edit: undefined })]],
    [
      "it grows past the cap",
      [change("updated", { edit: { properties: { body: { before: "", after: "x".repeat(SEMP_EDIT_MAX_CHARS) } } } })],
    ],
  ])("drops the content of an entry when %s", (_case, writes) => {
    expect(mergeRecordedChanges(writes)[0]).not.toHaveProperty("edit");
  });

  it("keeps the ids of what came along when what it held grows past the cap", () => {
    const state = { properties: { body: "x".repeat(SEMP_EDIT_MAX_CHARS) }, blocks: [], links: [] };
    const created = { properties: {}, blocks: [], links: [], brought: [{ itemId: ITEM, state }] };

    const [merged] = mergeRecordedChanges([change("created", { edit: { created } })]);

    expect(merged?.edit?.created).toEqual({ ...created, brought: [{ itemId: ITEM }] });
  });
});
