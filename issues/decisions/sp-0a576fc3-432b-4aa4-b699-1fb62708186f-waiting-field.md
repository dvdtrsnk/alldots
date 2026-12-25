# An observer's change of a field that waits for its push

Correction of `sp-0a576fc3-432b-4aa4-b699-1fb62708186f` ([shared-spaces-10 37/39]): Task points 5 and 7, the states, the limits and the acceptance criteria. Decided by the controller with the implementing thread; the details below were settled in writing the record. Checked by reading; no test was run for it.

## Question

A change of the space waits for its push to the source's calendar, and an observer's copy brings another value of the same field. Which one stays, and who is told?

## Decision and reason

**The space's value stays, and the observer's member is told once.** The record had the observer's value come over it after the push. But a shared invitation brings the value that was sent before into the observer's copy by itself. Written after the push, it would undo the newer edit of the space and go on to the source.

- *Which fields wait.* A push names no fields, so they are those in which the item differs from the stored version of the source's copy, as a move decides it (`sp-d8c4d874-c8de-4f6d-a3ee-6b1547cfe128`). A field in which the observer's copy already had the item's value is left out: that change was made on the space's value and is the later one. Without this, an observer could not correct their own earlier change while anything else waits.
- *What is an echo.* A value equal to that of the item or of the source's stored version. Both are noted when the version is left, for the push replaces the stored version before the observer's next pass.
- *When the source's version cannot be read*, more fields count as waiting. Then an observer is told once too often, and no edit is lost untold.

**Rejected: telling every echo.** Each newer edit of a shared invitation would send its guests a notice of a change they did not make.

**What stays untold.** An observer who sets, by hand, the very value the source's calendar has while a newer one waits. It cannot be told from an echo, and the space had that value until the newer change.

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
