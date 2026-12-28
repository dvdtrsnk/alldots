# What the full reading after a stopped pass meets

Correction of `sp-1ca41df3-c8b4-4540-a1ea-c9cdc671bb94` ([shared-spaces-10 30/32]): Task 1 and 3, `## Touches`, the scope and the acceptance criteria. Asked by the implementing thread after its isolation pass.

## Question

1. The full reading after a stopped pass reads every resource. When two of them hold an Event with the same UID, the answer names it twice and `parseCalendarChanges` refuses it. Then the claim stays, and the account is never synced again. Which of the two counts?
2. The implementing thread proposed for each Event "the resource it is stored from, else the first". Is this choice stable from pass to pass, also when the first resource disappears?
3. The full reading asks for 50 resources at once. When their answer is over the cap of 10 MiB it is refused, with the same end. The implementing thread asks for it again in halves. What becomes of one resource that is over the cap alone?
4. The answer can hold an older version of what is stored by now. A series was trashed and restored here while the pass read, both changes were sent, and the older answer bound it again; the next pass found it gone and cancelled it for every member. The implementing thread
   leaves out a version that is stored already. Can this leave out for good a day that a stopped pass did not read?

## What was found

- The refusal is as described. A first reading of such a calendar is refused today too, on a server with and without a sync token.
- The choice is stable when the first resource disappears: the other one is not stored, so every pass that compares the ETags reads it, and its Events take the place.
- It is not stable while both are there. An ordinary pass reads only the resource the Events are not stored from, because it counts as new. The choice is made among the resources read, so the Events go to the other resource in every such pass, as they do today. A change
  made here and sent to one resource is then taken back by the reading of the other, and nobody is told.
- Chosen for each Event alone, a day can come from one resource and its series from the other: a day that the member set back came back from the copy.
- One resource over the cap stops the account, today and with the proposal: `fetchChanges` fails as a whole, also in an ordinary pass and with a sync token. A resource of 12 MiB with an attachment is enough.
- Leaving out stored versions loses no day. Each Event has a state of its own, and its ETag is stored in one statement with its snapshot (`upsertEventRemoteState`, `insertBoundEventRemoteState`). A stopped pass stored the series with the new ETag of the resource; an
  unread day has no state, or one with the former ETag, so neither is a stored version. A push writes the ETag into the state of the Event it sent only, and one that merged a series with unread days keeps the former ETag (`mergedEtagOf`). The comparison has to be made for
  each Event: by the series or the resource it would lose the day.

## Options considered

1. *The proposed choice, in the full reading only.* Rejected: it ends the refusal, not the loss, which the same few lines can end.
2. *Refuse the calendar with a message to the member.* Rejected: one copied event would stop the sync of the account.
3. *Store both.* Rejected: an Event is stored under its UID, so this is a change of the stored key.
4. *All Events of one UID from one resource, the one they are stored from, for as long as the calendar has it.* Chosen.
5. *The same strictness for a delta of a sync token.* Rejected: such a delta names only what changed, so the Events do not change their
   resource in every pass. An answer there chooses among the resources it read, so none is refused. When it read only the one
   the Events are not stored from, that one counts and they are stored from it after that, once for each change.
6. For one resource over the cap: *let it stop the account* was rejected, as one attachment would end the sync of every calendar of the account. *Count it as not answered* was rejected, as the cursor would not go on and every pass would load it again. *Treat it as a
   resource that cannot be read.* Chosen: its stored Events stay, and with a sync token it is asked for again only when it changes.

## Reason

The change lies in `fetchChanges` of `adapters/caldav/caldavAdapter.ts`, `fetchResources` of `caldavClient.ts` and the answer in `calendarAccountSyncJob.ts`, which no other open issue of the epic touches. It is needed for the claim of this issue to end, and it uses what `reconcileByEtags` knows already: which resources are listed, which were read, and
where each Event is stored from.

## Proof

Temporary tests, on the code of the implementing thread at `d3b0968e3`. "Today" is the adapter of `b1317b7f9`.

