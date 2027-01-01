# Corrections of sp-3eb14682-e4a5-40f6-a8dd-9ad705f8fdd1

## SwiftLint counts what is new (2027-01-01, request 249)

**Question.** The thread that carries out the issue found five older findings in files it changes: `TasksScreenModel.swift` has 419 lines where 400 are allowed, a variable is named `me` in three places (twice in that file, once in `SharedTasksMappingTests.swift`), and an extension in `TaskRowCopyTests.swift` is not marked. SwiftLint 0.65.1, run on `18f53356d`, reports the same five.

**Rejected.** *Repairing the older findings in this issue*: they have nothing to do with it.

**Decision.** By the controller on 2027-01-01; the owner was not asked. The rule is the one of sp-bd846911-231d-4694-80c9-e8e3f1e55aee. That a moved line or count is no new finding is said because a change in a file that is too long already moves both.

Exact changes:

- Acceptance criteria: ````` SwiftLint passes on the changed files. ````` became ````` SwiftLint reports nothing on the changed files that it does not report on the base; an old finding whose line or count moved is not a new one. `````

## Actor and model

Actor: `claude-delegated-by-david`, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: `claude-opus-5-6`. Date: 2027-01-01.
