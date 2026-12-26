# Decision: the third sentence and the two files of 12/03

Question: the controller accepted three additions to `sp-c904bfba-0245-4bca-9983-30d43b6d50f5`. Do they fit the record, and does 12/02 (`sp-31848f25-7f5b-47cb-a13b-abd86b416e1f`) name its half of the shared sentence?

- **The sentence on `link_href` in *Taps*.** sp-96497fd7-9239-448b-9165-aeec86478f76 writes that the three links open nothing on the Mac. The table of targets in this record opens something for
  each, so the sentence becomes untrue. Options: *leave it to the check of the epic* (rejected: a document changes with the code), **name it as the third place** (chosen).
- **12/02 stays as it is.** Its section 9 already asks for "in *Notifications* what the three targets of *Taps* open", and its branch (`1fb85cb83`) has the sentence for the
  iPhone and iPad. Both issues change the same sentence, so this record says who owns which half and that the second to land keeps the other's.
- **`ProjectDeletion.swift`** holds the one running deletion that `ProjectDeletionTests` checks, apart from the view. **`MacShellViewTestCase.swift`** exists; a test that accepts an
  invitation needs its shell.

The behavior and the criteria stay.

## Exact changes

`issues/items/sp-c904bfba-0245-4bca-9983-30d43b6d50f5.md` (line breaks inside a quote are written as `⏎`):

- ````` is the one door until sp-b145aeb8-7623-4fd6-9c5c-4c51ac273564.⏎- `mobile/docs/mac-design.md` ````` became ````` is the one door until sp-b145aeb8-7623-4fd6-9c5c-4c51ac273564; *Notifications*, the bullet *Taps*, the sentence on `link_href` that sp-96497fd7-9239-448b-9165-aeec86478f76 adds, only what it says of the Mac: "on the Mac `project-invitations` opens the settings page of the invitations, `project` opens the sharing sheet of that project and `projects` the list of projects". What it says of the iPhone and iPad belongs to sp-31848f25-7f5b-47cb-a13b-abd86b416e1f; whichever lands second keeps the other's half.⏎- `mobile/docs/mac-design.md` `````
- ````` docs/architecture.md (the two places of step 9) ````` became ````` docs/architecture.md (the three places of step 9) `````
- ````` `Sources/Item/MacItemPage.swift` (menu, command, deletion), ````` became ````` `Sources/Item/MacItemPage.swift` (menu, command, deletion), `Sources/Item/ProjectDeletion.swift` (new; one deletion at a time, used by `MacItemPage`), `````
- ````` `MacProjectEditsTests.swift`, `MacPlaceNavigationTests.swift` ````` became ````` `MacProjectEditsTests.swift`, `MacPlaceNavigationTests.swift`, `MacShellViewTestCase.swift` (keeps the shell, so that a test can accept an invitation) `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