| Tests | Today | The proposed choice | The chosen one |
|---|---|---|---|
| Adapter, 9 cases | 9 fail | 9 fail | 9 pass |
| A change made here is still there after four passes, personal calendar | not run | fails: the place goes back to the former value and nobody is told | passes |
| One resource of 12 MiB among others, with and without a sync token, 2 cases | not run; one resource alone is handled as in the next column | 2 fail | 2 pass; the one over the cap was answered as a text that holds no calendar |

The implementing thread's own tests cover the older version of a day, the trash and restore during a reading, and the halves.

The change that was tried. It is no part of the issue; an implementer is free to find a better one.

```diff
--- a/caldavAdapter.ts
+++ b/caldavAdapter.ts
@@ -93,10 +93,6 @@
   return parsed;
 }

-function eventsOf(resources: readonly ParsedResource[]): RemoteEvent[] {
-  return resources.flatMap((resource) => resource.events);
-}
-
 /** The address an href is compared by: a server may percent-encode a path differently from one answer to the next. */
 function resourceKey(href: URL): string {
   try {
@@ -127,19 +123,35 @@
   return resources;
 }

+/** The resource each UID is stored from: that of its series or single Event, else of one of its overrides. */
+function homesOf(known: readonly RemoteEventRef[]): Map<string, string> {
+  const homes = new Map<string, string>();
+  for (const { remoteId, href } of known) {
+    if (href === null) continue;
+    const uid = parseOverrideRemoteId(remoteId)?.[0];
+    if (uid === undefined || !homes.has(uid)) homes.set(uid ?? remoteId, resourceKey(new URL(href)));
+  }
+  return homes;
+}
+
 /**
- * The Events of the resources, each once: of two resources with the same UID, which a client's copy can leave in one
- * calendar, the one the Event is stored from counts, else the first.
- */
-function eventsOnce(resources: readonly ParsedResource[], stored: ReadonlyMap<string, KnownResource>): RemoteEvent[] {
-  const events = new Map<string, RemoteEvent>();
-  for (const { href, events: held } of resources) {
-    const storedIds = stored.get(resourceKey(new URL(href)))?.remoteIds ?? [];
-    for (const event of held) {
-      if (!events.has(event.remoteId) || storedIds.includes(event.remoteId)) events.set(event.remoteId, event);
-    }
+ * The Events of the resources, those of one UID from one resource: the one they are stored from, else the first.
+ * `isKept` says of a resource that was not read that its stored Events stay as they are.
+ */
+function eventsOnce(
+  resources: readonly ParsedResource[],
+  known: readonly RemoteEventRef[],
+  isKept: (key: string) => boolean = () => false,
+): RemoteEvent[] {
+  const homes = homesOf(known);
+  const chosen = new Map<string, ParsedResource>();
+  for (const resource of resources) {
+    if (resource.events.length === 0) continue;
+    const home = homes.get(resource.uid);
+    if (home !== undefined && isKept(home)) continue;
+    if (!chosen.has(resource.uid) || resourceKey(new URL(resource.href)) === home) chosen.set(resource.uid, resource);
   }
-  return [...events.values()];
+  return [...chosen.values()].flatMap(({ events }) => events);
 }

 /**
@@ -179,12 +191,12 @@
   }
   const { resources: answers, unread } = await fetchResources(session, url, changed);
   const resources = parseResources(answers);
-  const upserts = eventsOnce(resources, stored);
-  const upserted = new Set(upserts.map((event) => event.remoteId));
   const read = new Set([
     ...resources.map((resource) => resourceKey(new URL(resource.href))),
     ...answers.filter((resource) => holdsNoEvent(resource.text)).map((resource) => resourceKey(resource.href)),
   ]);
+  const upserts = eventsOnce(resources, known, (key) => listedKeys.has(key) && !read.has(key));
+  const upserted = new Set(upserts.map((event) => event.remoteId));
   const deletions = new Set<string>();
   for (const [key, resource] of stored) {
     if (listedKeys.has(key) && !read.has(key)) continue;
@@ -207,7 +219,7 @@
   const { resources, unread } = await fetchResources(session, url, hrefs);
   return {
     full: true,
-    upserts: eventsOf(parseResources(resources)),
+    upserts: eventsOnce(parseResources(resources), known),
     deletions: [],
     nextSyncState: unread > 0 ? COMPARE_AGAIN : version,
   };
@@ -237,7 +249,7 @@
         const cancelled = resources.filter((resource) => resource.events.length === 0);
         return {
           full: false,
-          upserts: eventsOf(resources),
+          upserts: eventsOnce(resources, options.known),
           deletions: cancelled.flatMap(({ href }) => stored.get(resourceKey(new URL(href)))?.remoteIds ?? []),
           nextSyncState: { syncToken: unread > 0 ? cursor.syncToken : delta.syncToken, ctag: calendar.ctag },
         };
```

