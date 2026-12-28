# Decision: sp-67069851-d27d-47bf-bc7d-8823a0b392a8 (the move of a merged source is repaired)

## Question

The last reading of the final isolation review read what was merged after `433e73624`. On `44cf5754b` two of its readers brought a candidate, a third one a remark. What becomes of them? The full record of the reading is written when the last issues are merged; this file
holds what an implementer needs before that.

| Name | What it is | Verdict of an agent that had raised none of them |
| --- | --- | --- |
| M-1 | A member moves a merged copy, which is the source of a space Event, to another of their own calendars, and the Event is cancelled for the whole space | Confirmed by a test, low to medium. It was so in `433e73624` |
| A2-1 | The source's member moves a series to another calendar of theirs. Before a pass reads it, somebody trashes a day in the space that is an exception at the provider. The push takes the missing exception for deleted and ends as sent, and the next pass brings the day back | Confirmed by a test, low. It was so in `433e73624` |
| A3-D1 | On a CalDAV server without a sync token a resource gets another name, and the server lists the new one without answering it in the same pass. The Event counts as deleted, and a source cancels it for the space | Confirmed by a test, low and very rare. `develop`'s own adapter has it, for a personal calendar |

## Decision

- **M-1 is an issue of this epic:** sp-7fb7905b-f3ba-476a-89ff-0415b06e835c. One member's ordinary act cancels a shared meeting for everybody, for good, and nobody is told. No record covers it: the architecture and the program summary say that such a move cancels nothing, and MV-1, which had
  the same outcome, became an issue (sp-7b803ed9-35d0-42cf-a6eb-51600b16d028).
- **A2-1 is a known limit.** Nothing is lost and nobody sees what they should not; the day can be trashed again, which was tried. It needs a move, and a trash and its push, before the next pass. The repair would let the trash of an exception wait for the pass when its series is gone too, as a
  change does.
- **A3-D1 is a known limit** and is named among the defects of `develop`'s own code. It needs a server without sync tokens, a new name and a missing answer in one pass. To hold back every deletion while a listed resource is unanswered would keep deletions out of a calendar for as long as a
  server never answers one.

## Options considered for M-1

- *A limit, since it needs an accepted merge of another UID, the loss of the former source and a move.* Rejected: each is an ordinary act, no race is needed, and the member need not know that their copy is the source.
- *Take the UID of the merged copy into the space's Event.* Rejected: the Event would lose the UID by which the other members' copies are paired.
- *Never make a merged copy the source.* Rejected: the Event would follow no calendar although a member's own copy could lead it, against sp-d3ec0718-51e7-466c-a391-c83222c0ff5d.
- *Do not cancel when the deleted source is merged.* Rejected: a real cancellation by that member would not reach the space.
- *Find the new copy by the UID that the member's own state of the deleted one stores.* Chosen. The state is in the member's tenant, and the space learns no UID.

## The reading of the record

The issue was read against the code by the agent that had proved the defect and had not written the text, before it was approved. It found the second account missing, a text that would have marked copies with the Event's UID as `merged` and taken away what a move from a merged copy to one of those
brings today, and no word on the days of the new copy, for which it needs sp-47e8b1cf-e899-4fe2-92c8-e6d79e080a23. All were corrected, with the places that define `merged` and five more acceptance criteria.

## Proof

Run at `44cf5754b` in `backend/` with `npx vitest run --config vitest.integration.config.ts`. The tests assert the behavior as it is today, so they pass today and those of the first two orders fail once the issue is done. 14 of 14 passed; what each member sees was read from their output.

| Order of the move | The merged copy, UID V | The control, a copy with the Event's UID |
| --- | --- | --- |
| in one pass | cancelled | kept, the new copy is the source |
| in two passes, the new copy first | cancelled | kept, the new copy is the source |
| in two passes, the deletion first | cancelled | cancelled, a limit the architecture names |

Both ways in which a merged copy becomes the source gave the same. After three more rounds of full passes, pairing jobs and proposal jobs nothing had changed.

