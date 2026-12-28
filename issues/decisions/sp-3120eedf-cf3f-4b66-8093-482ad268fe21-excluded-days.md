# Decision: sp-3120eedf-cf3f-4b66-8093-482ad268fe21 (excluded days that are seen for the first time)

## Question

The decision of the same day on details seen for the first time says that the rule and the excluded days are no change where the
space Event repeats already. An independent review of the implementer's branch proved a loss with integration tests: a hidden
copy without a rule became the source, the organizer cancelled one day while it was hidden, and after the access came back the
space kept the day, and its next push brought the day back at the provider for every guest. The implementer asks that the
excluded days of the answer are added to those of the space Event.

Read against `15a4e7a97`, the implementer's branch, and tried there in throwaway integration tests that are not committed.

## Decisions

### 1. The excluded days of the answer are added to the space's own

Options:

- **Keep the wording:** neither the rule nor the excluded days are a change. Rejected: it causes the proved loss.
- **Let the answer's list replace the space's.** Rejected: the days that only the space excluded come back for its members.
- **Take the rule and the days as a change.** Rejected: a rule changed in the space is replaced by the old one, and nobody is told.
- **Add the days of the answer to the space's own, for an `observer`'s copy too.** Rejected for the `observer`: nothing is written to
  the space Event at pairing, and a day this member alone took off their copy would go for everybody.
- **Add them for the source only.** **Adopted.**

The rule alone stays no change. An excluded day is the deletion of one day, and from here on this calendar is the one
the space Event follows.

- **The union.** `mergeExceptionDates` merges day by day. With an empty list as the base it keeps every day of the answer and every
  day of the space. Tried in a pass and in a push that read the day: both lists end with both days, and so does the provider's after
  the next push.
- **Zone and form.** The schedule is never hidden, so the zone is known. Each entry gets the start time the series has after the
  merge. Tried with a new time of the space that waited: both days came out at the new time.
- **An occurrence of the space on the day.** It is cancelled, its content stays, and a waiting change of it is told, as for any day
  the provider excludes (`cancelGoneDays`). Tried: only the occurrence of the excluded day was cancelled. A restore of the day that
  waits for its push goes on.
- **A day the space restored.** Where the provider still excludes it, it is excluded again. So is a day that the member's copy lacked
  already when it was paired. Nothing stored tells either from a day cancelled later. Accepted and named as a limit: the item stays
  and the day can be restored again, while a cancelled day that comes back reaches every guest and nobody is told.
- **An `observer`'s copy** brings neither, as before. Another calendar is the source then, and it brings the day itself.

### 2. A push that does not read first still brings the day back

The rule of 1 takes effect where the details are read. A push whose stored ETag is still the provider's writes without a read, and a
new role of the member need not change the event's ETag. The stored version has neither a rule nor excluded days, so the write names
the space's rule and list. Tried with the stored ETag:

| Push after the access came back, before a pass | Provider afterwards |
| --- | --- |
| a new title of the bound series | the cancelled day is back |
| the trash of the series' first day | the series has no rule any more: every other day is gone for every guest |
| the trash of another day | nothing is written, and the push counts as sent |
| a new time of a personal series first seen hidden | the series has no rule any more |

Options:

- **Name it as a limit**, as for a title. Rejected: a whole series can be lost for every guest, and nobody is told.
- **Let every push wait for a pass.** Rejected: a push of the Event's own content can merge at once with the version it reads.
- **Read before the write.** **Adopted.**

While the stored version says that the details were hidden, a push reads the provider's version before it writes, and takes one whose details it sees for a new version. A push of one day of a bound series then waits for the next pass, which it does
already when the series changed. A push that takes a day off waits also while the rule is still hidden, since its write would
name none. Tried with a small change of the push files: every row of the table keeps the rule and the cancelled day, the trashed days are
written after the pass, and the five test files of the bound sync, the move and the two pushes pass.

A push cannot tell when an event whose details had been seen before needs such a read, because its stored version does not say
that they were hidden since. The record names a title as that limit already, and now names an excluded day with it.

### 3. Excluded days in an answer without a rule

Both adapters take cancelled occurrences for excluded days, also of a series they read no rule of. Google's full listing sends the
cancelled occurrences, and its incremental listing asks for them only when the series has a rule. So one hidden answer can name the
days and the next one none. Tried with the fake adapter: the space's own excluded day came back for all members. The days stored that
way would also keep the union of 1 from adding them.

Options:

- **Keep the days that were stored when a later answer names none.** Rejected: the days of a copy that is only an `observer`'s then
  stay in its stored version, and the union of 1 does not add them later.
- **Neither apply nor store excluded days of a hidden answer without a rule.** **Adopted.** They are read with the rule.

### 4. Touches

