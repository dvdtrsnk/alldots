# Live sync between two devices: QA results

Results of the scenarios in `live-sync-qa-scenarios.md`, walked on two iOS simulators signed in to one QA account on
the test server. Each row gives the first result and the result of the latest run; a regression run walked every
scenario that could be performed again, the passing ones included. Runs 1-5 found the defects, builds 5-8 fixed them,
and runs 6-8 are regressions on the fixed builds.

| ID | First run | First result | Latest run | Latest result | Note (latest) |
|----|----|----|----|----|----|
| A01 | 4 | PASS | 4 | PASS | event appeared in B's agenda |
| A02 | 4 | PASS | 4 | PASS | rename followed in B's agenda |
| A03 | 4 | PASS | 4 | PASS | deleted event left B's agenda |
| C01 | 1 | PASS | 8 | PASS | regression |
| C02 | 2 | PASS | 8 | PASS | regression |
| C03 | 4 | PASS | 4 | PASS | edited start/end; block moved on B 1.7 s after the frame |
| C04 | 4 | BLOCKED | 4 | BLOCKED | iOS lifts the item into a system drag (UIDragInteraction); simulated HID touches only scroll the day view. The resulting write is the same move as C03 (PASS) |
| C05 | 2 | PASS | 4 | PASS | event moved to the all-day row on B 1.4 s after the frame |
| C06 | 4 | PASS | 4 | PASS | event left the all-day row on B 4.2 s after the frame |
| C07 | 4 | PASS | 4 | PASS | moved to tomorrow: gone from today on B within ~2 s, shown on Sunday when B navigated there |
| C08 | 2 | PASS | 8 | PASS | regression |
| C09 | 2 | N/A | 4 | PASS | dated task created elsewhere appeared on B's calendar |
| C10 | 4 | PASS | 4 | PASS | completed task showed done on B within 3 s |
| C11 | 4 | PASS | 4 | PASS | uncompleted on A's calendar; open again on B 2.1 s after the frame |
| C12 | 4 | PASS | 4 | PASS | renamed task title on B |
| C13 | 4 | PASS | 4 | PASS | rescheduled task moved on B |
| C14 | 4 | PASS | 4 | PASS | deleted task left B's calendar |
| C15 | 4 | PASS | 4 | PASS | daily event created in A's UI: today on B after 2.3 s, tomorrow's occurrence there too |
| C16 | 4 | PASS | 4 | PASS | one occurrence renamed in A's UI (detached as its own item); B showed it, tomorrow's occurrence kept the series title (B already current when checked, <=10 s) |
| C17 | 4 | PASS | 4 | PASS | repeating task from A's UI: on B in 3.3 s; today's occurrence done on B in 4.0 s, tomorrow's occurrence still open |
| C18 | 4 | PASS | 4 | PASS | skip to next date on A's task sheet; Sunday's occurrence left B in 3.3 s |
| C19 | 4 | PASS | 4 | PASS | visibility is per account (calendars.hidden): hiding Osobní on A hid its events on B in 4.2 s |
| C19b | 4 | PASS | 4 | PASS | showing Osobní again on A brought its events back on B |
| C20 | 4 | PASS | 4 | PASS | Osobní recoloured orange on A; B's event orange within 5 s |
| C21 | 4 | PASS | 4 | PASS | location changed elsewhere; opening the event on B showed Room C21 (no stale cache) |
| C22 | 4 | PASS | 4 | PASS | event created on 10 Dec; B navigated there and it was shown |
| C23 | 4 | PASS | 4 | PASS | create + 4 quick edits: B ended on Final C23 16:00-17:00 with no intermediate leftovers; delete followed in 1.6 s |
| D01 | 1 | FAIL | 8 | PASS | regression |
| D02 | 2 | PASS | 8 | PASS | regression |
| D02b | 4 | PASS | 7 | PASS | place followed in the open sheet |
| D03 | 4 | PASS | 4 | PASS | task completed elsewhere; B's open task sheet showed Mark as not done in 4.1 s |
| D04 | 4 | PASS | 4 | PASS | date changed elsewhere; B's open sheet showed 7. 12. 2026 |
| D05 | 2 | PASS | 8 | PASS | regression: sheet closed |
| D06 | 5 | PASS | 7 | PASS | people relation (ITEMS topic only) followed in the open sheet |
| I01 | 4 | BLOCKED | 4 | BLOCKED | Prepare needs Semp's proposal; Semp reports a problem on this test server, so a card cannot be accepted |
| I02 | 4 | PASS | 4 | PASS | card discarded on A left B's open Inbox in 2.7 s; B showed the empty state |
| I03 | 4 | PASS | 4 | PASS | capture sent from another client appeared as a card in B's open Inbox 2.0 s after the frame |
| J01 | 1 | FAIL | 8 | PASS | regression: A's typing (inserted mid-line, End stops at the wrapped line) showed on B identically |
| J02 | 1 | FAIL | 8 | PASS | regression: A's edit 'R8 J01'->'R8 J02' showed on B identically |
| J03 | 4 | PASS | 4 | PASS | deleted line left B's daily note |
| J04 | 4 | PASS | 4 | PASS | A wrote yesterday's (page-less) note; B on yesterday showed it 1.2 s after the frame |
| J05 | 4 | PASS | 4 | PASS | journal Events count on B followed create (1->2) and delete (2->1) within ~1-2 s |
| J05b | 4 | PASS | 4 | PASS | capture typed in A's journal appeared in B's journal Inbox list 0.5 s after the frame |
| J06 | 4 | PASS | 4 | PASS | week 49 note typed on A showed on B 1.4 s after the frame |
| J07 | 2 | FAIL | 6 | PASS | regression: page-less day created by typing on A, shown on B |
| L01 | 2 | PASS | 8 | PASS | regression |
| L02 | 2 | PASS | 8 | PASS | regression |
| L03 | 4 | PASS | 8 | PASS | regression |
| L04 | 2 | PASS | 8 | PASS | regression |
| L04b | 2 | PASS | 2 | PASS | email field followed |
| L05 | 2 | PASS | 8 | PASS | regression |
| L06 | 5 | PASS | 8 | PASS | regression |
| L07 | 6 | PASS | 6 | PASS | person deleted elsewhere while open on B: B returned to the People list |
| M01-M03 | 5 | BLOCKED | 5 | BLOCKED | the QA account has no mailbox (mailboxes empty); connecting a real mail account is outside this test |
| N01 | 2 | PASS | 8 | PASS | regression: OK after 1.2s from last frame (2026-12-05T22:28:01.893Z) |
| N02 | 2 | PASS | 8 | PASS | regression: OK after 1.4s from last frame (2026-12-05T22:28:04.634Z) |
| N03 | 2 | PASS | 8 | PASS | regression: OK after 1.6s from last frame (2026-12-05T22:28:17.013Z) |
| N04 | 4 | PASS | 4 | PASS | checklist item added elsewhere showed on B in 1.0 s; ticked in A's editor -> ticked on B in 1.1 s |
| N05 | 2 | PASS | 8 | PASS | regression: burst saved, B shows it |
| N05/J02 | 7 | PASS | 7 | PASS | build 6 (adopt keeps the id of a block changed in place): 20/20 bursts after short pauses saved within 6 s; B equal to server. Build 5 had lost the last keystroke of a burst until the next typing (2 of ~10) |
| N06 | 2 | N/A | 7 | PASS | regression: project page preview followed |
| N07 | 2 | DIFF | 8 | PASS | build 8 (editor reads an edit SwiftUI skipped onChange for): 24/24 concurrent trials, 0 lost keystrokes; build 6 lost the final key in ~1 of 8 |
| N08 | 4 | PASS | 8 | PASS | regression: server keeps both (Top line same A8 same B8) |
| N09 | 4 | PASS | 8 | PASS | regression: B kept its typing and got A's line |
| O01-O03 | 2 | N/A | 2 | N/A | Overview lists no individual projects (only All); no per-collection counts |
| O04 | 4 | N/A | 4 | N/A | Overview shows no Inbox count; the journal's Inbox section on B followed a capture typed on A's journal in 0.5 s (3 captures) |
| O05 | 4 | N/A | 4 | N/A | Overview shows no per-collection counts |
| P01 | 1 | SLOW | 8 | PASS | regression |
| P02 | 1 | FAIL | 8 | PASS | regression |
| P03 | 2 | PASS | 8 | PASS | regression |
| P03b | 2 | PASS | 2 | PASS | back to active, reappeared on B |
| P04 | 2 | PASS | 8 | PASS | regression |
| P05 | 4 | PASS | 8 | PASS | regression |
| P06 | 4 | PASS | 4 | PASS | status of the project open on B changed to Dlouhodobé |
| P07 | 4 | PASS | 4 | PASS | task linked to the project elsewhere appeared in B's project task list in 1.0 s (the project page itself lists no tasks, only Show all) |
| P08 | 4 | PASS | 4 | PASS | task of the project completed elsewhere showed done in B's project task list within 4 s |
| P09 | 2 | FAIL | 8 | PASS | regression |
| R01 | 3 | PASS | 3 | PASS | B came back from the background with A's rename |
| R02 | 3 | PASS | 3 | PASS | projects list current after coming back from background |
| R03 | 3 | FAIL | 4 | PASS | B back from the background showed A's daily note edit at once (reread on item changes) |
| R04 | 4 | PASS | 4 | PASS | B frozen 90 s (process stopped, socket dead) while the event was renamed; after resuming B showed it within 5 s and kept updating live (2.2 s) |
| R05 | 3 | PASS | 3 | PASS | B idle 2+ min on Projects list; rename from another client showed 2.2 s after the frame |
| R06 | 3 | PASS | 3 | PASS | switching B to the Calendar tab showed A's new event at once |
| R07 | 4 | PASS | 4 | PASS | A signed out (its session ended); B stayed signed in and still showed a rename 1.9 s after the frame |
| R08 | 4 | PASS | 4 | PASS | B cold-launched after the rename: calendar showed Cold R08 at once |
| T01 | 2 | PASS | 8 | PASS | regression |
| T02 | 2 | PASS | 8 | PASS | regression |
| T03 | 2 | PASS | 8 | PASS | regression |
| T04 | 2 | PASS | 8 | PASS | regression |
| T05 | 2 | PASS | 8 | PASS | regression |
| T06 | 2 | PASS | 8 | PASS | regression |
| T07 | 2 | PASS | 2 | PASS | date removed: left B's Today list |
| X01-C01 | 5 | PASS | 5 | PASS | event created in B's UI showed on A in 3.3 s |
| X01-C08 | 5 | PASS | 5 | PASS | event deleted in B's UI left A 2.3 s after the frame |
| X01-J01 | 5 | PASS | 5 | PASS | B typed in today's note; A showed it 1.3 s after the frame |
| X01-N01 | 5 | PASS | 5 | PASS | B typed the first note of a new project; A's project page preview showed it 1.5 s after the frame |
| X01-P01 | 5 | PASS | 5 | PASS | project created in B's UI appeared on A's Projects list 1.9 s after the frame |
| X02 | 5 | PASS | 5 | PASS | A renamed its own project in the title field; sampled 8x over 11 s: always the new title, no flicker back |
| X03 | 5 | PASS | 5 | PASS | 20 completion toggles from both devices on two tasks within ~30 s: A, B and the server ended in the same state (last write wins) |