The cases of the adapter, in `caldavAdapter.test.ts`, in the block of the server like Purelymail:

```ts
    describe("two resources", () => {
      const run = async (steps: (() => void)[], claimed: boolean[] = []) => {
        const caldav = adapter();
        let known: RemoteEventRef[] = [];
        const seen: string[] = [];
        for (const [index, step] of steps.entries()) {
          step();
          const work = await calendarNamed(caldav, "Work");
          const refs = claimed[index] ? known.map((ref) => ({ ...ref, etag: null })) : known;
          const { upserts, deletions } = await caldav.fetchChanges(work, { syncToken: null, ctag: null }, fetchOptions(refs));
          const ids = upserts.map((event) => event.remoteId);
          if (new Set(ids).size !== ids.length) { seen.push("REFUSED"); continue; }
          known = [...known.filter((ref) => !ids.includes(ref.remoteId) && !deletions.includes(ref.remoteId)), ...refsOf(upserts)];
          seen.push(known.filter((ref) => ref.remoteId.includes("lunch") || ref.remoteId.includes("standup")).map((ref) => `${ref.remoteId.startsWith("[") ? "day" : ref.remoteId.split("-")[0]}@${ref.href?.split("/").pop()}`).sort().join(" "));
        }
        return seen;
      };
      const none = () => {};
      const copy = () => void server.putResource("work", "copy.ics", singleIcs("lunch-uid", "Copy"));
      const S1 = "day@standup.ics lunch@lunch.ics standup@standup.ics";
      const S2 = "day@standup.ics lunch@copy.ics standup@standup.ics";
      it("ordinary passes keep the resource", async () => expect(await run([none, copy, none, none, none])).toEqual([S1, S1, S1, S1, S1]));
      it("a full reading between ordinary ones keeps it", async () => expect(await run([none, copy, none, none, none, none], [false, false, true, false, true, false])).toEqual([S1, S1, S1, S1, S1, S1]));
      it("the first resource disappears", async () => expect(await run([none, copy, () => void server.deleteResource("work", "lunch.ics"), none, none], [false, false, false, false, true])).toEqual([S1, S1, S2, S2, S2]));
      it("the first resource disappears before a full reading", async () => expect(await run([none, copy, () => void server.deleteResource("work", "lunch.ics"), none], [false, false, true, false])).toEqual([S1, S1, S2, S2]));
      it("both there at the first pass", async () => { const seen = await run([copy, none, none]); expect([S1, S2]).toContain(seen[0]); expect(new Set(seen).size).toBe(1); });
      it("the first one's Event becomes a task", async () => expect(await run([none, copy, () => void server.putResource("work", "lunch.ics", TODO_ICS), none])).toEqual([S1, S1, S2, S2]));
      it("a day that only the copy still changes does not come back", async () => {
        const T1 = "lunch@lunch.ics standup@standup.ics";
        expect(await run([none, () => void server.putResource("work", "copy.ics", STANDUP_ICS), () => void server.putResource("work", "standup.ics", withoutLastVevent(STANDUP_ICS)), none, none], [false, false, true, true, false])).toEqual([S1, S1, T1, T1, T1]);
      });
      it("the copy changes", async () => expect(await run([none, copy, () => void server.putResource("work", "copy.ics", singleIcs("lunch-uid", "Copy 2")), none])).toEqual([S1, S1, S1, S1]));
    });
    it("sync token server: first full fetch", async () => {
      server.syncTokensSupported = true; server.ctagSupported = true;
      server.putResource("work", "copy.ics", singleIcs("lunch-uid", "Copy"));
      const caldav = adapter();
      const { upserts } = await caldav.fetchChanges(await calendarNamed(caldav, "Work"), null, fetchOptions());
      expect(upserts.map((e) => e.remoteId).filter((id) => id === "lunch-uid")).toEqual(["lunch-uid"]);
    });
```

