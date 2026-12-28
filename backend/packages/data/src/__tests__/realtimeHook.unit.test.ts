import { afterEach, describe, expect, it } from "vitest";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import {
  notifyInvalidation,
  publishInvalidation,
  setInvalidationHook,
  setInvalidationPublisher,
  toRecipients,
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

const ADDRESSED: Array<[string, InvalidationEvent]> = [
  ["approvalRequest", { scope: "approvalRequest", approvalRequestId: ITEM, userId: WRITER }],
  ["mailThread", { scope: "mailThread", threadId: THREAD, userId: WRITER }],
  ["agentRuns", { scope: "agentRuns", projectItemId: null, agentRunId: ITEM, userId: WRITER }],
  ["notificationPreferences", { scope: "notificationPreferences", userId: WRITER }],
  ["badgeCounts", { scope: "badgeCounts", userId: WRITER }],
  ["account", { scope: "account", userId: WRITER }],
];

/** Every scope a write announces from: the rule is the same in each. */
const SCOPES: Array<[string, <T>(fn: () => T) => T]> = [
  ["a space with its member", (fn) => runInSpace(TENANT, { userId: WRITER, role: "editor" }, fn)],
  ["a tenant without a member", (fn) => runInTenant(TENANT, fn)],
  ["a personal request", (fn) => runInTenant(TENANT, fn, WRITER)],
  ["a system scope", (fn) => runAsSystem("test", fn)],
];

describe.each(SCOPES)("the recipients of an invalidation announced from %s", (_name, inScope) => {
  it.each(SHARED)("are the whole tenant for %s, not the writer alone", (_scope, event) => {
    const { userId: _writer, ...unaddressed } = event;
    expect(JSON.parse(JSON.stringify(inScope(() => toRecipients(event))))).toEqual(unaddressed);
  });

  it("are the member whose personal values changed, and the marker is not sent", () => {
    const { memberOnly: _marker, ...addressed } = personalValueChange;
    expect(inScope(() => toRecipients(personalValueChange))).toStrictEqual(addressed);
  });

  it.each(ADDRESSED)("are the user a %s invalidation is addressed to", (_scope, event) => {
    expect(inScope(() => toRecipients(event))).toStrictEqual(event);
  });
});

describe("the invalidation hook and the awaited publisher", () => {
  afterEach(() => {
    setInvalidationHook(() => {});
    setInvalidationPublisher(async (event) => notifyInvalidation(event));
  });

  it.each([...SHARED, ["personal value", personalValueChange] as const])(
    "are handed a %s event as it was written, with the acting user and the marker",
    async (_scope, event) => {
      const hooked: InvalidationEvent[] = [];
      const published: InvalidationEvent[] = [];
      setInvalidationHook((sent) => hooked.push(sent));
      setInvalidationPublisher(async (sent) => void published.push(sent));

      await runInSpace(TENANT, { userId: WRITER, role: "editor" }, async () => {
        notifyInvalidation(event);
        await publishInvalidation(event);
      });

      expect(hooked).toStrictEqual([event]);
      expect(published).toStrictEqual([event]);
    },
  );
});