## Defects found and how they were fixed

| Defect (first seen) | Fix |
|----|----|
| Tasks, projects, people, the overview, the Journal and open item screens did not follow changes made elsewhere (run 1) | The socket raises `SyncTopic.ITEMS` for item, relation and summary frames outside the mail databases; `HomeSDK` feeds it into `ItemChanges.elsewhere`, so every screen that follows its window's writes follows them too |
| The Podrobnosti sheet of an event or task kept the old values (D01) | The sheet reads its item again on server changes and on `ItemChanges.elsewhere`, not while it writes, and closes when the item was deleted |
| An open project or Journal note did not show a page changed elsewhere, and a page-less Journal day stayed empty after another device created it (N01, J01, J07) | The note editor reads its page again in place on a `doc` frame of its page and on any item change, skipping its own version and answers that arrive after typing |
| The caret jumped and the last keystrokes were overwritten when another device's change arrived while typing (N05, N06) | `NoteMerge.adopt` keeps the ids of blocks changed in place, and the page is read again only when nothing waits to be written |
| A keystroke typed as a write finished was shown but never saved, roughly once in eight concurrent trials (N07) | SwiftUI at times skipped `onChange(of: text)` for such an edit; the block editor now also reads an edit from its text binding once the update is over (24 of 24 trials afterwards) |
| The server sent a weak page ETag behind its compressing proxy, so conditional page writes failed (run 1) | Backend: the page ETag stays strong (deployed to the test server) |

N/A means the screen does not show what the scenario expected (no per-collection counts on the overview). BLOCKED
scenarios could not be performed on this setup and are named with the reason.
