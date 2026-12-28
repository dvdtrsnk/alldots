# Decision: sp-641c0741-5afd-4121-aee9-d22844e15528 (a change of the day at the provider that no pass has read)

## Question

1. A member changed a day of the series at Google or Microsoft since the last pass, and the day is changed here. What does the
   push do?
2. The provider says that the series no longer has the day. Is the change `failed` at once?
3. A change of a past day waits when its series loses the day. What becomes of the item and of the change?
4. A push stopped after it had written an exception, and the item was trashed since. Whose is the exception a pass then reads?
5. Which files and paragraphs are missing in `## Touches`?

Read against `3c574aaa4` and the implementer's worktree on `dd924f460`. The states of questions 1, 2 and 4 were run in tests that
are not committed, with the Google adapter against a stand-in with instances, in a space and in a personal calendar.

## Decisions

### 1. An unread change of the day

- Write the exception: rejected. Google and Microsoft keep a version per day, so the unchanged series says nothing, and the write
  replaced the member's own change with nothing told.
- Refuse it and wait for a pass, as CalDAV makes it wait already: adopted, for a change and a restore. A trash is sent at once: it
  wins over a change of the provider everywhere in this sync.

The changed adapters refuse nothing for good that worked before. An override sent again after a lost answer waits for one pass,
which finds the exception, and ends as sent or merged; a day changed twice or moved here is written as before. The record
sp-3120eedf-cf3f-4b66-8093-482ad268fe21 agrees: an occurrence hidden together with its series does not differ from it, one hidden
alone waits for the pass that stores it. It names the same files and is blocked by this issue, so it is not changed.

### 2. A day the provider no longer has

Adopted, and extended to the personal calendar. There the push was `failed` at once, and the next pass, which this issue makes
trash the item, tells only changes that wait: a member who had excluded the day at Google lost the change with no word. The same
happens to a day the member moved to another day at Google, which the adapter does not find at its old start either: the pass
wrote the provider's version over the change. Waiting for one pass gives both their ordinary end. The pass must have begun to read
after the change had to wait, or it can miss what the provider refused for. A restore does not wait: a day the series had excluded
before comes back by no pass. Nor does a trash: it writes an exception date of the series and needs no occurrence at that start.

### 3. A past day

Adopted in substance. "As above, a past item included" would say that a past item is cancelled, against the row before it. The row
now says it plainly: the item is cancelled or trashed, or stays when it is past, and the change is told in both cases.

### 4. An exception of a trashed item

Adopted, with the two conditions the code has: the trash still waits for its push, and the exception has the item's content. Any
other exception of that day is the provider's.

### 5. Files

Adopted. The isolation file is named by its path.

### Limits

Accepted and written into the record; none loses something silently on an ordinary path.

- CalDAV sends several changed days of a series one per pass. Nothing is lost.
- A stop between the provider's write and the store, and the day changed back before a pass: in a space the pass brings the
  written change back. The implementer described only the exception that stays; the item changes too, so the record says so.
- The same stop, and the push of the trash before a pass: the test ended with a new live item. Whether Google keeps an exception
  of an excluded day is not documented. Nothing is lost, the item can be trashed again. A trash of a day the member changed at
  Google unread meets the same question.
- A later edit of a past day the series has lost, in a personal calendar: as today.

## Exact changes

### sp-641c0741-5afd-4121-aee9-d22844e15528

Old:

```text
   | the series' version moved at the provider | waits for a pass, as sp-da947f17-ffba-4161-a46f-5656ba6844d7 defines it for a personal calendar |
```

New:

```text
   | the series' version moved at the provider, or that day has a change of its own there that no pass has read | waits for a pass, as sp-da947f17-ffba-4161-a46f-5656ba6844d7 defines it for a personal calendar; the second case holds in a personal calendar too, for Google and Microsoft keep a version per day. A trash does not wait for it and wins over the provider's change, as today |
```

Added:

```text
   | a change that is neither a trash nor a restore, of a day the provider says the series no longer has at that start, for the member excluded it there or moved it to another day | waits for one applied pass that began to read the calendar after the change first had to wait, in a personal calendar too: the pass takes the day off here as well (point 2) or brings its exception, which the change is merged with. `failed` only when the pass did neither. A trash of such a day is sent at once, as an exception date of the series |
```

Old:

```text
   same item. An item without a state that names no `occurrenceDate` was held by a calendar: its changed content waits for
   one applied pass of the source (`seriesChanged`), which may still store the provider's exception, and is then sent as a
   new exception, for the calendar that held it is no longer the source. A run of the push that no such pass came before
   sends nothing and leaves it waiting. Another member's calendar gets nothing from us; it sees the change through its own
   provider.
```

New:

```text
   same item, also when the item was trashed since and its trash still waits for its push: the exception, which has the
   item's content, is then the trashed item's, and the push of the trash deletes it. An item without a state that names no
   `occurrenceDate` was held by a calendar: its changed content waits for one applied pass of the source
   (`seriesChanged`), which may still store the provider's exception, and is then sent as a new exception, for the
   calendar that held it is no longer the source. A run of the push that no such pass came before sends nothing and
   leaves it waiting. Another member's calendar gets nothing from us; it sees the change through its own provider.
```

Old:

```text
   | its day is gone and a change of it waits for its push | as above, and told as lost as sp-da947f17-ffba-4161-a46f-5656ba6844d7 defines it | the same |
```

New:

```text
   | its day is gone and a change of it waits for its push | the item as in the two rows above: `cancelled`, or unchanged when it is past. The change is told as lost in both cases, as sp-da947f17-ffba-4161-a46f-5656ba6844d7 defines it | the item as in the two rows above: to the trash, or unchanged when it is past. The change is told as lost in both cases |
```

Old:

```text
   takes the item over. Simple and raw rules are covered. A day that comes back to the series later stays cancelled
   (documented limit).
```

New:

```text
   takes the item over. Simple and raw rules are covered.

   Documented limits of both points:
   - A day that comes back to the series later stays cancelled.
   - On CalDAV the days of a series share one version, so several changed days of it are sent one per pass.
   - A push wrote an exception and stopped before the member's tenant stored it, and no pass has read it yet. When the
     day is then changed back to its series, a space sends nothing and the next pass brings the written change back to
     the item. When the item is then trashed and the push of the trash runs first, Google may keep the exception next to
     the excluded day, and the next pass brings it as a new item. The same holds for a day the member changed at Google
     that is trashed here before a pass has read the change.
   - In a personal calendar an edit made later on a past day the series has lost is sent where the provider takes it, as
     today.
```

Old:

```text
  `personalSeriesDays.ts` (split from `eventPushJob.ts`)
```

New:

```text
  `personalSeriesDays.ts` (split from `eventPushJob.ts`); `adapters/google/googleCalendarAdapter.ts`,
  `adapters/google/googleCalendarMapping.ts` and `adapters/graph/graphCalendarAdapter.ts` (a new override does not replace
  a change of the day)
```

Old:

```text
  that a lost change of a day without an exception is not told), and the calendar job cases of the tenant isolation suite
  if a job gains a write; in `testSupport/` `boundEventWorld.ts`, `accountCalendarFixture.ts`, `calendarHttpProviders.ts`
```

New:

```text
  that a lost change of a day without an exception is not told), `googleCalendarAdapter.test.ts`,
  `graphCalendarAdapter.test.ts`, `boundCalendarSyncRaces.test.ts`, and the calendar job cases of the tenant isolation
  suite (`backend/services/alldots-api/src/__tests__/tenantIsolationJobs.test.ts`) if a job gains a write; in
  `testSupport/` `boundEventWorld.ts`, `accountCalendarFixture.ts`, `calendarHttpProviders.ts`
```

Old:

```text
  event writes to the space Event", in "A change that waits for its push" the sentence on what the notification of a lost
  change leaves out, and, in *Writing a bound Event through*, the paragraphs on the intent, on the fields
  sent and "Not pushed", and "A restore of the Event before its trash is settled"; in *Internet account calendar sync*
  **Apply**
```

New:

```text
  event writes to the space Event", "A pass applies the cancellations of exceptions first", in "A change that waits for its
  push" the sentence on what the notification of a lost change leaves out, and, in *Writing a bound Event through*, the
  paragraphs on the intent, on the fields sent and "Not pushed", and "A restore of the Event before its trash is
  settled"; in *Internet account calendar sync* **Apply** and, in **Write-back**, the paragraph "A refused write of one
  day of a series"
```

Added:

```text
- With the Google adapter, in a space and in a personal calendar: the member renames a day at Google, moves it to another
  day, or excludes it, no pass has read that, and the day is changed here. Nothing is written before a pass. After it, a
  renamed or moved day has both changes, and a field both changed is the provider's and told. An excluded day is
  `cancelled`, or in the trash, and its change is told once. The Microsoft adapter refuses to make an override of an
  occurrence that is an `exception`. A day only sent again, changed here twice or moved here arrives as before.
- A push stops after the provider's write, the item is trashed, and a pass runs before the push of the trash: there is no
  second item, and the exception is gone at the provider.
- A change of a past day waits when its series loses the day: the item stays as it is and the change is told once, in a
  space and in a personal calendar.
```

## Actor and model

Actor: `claude-delegated-by-david`, under the Autonomy section of `issues/README.md`. Model: `claude-opus-5-6`.
Date: 2026-12-23.