```ts
import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runAsSystem } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import { remoteEvent, runQueuedMergeProposalJobs, runQueuedPairingJobs } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

pinServerDay("2026-12-01");

const U = "lunch@provider.example";
const V = "own-lunch@provider.example";
const DATE = "2026-12-10";

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});

afterAll(async () => {
  await pool.end();
});

const lunch = (remoteId: string, icalUid: string, etag = remoteId) =>
  remoteEvent(
    remoteId,
    { name: "Lunch", date: DATE, timeFrom: "12:00", timeTo: "13:00", timeZone: "Europe/Prague" },
    { icalUid, etag: `"${etag}"` },
  );

const people = ({ owner, a, b }: BoundWorld): [string, Person][] => [
  ["owner", owner],
  ["a", a],
  ["b", b],
];

/** Everything queued runs, and every account syncs in full again, three times. */
async function settleAll(world: BoundWorld, who: readonly Person[]): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    for (const person of who) {
      await worlds.pass(person);
      await runQueuedMergeProposalJobs(admin, pool, person.tenantId);
      await worlds.forgetCursors(person);
    }
    await runQueuedPairingJobs(admin, pool, world.space);
  }
}

async function noticeKinds(world: BoundWorld): Promise<string[]> {
  const { rows } = await admin.query(
    "SELECT tenant_id, kind FROM notifications WHERE tenant_id = ANY($1) ORDER BY kind, tenant_id",
    [[world.space, ...people(world).map(([, person]) => person.tenantId)]],
  );
  const names = new Map([[world.space, "space"], ...people(world).map(([name, p]): [string, string] => [p.tenantId, name])]);
  return z
    .array(z.object({ tenant_id: z.string(), kind: z.string() }))
    .parse(rows)
    .map((row) => `${names.get(row.tenant_id)}:${row.kind}`);
}

const openProposals = async (person: Person): Promise<number> => {
  const { rows } = await admin.query(
    "SELECT count(*)::int AS n FROM event_merge_proposals WHERE tenant_id = $1 AND state = 'open'",
    [person.tenantId],
  );
  return z.object({ n: z.number() }).parse(rows[0]).n;
};

const brief = async (world: BoundWorld, eventId: string) =>
  (await worlds.bindings(world, eventId)).map(
    ({ who, calendar, role, state, merged }) => `${who} ${calendar ?? "-"} ${role} ${state}${merged ? " merged" : ""}`,
  );

/** What each member sees of the day: the space's calendar with its status, and their own calendar. */
async function seen(world: BoundWorld, members: readonly string[], from = DATE, to = DATE) {
  const all: Record<string, { space: string[]; own: string[] }> = {};
  for (const [name, person] of people(world)) {
    if (!members.includes(name)) continue;
    all[name] = {
      space: (await worlds.timeline(world, person, from, to)).map(
        (entry) => `${entry.date} ${entry.timeFrom ?? "-"} ${String((entry as Record<string, unknown>).status ?? "")}`,
      ),
      own: await worlds.personalDays(person, from, to),
    };
  }
  return all;
}

const report = (title: string, value: unknown) => process.stdout.write(`REPORT ${title}: ${JSON.stringify(value)}\n`);

const isCancelled = async (id: string) => (await worlds.stored(id)).properties.cancelled === true;

const SETUPS = [
  {
    how: "accepted while the Event had no source",
    members: ["owner", "a", "b"],
    async make(uid: string) {
      const world = await worlds.newWorld();
      const eventId = await worlds.attachRemote(world, world.a, lunch("lunch", U));
      world.a.fake.removeCalendar("work");
      await worlds.pass(world.a);
      world.a.fake.putEvent("other", lunch("copy", uid));
      await worlds.pass(world.a);
      if (uid === V) await worlds.acceptMerge(world.a, eventId);
      return { world, eventId };
    },
  },
  {
    how: "made the source when the former source member left",
    members: ["owner", "a"],
    async make(uid: string) {
      const world = await worlds.newWorld();
      const eventId = await worlds.attachRemote(world, world.b, lunch("lunch", U));
      world.a.fake.putEvent("other", lunch("copy", uid));
      await worlds.pass(world.a);
      if (uid === V) await worlds.acceptMerge(world.a, eventId);
      await runAsSystem("test", () => leaveSpace(pool, world.space, world.b.userId));
      return { world, eventId };
    },
  },
] as const;

const ORDERS = ["one pass", "two passes, the new one first", "two passes, the deletion first"] as const;

async function moveCopy({ a }: BoundWorld, uid: string, order: (typeof ORDERS)[number]): Promise<void> {
  if (order === "two passes, the deletion first") {
    a.fake.deleteEvent("other", "copy");
    await worlds.pass(a);
    a.fake.putEvent("spare", lunch("moved", uid));
    return worlds.pass(a);
  }
  a.fake.putEvent("spare", lunch("moved", uid));
  if (order === "two passes, the new one first") {
    await worlds.pass(a);
    await runQueuedMergeProposalJobs(admin, pool, a.tenantId);
  }
  a.fake.deleteEvent("other", "copy");
  return worlds.pass(a);
}

describe.each(SETUPS)("M-1: a copy $how", ({ how, make, members }) => {
  describe.each(ORDERS)("moved to another calendar in %s", (order) => {
    it.each([
      { copy: "merged, UID V", uid: V },
      { copy: "CONTROL, the Event's UID", uid: U },
    ])("$copy", async ({ copy, uid }) => {
      const { world, eventId } = await make(uid);
      // The owner follows the Event with a copy younger than a's.
      world.owner.fake.putEvent("work", lunch("lunch-owner", U));
      await worlds.pass(world.owner);
      const merged = uid === V ? " merged" : "";
      expect(await brief(world, eventId)).toContain(`a other sourceOfTruth active${merged}`);
      expect(await brief(world, eventId)).toContain("owner work observer active");
      const noticesBefore = await noticeKinds(world);

      await moveCopy(world, uid, order);
      const right = { cancelled: await isCancelled(eventId), notices: await noticeKinds(world), proposals: await openProposals(world.a) };
      await settleAll(world, [world.a, world.owner]);

      const end = {
        cancelled: await isCancelled(eventId),
        bindings: await brief(world, eventId),
        seen: await seen(world, members),
        newNotices: (await noticeKinds(world)).slice(noticesBefore.length),
        proposals: await openProposals(world.a),
      };
      report(`M-1 | ${how} | ${order} | ${copy}`, { noticesBefore, right, end });

      const survives = uid === U && order !== "two passes, the deletion first";
      expect(right.cancelled).toBe(!survives);
      expect(end.cancelled).toBe(!survives);
      expect(end.bindings.filter((row) => row.includes(" active"))).toEqual(
        survives ? expect.arrayContaining(["a spare sourceOfTruth active", "owner work observer active"]) : [],
      );
      if (!survives) {
        // No user can take the mark off again.
        await expect(worlds.edit(world, world.owner, eventId, { cancelled: false })).rejects.toThrow();
      }
    });
  });

  it("the proposal of the new copy, accepted between the two passes, keeps the Event", async () => {
    const { world, eventId } = await make(V);
    world.a.fake.putEvent("spare", lunch("moved", V));
    await worlds.pass(world.a);
    await worlds.acceptMerge(world.a, eventId);
    world.a.fake.deleteEvent("other", "copy");
    await worlds.pass(world.a);
    expect(await isCancelled(eventId)).toBe(false);
    expect(await brief(world, eventId)).toContain("a spare sourceOfTruth active merged");
  });
});
```

