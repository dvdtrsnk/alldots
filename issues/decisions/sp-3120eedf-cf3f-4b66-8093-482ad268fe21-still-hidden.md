# Details that are still hidden when a push or a move meets them

Correction of `sp-3120eedf-cf3f-4b66-8093-482ad268fe21` ([shared-spaces-10 14/15]), after the corrections in
`sp-3120eedf-cf3f-4b66-8093-482ad268fe21.md` and `sp-3120eedf-cf3f-4b66-8093-482ad268fe21-excluded-days.md`.

## Question

The implementer compared a full table of states with the record and found six places where it was silent or could be read in
two ways:

1. A provider may name the recurrence rule while it still hides the rest.
2. The source may move from a copy whose details nobody had seen to the member's other copy, which shows them.
3. A day taken off a series waits for the rule. Read as the wait for a changed series, it counts attempts and becomes a
   `conflict` after five passes that still find the rule hidden.
4. A move of a personal Event may delete the event and make it anew, which loses what nobody has seen.
5. A deleted exception of a series whose rule nobody has seen has no rule that tells whether it was set back.
6. Three proposed limits: (a) a stop between the space's transaction and the member's at a first sight; (b) a push that writes
   the space's title or rule over details the provider still hides; (c) the role of an invited member whose copy is hidden.

## Options

1. A rule named beside hidden details:
   - *Apply it as today.* Rejected: it replaces the space's rule by another spelling and drops the days the space excluded.
   - *Leave it out until everything is seen.* Rejected: the member's rule and excluded days would be ignored although shown.
   - *Judge it as a rule seen for the first time.* Chosen, in a row of its own, because the first-seen row speaks only of details
     the account sees.
2. A move to a visible copy:
   - *Compare the visible details as changes.* Rejected: they would replace a waiting title that the member never changed.
   - *Compare them as details seen for the first time.* Chosen: it is the rule for a visible event in the same calendar.
3. The wait for the rule:
   - *Count each pass as an attempt.* Rejected: the day would never be taken off, against the acceptance criterion.
   - *Queue a pass at each wait.* Rejected: a pass that finds the rule hidden would queue the next one without an end.
   - *Count nothing and queue one pass.* Chosen: each later pass of the account looks again.
4. A move that makes the event anew:
   - *Send what is known.* Rejected: a series becomes a single event and its title is lost.
   - *Refuse it.* Chosen: the event stays where it is, and the push says `unsupported`.
5. A deleted exception with no rule to read:
   - *Set the day back to its series.* Rejected: a cancelled day would be shown as taking place.
   - *Count it as a cancelled day.* Chosen, as a named limit: with the two providers that hide details, a deleted exception is
     nearly always a cancelled day.
6. The write over details that are still hidden (b):
   - *A limit.* Rejected: the stored version is empty there, so every push would send the space's title, and for a series its
     rule, over what nobody saw. The organizer and the guests would lose it without a trace. That one provider documents a
     refusal does not protect the calendars of the other.
   - *Wait until the details are seen.* Rejected: they may never be. A series whose push stays pending also keeps the pushes of
     its days from being marked as read, so each of them would queue a pass again and again.
   - *Refuse at once with `unsupported`.* Rejected: a retry can still succeed when the access comes back meanwhile, or when the
     next pass completes a move that had stopped.
   - *Refuse, counted as an attempt.* Chosen: it ends as a refusal by the provider itself does.

   A stop at a first sight (a) and the role of a hidden copy (c):
   - *Build a repair.* Rejected: (a) needs a change of the same value in the short time before the next pass, and (c) would let a
     pass change a role that is set at pairing.
   - *Name them as limits.* Chosen: neither overwrites anything at the provider.

## Decision

All points are adopted except 6 (b), which becomes a guard instead of a limit. While nobody has seen the details of an event and
the provider still hides them, a push takes what the answer shows and writes nothing over the rest. The change stays in the
space or in the personal Event, and the push ends `failed` after its attempts. A deletion is still sent, and so is a day taken
off a series whose rule is known, by a write that names no other change.

A write therefore happens only once the details are seen, so a push no longer ends the mark on the stored version. For an event
whose details had been seen before, a write over a hidden version stays a limit: it sends only the fields that were changed.

