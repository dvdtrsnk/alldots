# Corrections of sp-3eb14682-e4a5-40f6-a8dd-9ad705f8fdd1

## SwiftLint counts what is new (2027-01-01, request 249)

**Question.** The thread that carries out the issue found five older findings in files it changes: `TasksScreenModel.swift` has 419 lines where 400 are allowed, a variable is named `me` in three places (twice in that file, once in `SharedTasksMappingTests.swift`), and an extension in `TaskRowCopyTests.swift` is not marked. SwiftLint 0.65.1, run on `18f53356d`, reports the same five.

**Rejected.** *Repairing the older findings in this issue*: they have nothing to do with it.

**Decision.** By the controller on 2027-01-01; the owner was not asked. The rule is the one of sp-bd846911-231d-4694-80c9-e8e3f1e55aee. That a moved line or count is no new finding is said because a change in a file that is too long already moves both.

Exact changes:

- Acceptance criteria: ````` SwiftLint passes on the changed files. ````` became ````` SwiftLint reports nothing on the changed files that it does not report on the base; an old finding whose line or count moved is not a new one. `````

## The number of a list item stays unless the editor wrote it (2027-01-01, request 252)

**Question.** The review of #2852 found that the row of a task loses a part of a date. The card of a task stores the note as it was typed, without escaping, so "24. 11. 2026 zavolat" reads as a list item with the number 24, and the row shows "11. 2026 zavolat".

**What was checked.** At `b9cfcee66` both writers of blocks write `1.` for every numbered item, nested ones included (`shared/block-model/src/markdown.ts`, `PageMarkdownWriter.kt`), so any other number was typed or came from elsewhere. Notes of tasks are stored as they come, and the device keeps the line of a block nobody changed, so `2.` and `3.` can be real items too. Then the number is shown, and nothing is lost.

**Rejected.**

- *Leaving out every number*: a typed date loses its day.
- *Keeping every number*: each item of a list made in the editor would begin with `1.`.
- *Escaping the note when the card stores it*: it changes what is stored, which is out of scope, and does not help notes that are stored already.

**Decision.** By the controller on 2027-01-01; the owner was not asked. The controller approved the rule, the two dates in the test and the limit for `1. patro`. One independent reader checked them against the code, found the premise right and asked for three changes of wording, which the controller had allowed beforehand and which only the author read afterwards: a bare `5.` keeps its number, the limit names the whole class and not one example, and the second paragraph no longer says that the date would lose characters.

Exact changes:

- Task, first paragraph: ````` the marks of a list, a heading and a quote are left out, and an empty block gives no line. ````` became ````` the marks of a list, a heading and a quote are left out, but the number of a list item stays unless it is the `1.` the editor writes for every item, and that one stays too before another number with a dot, as in the date `1. 12. 2026`. An empty block gives no line, unless it has a number that stays, as in a bare `5.`. `````
- Task, second paragraph: ````` a title, a place, a phone number or a date such as "24. 11. 2026" would lose characters. ````` became ````` a title, a place, a phone number or a date such as "24. 11. 2026" is not Markdown, and reading it as Markdown could lose characters. `````
- Acceptance criteria: ````` a link and plain text that only looks like a mark. ````` became ````` a link, plain text that only looks like a mark, an unescaped Czech date, `24. 11. 2026` and `1. 12. 2026`, and a bare `5.`. `````
- Out of scope, an item was added: ````` - A typed `1.` before anything but another number with a dot. It is left out, because it cannot be told from the one the editor writes: `1. patro` shows `patro`, and a typed list `1. milk`, `2. eggs` shows `milk`, `2. eggs`. `````

## Actor and model

Actor: `claude-delegated-by-david`, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: `claude-opus-5-6`. Date: 2027-01-01.