## A repair tried in a copy

With it the first two orders keep the Event, and a time changed with the move and a waiting change of the place arrive. `boundEventCalendarMove` 144 of 144, `boundObserverContent` 33 of 33 and `boundEventPairing` 25 of 25 passed. A merged series with changed days was not tried.

It is a sketch and no base to build on. It reads only the calendars of the pass, so a move between two accounts of the member still cancels. It decides `merged` by the Event and not by the UID, so a copy with the Event's UID in the same pass would be marked `merged`. And it uses
`SpaceEventMatch.occurrences`, which sp-47e8b1cf-e899-4fe2-92c8-e6d79e080a23 removes.

```diff
--- a/backend/packages/data/src/calendar/sync/boundEventPairing.ts
+++ b/backend/packages/data/src/calendar/sync/boundEventPairing.ts
@@ -8,6 +8,7 @@
 import { z } from "zod";
 import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
 import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
+import { getItemById } from "../../chokePoint/itemsStore.js";
 import { NotFoundError } from "../../errors.js";
 import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
 import { listActiveSpaceMemberships, type MembershipRole } from "../../tenancy/membershipsStore.js";
@@ -25,6 +26,13 @@
   recurrenceIds: readonly string[];
 }
 
+/** A merged copy with another UID than its Event that is the Event's source of truth. */
+export interface MergedSource {
+  uid: string;
+  spaceId: string;
+  eventId: string;
+}
+
 export interface SpaceEventMatch {
   spaceId: string;
   /** The space Event that has the UID: a series master or a single Event. */
@@ -33,6 +41,8 @@
   occurrences: ReadonlyMap<string, string>;
   /** The trashed days of the series whose trash waits for its push; none are read without a requested start. */
   trashedDays: ReadonlyMap<string, WaitingDayTrash>;
+  /** The UID is that of the member's merged copy, not the Event's. */
+  merged: boolean;
 }
 
 const uidRow = z.object({ id: z.uuid(), uid: z.string() });
@@ -98,6 +108,7 @@
   spaceId: string,
   userId: string,
   lookups: readonly UidLookup[],
+  mergedSources: readonly MergedSource[],
 ): Promise<RankedMatch[]> {
   const matches: RankedMatch[] = [];
   const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
@@ -107,6 +118,14 @@
     events.id,
     lookups.map((lookup) => lookup.uid),
   );
+  const mergedIds = new Set<string>();
+  for (const { uid, spaceId: of, eventId } of mergedSources) {
+    if (of !== spaceId) continue;
+    const item = await getItemById(client, events.id, eventId);
+    if (item === null || item.deletedAt !== null || item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true) continue;
+    found.push({ id: eventId, uid });
+    mergedIds.add(eventId);
+  }
   if (found.length === 0) return matches;
   const own = await listOwnBindingsOfEvents(
     client,
@@ -124,7 +143,7 @@
         : await listSeriesOccurrences(client, events.id, row.id, recurrenceIds);
     const trashedDays =
       recurrenceIds.length === 0 ? new Map<string, WaitingDayTrash>() : await listWaitingDayTrashes(client, row.id);
-    matches.push({ uid: row.uid, rank: row.rank, match: { spaceId, eventId: row.id, occurrences, trashedDays } });
+    matches.push({ uid: row.uid, rank: row.rank, match: { spaceId, eventId: row.id, occurrences, trashedDays, merged: mergedIds.has(row.id) } });
   }
   return matches;
 }
@@ -135,11 +154,12 @@
   userId: string,
   membership: { tenantId: string; role: MembershipRole },
   lookups: readonly UidLookup[],
+  mergedSources: readonly MergedSource[],
 ): Promise<RankedMatch[]> {
   try {
     return await runDetachedAsSystem("calendar-pairing", () =>
       runInSpace(membership.tenantId, { userId, role: membership.role }, () =>
-        withTransaction(pool, (client) => readMatches(client, membership.tenantId, userId, lookups)),
+        withTransaction(pool, (client) => readMatches(client, membership.tenantId, userId, lookups, mergedSources)),
       ),
     );
   } catch (error) {
@@ -152,11 +172,16 @@
   runDetachedAsSystem("calendar-pairing", () => listActiveSpaceMemberships(pool, userId));
 
 /** The matches of every space of the user's, the preferred first, those with equal preference in the memberships' order. */
-async function readRankedMatches(pool: Pool, userId: string, lookups: readonly UidLookup[]): Promise<RankedMatch[]> {
+async function readRankedMatches(
+  pool: Pool,
+  userId: string,
+  lookups: readonly UidLookup[],
+  mergedSources: readonly MergedSource[] = [],
+): Promise<RankedMatch[]> {
   if (lookups.length === 0) return [];
   const found: RankedMatch[] = [];
   for (const membership of await listMemberships(pool, userId)) {
-    found.push(...(await readMatchesAsMember(pool, userId, membership, lookups)));
+    found.push(...(await readMatchesAsMember(pool, userId, membership, lookups, mergedSources)));
   }
   return found.sort((a, b) => a.rank - b.rank);
 }
@@ -171,9 +196,10 @@
   pool: Pool,
   userId: string,
   lookups: readonly UidLookup[],
+  mergedSources: readonly MergedSource[] = [],
 ): Promise<Map<string, SpaceEventMatch>> {
   const found = new Map<string, SpaceEventMatch>();
-  for (const { uid, match } of await readRankedMatches(pool, userId, lookups)) {
+  for (const { uid, match } of await readRankedMatches(pool, userId, lookups, mergedSources)) {
     if (!found.has(uid)) found.set(uid, match);
   }
   return found;
--- a/backend/packages/data/src/calendar/sync/boundEventPass.ts
+++ b/backend/packages/data/src/calendar/sync/boundEventPass.ts
@@ -29,6 +29,7 @@
   uidOf,
   type PairableEvent,
   takesPlaceOf,
+  type MergedSource,
   type SpaceEventMatch,
   type UidLookup,
 } from "./boundEventPairing.js";
@@ -242,7 +243,8 @@
     uid,
     recurrenceIds: [...recurrenceIds],
   }));
-  const matches = await findSpaceEventsByUid(pool, pairing.userId, requested);
+  const mergedSources = await listMergedSources(pool, pairing.userId, pass, new Set(lookups.keys()));
+  const matches = await findSpaceEventsByUid(pool, pairing.userId, requested, mergedSources);
   const paired = new Set<RemoteEvent>();
   for (const candidate of pass.pairable) {
     const match = matches.get(uidOf(candidate.event) ?? "");
@@ -281,6 +283,30 @@
   pass.operations = pass.operations.filter((operation) => operation.kind !== "upsert" || !paired.has(operation.event));
   pass.boundOperations.sort((a, b) => boundOrder(a.change) - boundOrder(b.change));
   return null;
+}
+
+/** The member's merged copies with one of `uids` in the pass's calendars that are their Event's source of truth. */
+async function listMergedSources(
+  pool: Pool,
+  userId: string,
+  { targets }: PreparedPass,
+  uids: ReadonlySet<string>,
+): Promise<MergedSource[]> {
+  if (uids.size === 0) return [];
+  return withTransaction(pool, async (client) => {
+    const found: MergedSource[] = [];
+    for (const row of await listBoundEventRemoteStates(
+      client,
+      targets.map((target) => target.calendarItemId),
+    )) {
+      const uid = row.baseSnapshot.icalUid;
+      if (seriesRemoteIdOf(row) !== null || typeof uid !== "string" || !uids.has(uid)) continue;
+      const source = await getSourceOfTruthBinding(client, row.spaceTenantId, row.spaceEventId);
+      if (source?.userId !== userId || !source.merged || source.calendarItemId !== row.calendarItemId) continue;
+      found.push({ uid, spaceId: row.spaceTenantId, eventId: row.spaceEventId });
+    }
+    return found;
+  });
 }
 
 /** The bound master or single Event this pass deletes in the candidate's calendar whose place the candidate takes. */
@@ -436,7 +462,7 @@
       calendarItemId: target.calendarItemId,
       writable: !target.calendar.readOnly,
       privateDetails: true,
-      merged: false,
+      merged: match.merged,
     });
     const states = await listBoundEventRemoteStates(client, [target.calendarItemId]);
     const others = states.filter(
--- a/backend/packages/data/src/calendar/sync/boundEventMove.ts
+++ b/backend/packages/data/src/calendar/sync/boundEventMove.ts
@@ -170,7 +170,9 @@
   const former = copyIn(states, { calendarItemId: source.calendarItemId, spaceId, eventId });
   const next = copyIn(states, { calendarItemId: successor.calendarItemId, spaceId, eventId });
   const { icalUid } = master.properties;
-  if (next === null || typeof icalUid !== "string" || next.master.baseSnapshot.icalUid !== icalUid) {
+  const nextUid = next?.master.baseSnapshot.icalUid;
+  const isSame = nextUid === icalUid || nextUid === former?.master.baseSnapshot.icalUid;
+  if (next === null || typeof nextUid !== "string" || !isSame) {
     return moved;
   }
   move.waiting = await passOnWaitingChanges(move, source.id);
```

## Spec change

- New: `issues/items/sp-7fb7905b-f3ba-476a-89ff-0415b06e835c.md`.
- `issues/items/sp-67069851-d27d-47bf-bc7d-8823a0b392a8.md`, the line **Blocked by** gets it at its end.

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-24

## Correction (2026-12-25)

The sentence that A3-D1 needs a server without sync tokens is wrong: the test shows it in the same way on one with them (`sp-ae14697f-8dc3-4810-a02a-e5e8a6230913-proofs.md`, A3-D1). By the decision of the controller it is no known limit any more; sp-ae14697f-8dc3-4810-a02a-e5e8a6230913 repairs it.