The table of the Task now has one row for each case of a push, and one row for a rule that an answer names. `## Touches` names
the two stores that hold the wait of point 3.

## Reason

The program epic asks that nothing of a user's data is lost or exposed. A refused push loses nothing: both sides keep what they
have, and the member sees that the change was not sent. An overwritten title or rule cannot be brought back.

The guard was tried in a build that is not committed, on the implementer's commit `6239dc50d`: of 324 tests in five suites, 318 passed. The
six that failed assert the behavior that the guard replaces. The other points were checked by reading that branch's code.

## Exact changes

### sp-3120eedf-cf3f-4b66-8093-482ad268fe21

Old:

```text
   | its schedule, its deletion, the alert, and its excluded days when the answer has a rule | applied as today |
```

New:

```text
   | its schedule, its deletion and the alert | applied as today |
```

Old:

```text
   | the recurrence rule and the excluded days, when the answer has no rule | the stored ones stay, also where the series is read to tell whether a deleted exception was set back. Where the stored version has no rule, or there is no stored version, excluded days that such an answer names are neither applied nor stored: a provider may name them in one answer and leave them out of the next |
```

New:

```text
   | the recurrence rule and the excluded days, when the answer hides the details and has no rule | the stored ones stay, also where the series is read to tell whether a deleted exception was set back. Where the stored version has no rule, or there is no stored version, excluded days that such an answer names are neither applied nor stored: a provider may name them in one answer and leave them out of the next |
   | the recurrence rule and the excluded days of any other answer, one that names a rule while it hides the rest included | applied as today, unless the Event is a bound one whose stored version says that its details were hidden and has no rule. Then neither is a change of the provider in an `observer`'s copy. From the source, the rule is none where the space Event repeats already, whose excluded days get those of the answer besides their own; where it does not repeat, both are applied as today |
```

Old:

```text
   | it takes the place of a bound one: a new event with its UID in the same calendar, or the member's other copy that becomes the source | its missing details are no change of the member or the provider: the space keeps its own, and the stored version those of the event it replaces. The stored version of a copy first seen hidden, and that of a new hidden exception, says that its details were hidden, until they are seen, a push of the Event's own content (not one that only takes a day off a series) has written the event, or it gets those of the event it replaces |
```

New:

```text
   | it takes the place of a bound one: a new event with its UID in the same calendar, or the member's other copy that becomes the source | its missing details are no change of the member or the provider: the space keeps its own, and the stored version those of the event it replaces. The stored version of a copy first seen hidden, and that of a new hidden exception, says that its details were hidden, until they are seen or it gets those of the event it replaces, where these had been seen. An exception of a day that the replaced series had none of gets the details of that series and goes on saying so |
```

Old:

```text
   | a change of the space or of the person that waits | merged with the stored details, so it is not lost |
```

New:

```text
   | a change of the space or of the person that waits | merged with the stored details, so it is not lost here; the rows on a push say when it is sent |
```

Old:

```text
   | the account sees the details of a bound event for the first time: the stored version says that they were hidden | a title, place, description or link is no change of the provider where the space Event has another value than the stored version, and none of them is one in an `observer`'s copy that was stored without any of the four. When the stored version has no recurrence rule, the rule is no change where the space Event repeats already, whose excluded days then get those of the answer besides their own; in an `observer`'s copy neither the rule nor the excluded days are ever one. The space keeps its own until the provider changes them next. Everything else is applied as today. This holds in a pass and in a push that reads the details, for a copy that became the source in any way, and for a visible event that takes the place of such a version |
   | a push while the stored version says that the details were hidden, that of a personal Event included | it reads the provider's version before it writes, also when the provider's ETag is the stored one. When the account sees the details by then, a push of the Event's own content merges with them, by the row above or, for a personal Event, as today; a push of one day of a bound series writes nothing and waits for the next pass, as when the series changed at the provider. A push that takes a day off a series also waits so while the stored version has no rule |
```

New:

```text
   | the account sees the details of a bound event for the first time: the stored version says that they were hidden | a title, place, description or link is no change of the provider where the space Event has another value than the stored version, and none of them is one in an `observer`'s copy that was stored without any of the four. The space keeps its own until the provider changes them next. The row on the rule and the excluded days holds for these; everything else is applied as today. This holds in a pass and in a push that reads the details, for a copy that became the source in any way, and for a visible event that takes the place of such a version, in the same calendar or as the member's other copy that the source moves to |
   | a push while the stored version says that the details were hidden, that of a personal Event included; the account sees them by then | the push reads the provider's version before it writes, also when the provider's ETag is the stored one. A push of the Event's own content merges with the details, by the rows above or, for a personal Event, as today. A push of one day of a series writes nothing and waits for the next pass, as when the series changed at the provider |
   | the same push; the provider still hides them | the push takes what the answer shows, by the rows above, and writes nothing over what it hides: when something is left to send, that counts as a write the provider refused, so the change stays here and the push ends `failed` after its attempts. A push that would make a new exception of a series whose stored version says so is refused in the same way. A push that takes a day off a series is sent when the stored version has a rule, and names no other change of the series. When it has none, that push writes nothing and waits for a pass that sees the rule: the wait is no attempt, its start queues one pass, and each later pass of the account looks again |
   | the trash of an Event or of an exception that the provider holds, while the stored version says that the details were hidden | deleted at the provider as today |
   | a move of a personal Event to another calendar, while the stored version says that the details were hidden | sent where the provider has a move of its own. Where the Event would be deleted and made anew, nothing is written and the push ends `failed` with `unsupported` |
```

Old:

```text
  versions a push of one day writes, and when it waits), `eventPushEndpoint.ts` (a push's read of the provider's version,
  and of the series of a deleted exception)
```

New:

```text
  versions a push of one day writes, and when it waits), `eventPushStore.ts`, `boundEventPushStore.ts` (the wait for a rule
  that is still hidden, which counts no attempt), `eventPushEndpoint.ts` (a push's read of the provider's version, and of the
  series of a deleted exception)
```

Old:

```text
  the next pass; a day the space has and the provider's series leaves out when its rule is seen for the first time, because
  the space restored it or because the member's copy lacked it already when it was paired: it is excluded in the space too;
  details changed at the provider before the account saw them for the first time, which cannot be told from unchanged ones:
  where the space keeps its own, nobody is told, and the next push of the Event may write the space's over them; and a
  `reader` who is a guest of the event, whom Google may show the details that are treated as hidden here.
```

New:

```text
  the next pass, or is accepted by the provider while it hides them; a day the space has and the provider's series leaves out
  when its rule is seen for the first time, because the space restored it or because the member's copy lacked it already when
  it was paired: it is excluded in the space too; details changed at the provider before the account saw them for the first
  time, which cannot be told from unchanged ones: where the space keeps its own, nobody is told, and the next push of the
  Event may write the space's over them; an exception set back to its series while nobody has seen the rule, which counts as
  a cancelled day; a value that the provider changes again after a pass or a push brought it into the space for the first
  time and stopped before it stored the version: that second change is not taken; a hidden copy without participants, which
  pairs an invited member as `observer` and not as `attendee`, also once the details are seen; and a `reader` who is a guest
  of the event, whom Google may show the details that are treated as hidden here.
```

Old:

```text
  the rule, and the rule stays there. Until then the push writes nothing.
```

New:

```text
  the rule, and the rule stays there. Until then the push writes nothing and waits, however many passes find the rule hidden.
- While the provider still hides details that nobody has seen, a push of a title writes nothing there, for a bound and for a
  personal Event and for a new exception of a series. A new time that the provider shows reaches the space, the title stays
  here, and the push ends `failed` after its attempts. A day taken off a series whose stored version has a rule is sent without
  the title.
- A rule that an answer names for the first time while it hides the rest replaces neither the rule nor the excluded days that
  the space has, from the source and from an `observer`'s copy. Its excluded days are added from the source only.
- When the source moves from a copy whose details nobody had seen to the member's other copy, which shows them, a waiting title
  of the space stays and nobody is told.
- A move of a personal Event first seen hidden, to a calendar that needs it made anew, deletes nothing at the provider and ends
  `failed` with `unsupported`.
```

Old:

```text
- A push of a waiting title that reads such details for the first time keeps the title and tells nobody. After a push has written
  such an event, its details count as seen: a title changed at the provider then wins over a waiting one, with one
```

New:

```text
- A push of a waiting title that reads such details for the first time keeps the title and tells nobody. The details count as
  seen from then on: a title changed at the provider after that wins over a waiting one, with one
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-24