The case of one resource over the cap, in the same block:

```ts
    it.each([{ syncToken: false }, { syncToken: true }])("one resource over the cap stops nothing ($syncToken)", async ({ syncToken }) => {
      server.syncTokensSupported = syncToken; server.ctagSupported = syncToken;
      const caldav = adapter();
      const first = await caldav.fetchChanges(await calendarNamed(caldav, "Work"), null, fetchOptions());
      const attachment = `ATTACH;ENCODING=BASE64;VALUE=BINARY:${"QUJD".repeat(3 * 1024 * 1024)}`;
      server.putResource("work", "lunch.ics", singleIcs("lunch-uid", "Lunch").replace("END:VEVENT", `${attachment}\r\nEND:VEVENT`));
      server.putResource("work", "dinner.ics", singleIcs("dinner-uid", "Dinner"));
      const work = await calendarNamed(caldav, "Work");
      const known = refsOf(first.upserts);
      const change = await caldav.fetchChanges(work, first.nextSyncState, fetchOptions(known)).catch((e: unknown) => String(e));
      const full = await caldav.fetchChanges(work, null, fetchOptions(known)).catch((e: unknown) => String(e));
      const short = (c: typeof change) => (typeof c === "string" ? c : { ids: c.upserts.map((e) => e.remoteId).sort(), deletions: c.deletions });
      expect([short(change), short(full)]).toMatchObject([{ deletions: [] }, { deletions: [] }]);
      expect(JSON.stringify([short(change), short(full)])).not.toContain("lunch");
    });
```

The case of a whole pass, in the new file of the stopped pass:

```ts
    it("keeps a change made here while a copy is in the calendar", async () => {
      const s = await twoResources();
      const { rows } = await admin.query<{ id: string }>("SELECT event_item_id AS id FROM event_remote_state WHERE remote_id = 'lunch-uid' AND tenant_id = $1", [s.bound.a.tenantId]);
      const id = rows[0]?.id;
      if (id === undefined) throw new Error("no lunch");
      s.server.putResource("work", "a-copy.ics", LUNCH);
      await s.pass();
      await s.edit(id, { place: "Room Z" });
      const push = await s.push(id);
      const seen: unknown[] = [];
      for (let i = 0; i < 4; i += 1) { await s.pass(); seen.push((await s.properties(id)).place); }
      expect({ push, seen, told: await s.told() }).toEqual({ push, seen: ["Room Z", "Room Z", "Room Z", "Room Z"], told: 0 });
    });
```

## Spec change

`issues/items/sp-1ca41df3-c8b4-4540-a1ea-c9cdc671bb94.md`:

- Task 1: the parts "The full reading finishes and undoes nothing" and "Two resources with one UID", each with its table.
- Task 3: the document names the response cap and two resources with one UID.
- Touches: `caldavAdapter.ts` (`putEvent`, and the answers of `fetchChanges` for an Event that two resources hold), `caldavClient.ts` (`fetchResources`), `caldavHttp.ts` (the error of the cap), and in `calendarAccountSyncJob.ts` the answer of `fetchChanges`.
- In scope: the pass after a stopped one can finish. Out of scope: showing both resources.
- Six acceptance criteria.

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-24
