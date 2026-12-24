# The fixed day in a mail test

Correction of `sp-47e8b1cf-e899-4fe2-92c8-e6d79e080a23` ([shared-spaces-10 26/32]): `## Touches` and one acceptance criterion. Asked by the controller.

## Question

The required check `integration` fails on the pull request of this issue in `mailThreadSpaceCopy.test.ts`, which the issue does not touch. May its pull request repair that test?

## Options considered

- *Repair it in a pull request of its own.* Rejected: it needs an issue and one more round of checks for a day in a test, and this pull request waits for it all the same.
- *Merge with the check red.* Rejected: every required check must be green.
- *Set the clock of the test.* Rejected: a larger change of a file that belongs to another area.
- *Allow the fixed day, and nothing else in that file.* Chosen.

## Decision

The pull request may replace the day 2026-12-24 by 2099-12-24 in the three places of the test.

## Reason

The test makes an open task for 2026-12-24 and expects that day back. An open task written with a day before today lands on today (`tasks/taskPreWriteTransform.ts`), so the test fails from 2026-12-25 on, whatever the change under test. The difference of
the pull request at `ee48ced7c` changes the three places in this file and nothing else in it.

## Exact changes

### sp-47e8b1cf-e899-4fe2-92c8-e6d79e080a23

Added:

```text
- `backend/packages/data/src/mail/__tests__/mailThreadSpaceCopy.test.ts`: only the fixed day 2026-12-24 becomes 2099-12-24 in its three places. That day has passed, the server moves the past day of an open task to today, and the required check `integration` fails without it.
```

Old:

```text
- The tests that name the states of a following copy expect the held state; no other existing test changes.
```

New:

```text
- The tests that name the states of a following copy expect the held state; no other existing test changes, but for the fixed day in `mailThreadSpaceCopy.test.ts` that Touches names.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
