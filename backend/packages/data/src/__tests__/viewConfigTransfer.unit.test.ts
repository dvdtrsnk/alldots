import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { adaptViewConfig } from "../projectTransfer/parts/viewConfigTransfer.js";

const moved = randomUUID();
const original = randomUUID();
const copy = randomUUID();
const stays = randomUUID();
const crossing = {
  leavingKeys: new Set(["stock"]),
  itemIds: new Set([moved]),
  ids: new Map([[original, copy]]),
};

const names = (value: string) => ({ type: "relation_contains", property: "care", value });
const and = (...nodes: unknown[]) => ({ type: "and", nodes });
const or = (...nodes: unknown[]) => ({ type: "or", nodes });
const not = (node: unknown) => ({ type: "not", node });

describe("the filter of a view that moves with its database", () => {
  it.each([
    { what: "an and loses the condition that stays", filter: and(names(moved), names(stays)), left: and(names(moved)) },
    {
      what: "an or with a condition that stays goes as a whole",
      filter: or(names(moved), names(stays)),
      left: undefined,
    },
    {
      what: "a branch of an or that lost a part stays",
      filter: or(names(moved), and(names(moved), names(stays))),
      left: or(names(moved), and(names(moved))),
    },
    { what: "an and under a not goes as a whole", filter: not(and(names(moved), names(stays))), left: undefined },
    {
      what: "an or under a not loses the condition that stays",
      filter: not(or(names(moved), names(stays))),
      left: not(or(names(moved))),
    },
    { what: "a copied item is named by its copy", filter: names(original), left: names(copy) },
    {
      what: "a condition on a column that stays goes",
      filter: and(names(moved), { type: "relation_is_empty", property: "stock" }),
      left: and(names(moved)),
    },
  ])("$what", ({ filter, left }) => {
    expect(adaptViewConfig({ filter }, crossing)).toEqual(left === undefined ? {} : { filter: left });
  });

  it("is left as it is when everything it names crosses", () => {
    expect(adaptViewConfig({ filter: or(names(moved), not(names(moved))) }, crossing)).toBeNull();
  });
});
