import { afterEach, describe, expect, it } from "vitest";
import { runInSpace, runInTenant } from "@alldots/shared";
import {
  notifyInvalidation,
  publishInvalidation,
  setInvalidationHook,
  type InvalidationEvent,
} from "../realtimeHook.js";

const TENANT = "0b3c9f4e-6d1a-4f43-9a54-2f7d5a1e8c10";
const WRITER = "7a1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DATABASE = "11111111-1111-4111-8111-111111111111";
const ITEM = "22222222-2222-4222-8222-222222222222";
const THREAD = "33333333-3333-4333-8333-333333333333";

const SHARED: Array<[string, InvalidationEvent]> = [
  ["item", { scope: "item", databaseId: DATABASE, itemId: ITEM, op: "update", updatedAt: "now", userId: WRITER }],
  [
    "relation",
    {
      scope: "relation",
      databaseId: DATABASE,
      counterpartDatabaseId: DATABASE,
      itemId: ITEM,
      propertyKey: null,
      op: "put",
      userId: WRITER,
    },
  ],
  ["schema", { scope: "schema", databaseId: DATABASE, userId: WRITER }],
];

const personalValueChange: InvalidationEvent = {
  scope: "item",
  databaseId: DATABASE,
  itemId: ITEM,
  op: "update",
  updatedAt: "now",
  userId: WRITER,
  memberOnly: true,
};

function recordHook(): InvalidationEvent[] {
  const sent: InvalidationEvent[] = [];
  setInvalidationHook((event) => sent.push(event));
  return sent;
}

afterEach(() => {
  setInvalidationHook(() => {});
});

describe("the recipient of an invalidation of shared content", () => {
  it.each(SHARED)("keeps the writer of a %s invalidation in a personal tenant", (_scope, event) => {
    const sent = recordHook();
    runInTenant(TENANT, () => notifyInvalidation(event), WRITER);
    expect(sent).toEqual([event]);
  });

  it.each(SHARED)("drops the writer of a %s invalidation in a space, so every member is told", (_scope, event) => {
    const sent = recordHook();
    runInSpace(TENANT, { userId: WRITER, role: "editor" }, () => notifyInvalidation(event));
    expect(sent).toEqual([{ ...event, userId: undefined }]);
  });

  it("keeps the member a personal-value change names, and never sends the marker", () => {
    const sent = recordHook();
    runInSpace(TENANT, { userId: WRITER, role: "viewer" }, () => notifyInvalidation(personalValueChange));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ scope: "item", userId: WRITER });
    expect(sent[0]).not.toHaveProperty("memberOnly");
  });

  it("leaves an invalidation that is addressed to a user as it was, in a space too", () => {
    const sent = recordHook();
    const event: InvalidationEvent = { scope: "mailThread", threadId: THREAD, userId: WRITER };
    runInSpace(TENANT, { userId: WRITER, role: "editor" }, () => notifyInvalidation(event));
    expect(sent).toEqual([event]);
  });

  it("applies the same rule to the awaited publisher", async () => {
    const sent: InvalidationEvent[] = [];
    setInvalidationHook((event) => sent.push(event));
    const [, event] = SHARED[0]!;
    await runInSpace(TENANT, { userId: WRITER, role: "editor" }, () => publishInvalidation(event));
    expect(sent).toEqual([{ ...event, userId: undefined }]);
  });
});
