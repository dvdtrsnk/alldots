# Corrections of sp-8c37dda2-03a3-4997-8ab4-1b51b89b8ccb

## SwiftLint counts what is new (2027-01-01, request 249)

**Question.** The criterion is the one that sp-3eb14682-e4a5-40f6-a8dd-9ad705f8fdd1 could not meet because of older findings in files it changes. SwiftLint 0.65.1, run on `18f53356d`, has 221 findings in the whole app. In what *Touches* names it reports six: four in `MacKit`, and the length of `NoteEditor.swift` and of the class in `MacWindowsTests.swift`.

**Rejected.** *Repairing the older findings in this issue*: they have nothing to do with it.

**Decision.** By the controller on 2027-01-01; the owner was not asked. The rule is the one of sp-bd846911-231d-4694-80c9-e8e3f1e55aee. That a moved line or count is no new finding is said because a change in a file that is too long already moves both.

Exact changes:

- Acceptance criteria: ````` SwiftLint passes on the changed files. ````` became ````` SwiftLint reports nothing on the changed files that it does not report on the base; an old finding whose line or count moved is not a new one. `````

## Actor and model

Actor: `claude-delegated-by-david`, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: `claude-opus-5-6`. Date: 2027-01-01.
