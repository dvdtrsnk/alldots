# Corrections: sp-0185e2fb-1a5e-446d-8d65-51c9fe73361a

## 2026-12-29: a project that moves before the job ran (request 163)

**Question.** The messages of one of several threads of a member are erased by the job `sharedMailSettle` of the space, not at once. What happens to them when the project moves to another shared project, or its sharing ends, before that job ran?

**Decision.** A move between two shared projects that carries a removed source of the mover queues the job in the target, which finishes the take-out there. The messages of another member's removal that is not settled go along, with a move to the mover and with a return to the owner; the document names that limit.

**Checked in the code.** `insertSources` in `projectTransfer/insertBetween.ts` writes the mover's own sources into the target with their `removed_at`, and `insertContributions` their rows with the ids of the source messages, so the job of the target can name them. Nothing queues it there: `eraseSharedMailSources` does so in the space of the take-out only. Sources of other members are not carried, and a message only they hold becomes the mover's.

**Rejected.**

- Settling every open removal before a move or a return: both would have to read the mailboxes of other members, which the space cannot do and only the job may.
- Refusing the move while a removal is open: the person would have to wait for a job they do not know.

**Exact changes** in `issues/items/sp-0185e2fb-1a5e-446d-8d65-51c9fe73361a.md`:

- ````` 4. The document says what is erased at once and what by the job. ````` became ````` 4. The document says what is erased at once and what by the job.
5. A move between two shared projects that carries a removed source queues `sharedMailSettle` in the target. `insertSources` in `projectTransfer/insertBetween.ts` does it with `enqueueSharedMailSettle`, in the transaction of the move, when one of the mover's own sources it writes has `removed_at`; those of other members are not carried. The document says it in _Taking out_. `````
- ````` - backend/packages/data/src/mail/__tests__/sharedMail.test.ts ````` became ````` - backend/packages/data/src/mail/__tests__/sharedMail.test.ts
- backend/packages/data/src/projectTransfer/insertBetween.ts, backend/packages/data/src/__tests__/moveItemBetween.test.ts `````
- ````` taken out by the member or by another owner or editor. ````` became ````` taken out by the member or by another owner or editor, also when that member moves the project to another shared project before the job ran. `````
- ````` so these messages stay while the member has another live source. The document names it. ````` became ````` so these messages stay while the member has another live source. The document names it.
- A project move or an end of the sharing that runs before the job: it carries the messages of another member's not yet settled removal along (the move makes them the mover's, a return the owner's), since only the job can name them. The document names it. `````
- ````` - With one source thread per member everything ````` became ````` - `moveItemBetween.test.ts`: a member takes one of their two threads out and moves the project to another shared project before the job ran. After the job of the target its messages are gone there, and those of the other thread are there.
- With one source thread per member everything `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-29.
