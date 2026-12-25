# What the owner's preview showed

Issue `sp-247a1cb4-165d-4dac-ba70-ff6a5b312994` ([shared-spaces-10 40/40]). The preview was the iPhone app built from `feature/shared-spaces`. Its eight findings were compared with the code at `3da4464b3` and with `origin/develop` at `afcaefade`, which is
merged into it whole.

## Question

Which findings are `develop`'s own behaviour, which are the program's, and which of the program's are a defect or miss its specification?

## Options considered

- *Repair everything in the program.* Rejected: a repair of `develop`'s screens widens the program's last issues for behaviour it did not change.
- *Repair nothing.* Rejected: the mixed address is the program's own and is seen on the first page of a space.
- *One issue for what the program did wrong, a line for each other finding.* Chosen.

## Decision

| Finding | Whose | What the specification says | Result |
| --- | --- | --- | --- |
| 1. A subpage in a project does not open | `develop`: `ProjectContent.swift` gives the notes `NoSubpagesRouter()` there too | nothing about it | follow-up, since taken into the program: `sp-e75ef44a-c5ce-499e-8407-5fe166500e63` |
| 2. The keyboard covers the task that is edited low in a list | `develop`: `CardReveal`, `revealCard` and the keyboard's lift are the same code. The program added to that list a notice only a viewer gets, the sections of other spaces and the return of a refused draft | nothing about it | follow-up, since taken into the program: `sp-fd0d9c55-4d30-479c-892e-2297579756b2` |
| 3. "Server se nepodařilo zastihnout" with no way out | `develop`: `SessionGate` offers only the retry, and the session's code is unchanged. It appears when the server does not answer and the device kept no person for the session; otherwise the app opens offline | nothing about it | follow-up: offer to sign out there; for preview builds since taken into the program: `sp-2bf707f8-b56e-4a29-81f9-1daffb18fcc5` |
| 4. A task list does not show the assignees | the program | the details of a task show them by name, and "Assigned to me" lists one's own (`sp-47ac4f5c-c008-4c15-aa71-0fcd53bb4fb0`). A row was not planned | no defect; follow-up |
| 5. Events of a space and personal ones have one color | the program: the seed gives the calendar of a space `#5856D6`, the color of the calendar "Osobní" | no record speaks of telling them apart. The calendar list names the space and offers no recolor (`sp-ede2c97e-29d8-4a8b-a5cc-f1d71acea4dd`) | no defect against the specification, but a gap; an open question, see below |
| 6. "ty" and "vy" | the program: 18 texts of the Apple app | the app says "ty" | this issue |
| 7. The Semp bubble covers content | `develop`: it floats over every presentation by `docs/adr/2026-11-27-semp-docks-in-the-tab-bar-and-floats-over-every-presentation.md`, and can be dragged away | nothing about it | follow-up |
| 8. No comments | neither has them | never planned: the epic names what is shared and what is personal, and comments are in neither list nor among what is out of scope | no defect; an idea for the owner |

## Reason

**The address.** In the string catalogs of `develop` about 270 Czech texts of the Apple app say "ty" and about 50 say "vy". Of the program's 316 new or changed ones 18 say "vy". The web and the server's mails and notifications say "vy" on `develop` and in all
the program added. The program added no Czech text to Android. So only the Apple app is mixed by the program. The older texts with "vy" stay a follow-up, as they are not the program's.

**The color.** A person can tell an event of a space only after opening it, by who created it, or by hiding the calendar of the space in the list. The repair is one value in `backend/packages/data/src/seed/seedCalendars.ts`, a color that no personal calendar
of the seed has. It is no text and lies in the backend, so it is not in this issue. It is cheapest before the first production deployment, since later it needs a change of stored rows.

**No shared file.** The issue that lists a member's refused change ([shared-spaces-10 39/39]) is being written. Its texts are those of the lists of refused changes, in the catalogs of the app and of the Mac shell, which this issue leaves alone.

What was not done: finding 2 was judged from the code and not tried on a build of `develop`.

## Open question: the color of a shared project's events

A record for finding 5 was written and withdrawn on the same day, because the owner changed the goal of the program: a person shares a project, and the interface of spaces goes. What color the events of a shared project have is decided with the plan for that goal. What was found for it:

- A client shows an event in the color stored on its calendar. No client has a color for the calendar of a space, and it shows gray until the calendars are loaded. A task takes the color of its project. The only place that names the color is `SPACE_CALENDAR_ROW` in `seedCalendars.ts`, and no test asserts it.
- The app cannot recolor the calendar of a space (`canRecolor`).
- Of the colors the calendar's picker offers and no seeded personal calendar has, orange `#FF9500` is the best to tell apart in light and dark appearance. Yellow is hard to see on white, red and purple are near seeded ones, teal and brown near the gray. Orange is also the color of the note and the dashed outline of a missed task.

## Exact changes

- `issues/items/sp-247a1cb4-165d-4dac-ba70-ff6a5b312994.md`: new
- `issues/items/sp-67069851-d27d-47bf-bc7d-8823a0b392a8.md`: this issue is added to **Blocked by**

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
