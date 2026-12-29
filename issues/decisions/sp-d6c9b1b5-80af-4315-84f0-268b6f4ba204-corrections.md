# Corrections to sp-d6c9b1b5-80af-4315-84f0-268b6f4ba204

## 1. The second document that says what copies mail into a space (request 170)

**Question.** `docs/architecture/tenancy-and-security.md` names `shareMailThread` as the job that copies mail into a space. With Task 1 the job of an answer copies the sent message too, so that bullet would be untrue, and *Touches* did not name the document.

**Rejected.** Changing only `domain-mail-and-inbox.md`: the two documents would contradict each other.

**Decision.** Task 3 asks for the bullet and *Touches* names the document. The rest of the Task, the scope and the acceptance criteria stay.

**Exact changes:**

- Task 3: ````` 3. `docs/architecture/domain-mail-and-inbox.md`: the paragraphs about what makes a source and about the answer say this. ````` became ````` 3. `docs/architecture/domain-mail-and-inbox.md`: the paragraphs about what makes a source and about the answer say this. The bullet of `docs/architecture/tenancy-and-security.md` on what copies mail into a space names the job of an answer too, which copies the sent message alone. `````
- *Touches*: ````` - `docs/architecture/domain-mail-and-inbox.md` (the shared mail section) ````` became ````` - `docs/architecture/domain-mail-and-inbox.md` (the shared mail section)
- `docs/architecture/tenancy-and-security.md` (the bullet on what copies mail into a space) `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-29.