`boundEventPushContext.ts` decides whether the provider still holds the stored version (`isStoredVersion`). No other open issue names
it. The other files are named already.

## Exact changes

### sp-3120eedf-cf3f-4b66-8093-482ad268fe21

Old:

```text
   | the recurrence rule and the excluded days, when the answer of a series known here has no rule | the stored ones stay, also where the series is read to tell whether a deleted exception was set back |
```

New:

```text
   | the recurrence rule and the excluded days, when the answer has no rule | the stored ones stay, also where the series is read to tell whether a deleted exception was set back. Where the stored version has no rule, or there is no stored version, excluded days that such an answer names are neither applied nor stored: a provider may name them in one answer and leave them out of the next |
```

Old:

```text
   | the account sees the details of a bound event for the first time: the stored version says that they were hidden | a title, place, description or link is no change of the provider where the space Event has another value than the stored version, and none of them is one in an `observer`'s copy that was stored without any of the four. When the stored version has no recurrence rule, the rule and the excluded days are no change where the space Event repeats already, and never in an `observer`'s copy. The space keeps its own until the provider changes them next. Everything else is applied as today. This holds in a pass and in a push that reads the details, for a copy that became the source in any way, and for a visible event that takes the place of such a version |
```

New:

```text
   | the account sees the details of a bound event for the first time: the stored version says that they were hidden | a title, place, description or link is no change of the provider where the space Event has another value than the stored version, and none of them is one in an `observer`'s copy that was stored without any of the four. When the stored version has no recurrence rule, the rule is no change where the space Event repeats already, whose excluded days then get those of the answer besides their own; in an `observer`'s copy neither the rule nor the excluded days are ever one. The space keeps its own until the provider changes them next. Everything else is applied as today. This holds in a pass and in a push that reads the details, for a copy that became the source in any way, and for a visible event that takes the place of such a version |
   | a push while the stored version says that the details were hidden, that of a personal Event included | it reads the provider's version before it writes, also when the provider's ETag is the stored one. When the account sees the details by then, a push of the Event's own content merges with them, by the row above or, for a personal Event, as today; a push of one day of a bound series writes nothing and waits for the next pass, as when the series changed at the provider. A push that takes a day off a series also waits so while the stored version has no rule |
```

Old:

```text
  `boundEventDayPush.ts` (the stored versions a push of one day writes), `eventPushEndpoint.ts` (a push's read of the
  provider's version, and of the series of a deleted exception)
```

New:

```text
  `boundEventPushContext.ts` (which provider's version a push takes for a new one), `boundEventDayPush.ts` (the stored
  versions a push of one day writes, and when it waits), `eventPushEndpoint.ts` (a push's read of the provider's version,
  and of the series of a deleted exception)
```

Old:

```text
- As limits in that document too: Microsoft's roles that hide details of events that are not private, since the calendar does not
  name the member's role; a title changed at the provider while it was hidden, when a push of a title runs after the access came
  back and before the next pass; details changed at the provider before the account saw them for the first time, which cannot be
  told from unchanged ones: where the space keeps its own, nobody is told, and the next push of the Event may write the space's
  over them; and a `reader` who is a guest of the event, whom Google may show the details that are treated
  as hidden here.
```

New:

```text
- As limits in that document too: Microsoft's roles that hide details of events that are not private, since the calendar does
  not name the member's role; a title changed, or a day excluded, at the provider while the details were hidden, of an event
  whose details had been seen before, when a push of the title or of the schedule runs after the access came back and before
  the next pass; a day the space has and the provider's series leaves out when its rule is seen for the first time, because
  the space restored it or because the member's copy lacked it already when it was paired: it is excluded in the space too;
  details changed at the provider before the account saw them for the first time, which cannot be told from unchanged ones:
  where the space keeps its own, nobody is told, and the next push of the Event may write the space's over them; and a
  `reader` who is a guest of the event, whom Google may show the details that are treated as hidden here.
```

Added:

```text
- A day that the provider excluded from such a series while the source's copy was hidden is taken off the space's series when
  it is seen, in a pass and in a push, and an occurrence of the space on that day is cancelled as on any day the provider
  excludes. The space's own excluded days stay.
- A push reads such details also when the provider's ETag is still the stored one: a day the provider excluded stays excluded
  there. A new time of a personal series first seen hidden leaves the series its rule at the provider.
- A trashed day of a bound series first seen hidden, its first day included, is taken off at the provider after a pass has read
  the rule, and the rule stays there. Until then the push writes nothing.
- With the Google and with the Microsoft adapter, the excluded days that a hidden answer without a rule names are not stored,
  and a later answer without them brings no excluded day of the space back.
```

## Actor and model

Actor: `claude-delegated-by-david`, under the Autonomy section of `issues/README.md`. Model: `claude-opus-5-6`.
Date: 2026-12-24.
