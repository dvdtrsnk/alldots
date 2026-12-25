# Decision: a person shares a project, not a space

The owner changed the goal of the program on 2026-12-25: a person takes an existing project of theirs and invites others into it; the
project stays an ordinary project with a mark; the word "space" appears nowhere. His text takes precedence over the program epic
(sp-8f57fc03-6223-440a-a6b1-525a9f722da6) and over every delegated decision that differs. This record holds what planning decided from
it, and what it supersedes. How the rows move is a decision of its own:
`issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-project-transfer.md`.

The code was read on `origin/feature/shared-spaces` at `8966186c5`.

## 1. What does a shared project live in?

Options considered:

- One hidden space per shared project: chosen.
- One hidden space per set of members, so that projects shared with the same people cost one tenant: rejected. A project would move
  whenever its members change.
- Rights on single projects inside the personal tenant: rejected by the owner's frame, and it would widen row-level security.

Decision: the first sharing makes the space, the end of the sharing removes it. `space_profiles.project_item_id` names its root project.
Every other project in it is a descendant of the root. The space's own system project ("Calendars") is never shown.

Reason: the space is what the program built and proved: memberships, roles, isolation, the personal layer, sync. A move of a project
happens then only when a person shares it or ends the sharing.

## 2. Where does a shared project appear?

Decision: among the person's projects, at every place where projects are listed, picked, searched or counted, for the owner in its former
place (area, parent, pin, order) and for an invited person without an area until they give it one. The device merges the lists, as it does
Today, the calendar and search. The section "Shared spaces" of the overview, the page "Spaces" of the profile, the overview of one space
and the creation of a space by hand are removed, in the Apple apps and on the web. The Mac app does the same as the iPhone.

Reason: the owner's points 1, 4 and 5. The Mac is part of the program from now on, because otherwise a project would vanish from its
owner's Mac by being shared.

The place in the list belongs to each person: the area (an option of `Projects.tags`, whose names never leave the personal tenant), the
parent and the order are kept in a row of the person's own personal tenant that names the shared project.

## 3. What becomes of people and companies?

Decision: every person and company linked to something that moves is copied, with the name, phones, contact and e-mail addresses, or the
name, number and web address. The relationship, the birthday, the notes and the last contact are not. The database People of a space gets
the property `emails`. The original stays, and the owner's side keeps the map. When the sharing ends, a copy folds into its original: it
fills only what is empty there, and a value that differs is written to the original's notes. People added while the project was shared
become the owner's own.

Reason: an edge cannot cross tenants, and a person usually belongs to several projects. A member must not be able to change the owner's
address book unseen. The person sees the number of people and that phone and e-mail go along before they confirm.

## 4. What becomes of links to personal things?

Decision: a link from a shared project to the diary, mail, health records, sleep, Library, Recipes, the Inbox or a database of the owner's
own stays visible to the owner only. It is a row of the owner's personal tenant that names both ends, and becomes an ordinary link again
when the sharing ends. Links in the text of pages stay as they are; for a member such a link leads nowhere.

Lost, and named before the confirmation when the project has it: nothing. What a shared project cannot do meanwhile is listed in the
proposal to the owner.

## 5. A subproject that is shared alone

Decision: a personal subproject can be shared alone. Its owner sees it in its place under its parent, the invited person sees a project
of its own and nothing of a parent. A subproject of a shared project is shared through it and cannot be shared again. Sharing a parent
later leaves an already shared subproject in its own space, and the person is told before confirming.

## 6. Events of the project

Decision: events the owner made in Alldots and events of a writable calendar of theirs that they organize move, the latter stay
connected to that calendar. Events somebody else organizes, events of read-only calendars and events with guests invited by mail stay
with the owner, linked to the project for them only, and are counted before the confirmation.

Reason: a copy of an invitation would stop following its organizer, and moving a meeting with guests would cancel it for them.

## 7. Who keeps what

| Case | The project | The others |
|---|---|---|
| The owner ends the sharing | goes back to the owner whole, with what everybody added | lose it and its data on their devices |
| A member leaves or is removed | stays with everything the member added | that member loses it |
| The owner deletes the project | the same as the end, then into the owner's trash for 30 days | lose it |
| The owner hands the project over | belongs to the new owner, who alone can end the sharing | the former owner becomes an editor |
| A member deletes their account | stays, their name is removed | |
| The owner deletes their account | only possible once each project with other active members is ended or handed over | |

What was in the trash before the sharing, and page versions from before it, stay with the owner. After the end nobody can be named any
more as the author or the assignee, except the owner.

## 8. The project's agent

Decision: instructions and heartbeats move with the project; earlier runs, chats and decided approvals stay with the owner. MCP tools and
grants do not move, the owner connects them in the shared project. After the end, instructions somebody else saved last and heartbeats
somebody else changed do not run until the owner confirms them.

Reason: in a personal tenant an agent may write to nearly everything of its owner, so a text of somebody else must not steer it unseen.

## 9. Offline and waiting changes

Decision: a waiting change of a device follows its item on the server, to the project's present tenant. A change that cannot be applied is
listed on the device as today, never dropped silently. Reason and details: the transfer decision, section 6.

## 10. What waits for the owner

These change what a person sees and are asked in the proposal, each with a recommendation; no issue of epic 11 depends on them:

1. which tasks of shared projects are in Today (recommended: mine and unassigned);
2. the color of a shared project's events (recommended: the project's color, else orange);
3. whether editors may also change events that live in the owner's connected calendar (recommended: yes, with a switch in the sharing
   window);
4. whether the limits of the first version are acceptable: new mail is not assigned to a shared project by itself, an invited person
   cannot link their own mail, and the events of section 6 stay with the owner.

## 11. When the program is done

The owner's list "Hotovo je, až" of 2026-12-25, translated. Every point is checked in the simulator with two users in a preview:

1. A shares an existing project with a subproject, tasks, a page, a file and an event. B accepts it and sees it among their projects
   with all of its content.
2. Changes travel live in both directions.
3. B sees nothing else of A's personal content.
4. After B is removed, the project and its data disappear from B's device, and A loses nothing.
5. The project looks and works like one that is not shared, but for the mark and the management of the sharing.
6. This was checked in the simulator, not by tests alone, and the owner got the result as a new preview for the phone and the simulator.

## What this supersedes

- `issues/decisions/sp-b78c0c97-aa59-446a-b327-2555d4e80c60.md`: section 1 (the web's page of spaces, the Mac left out) and section 2 (the
  page "Spaces" and the space's own overview) whole. Its sections on the offline set, the personal values, the names of members and task
  features stay, with "space" read as the hidden tenant of a shared project.
- The program epic: "Moving an existing personal project into a space" is no longer out of scope; the owner no longer creates, renames or
  deletes a space, and deleting a space no longer erases content.
- `issues/decisions/sp-63df3d36-babe-435b-8689-93c1b0eafe51.md`, section 3, once the owner answered question 1.
- `issues/decisions/sp-2085b71e-98df-45c0-8a14-7316a3f40064.md`: linking a mail thread to a project of a space and confirming an Inbox
  card into one stay as built, and the person sees "a project".
- The program is not complete with epic 10. Epics 11, 12 and 13 follow, and its end is the last issue of epic 13.

## Actor and model

Actor: claude-delegated-by-david, in thr_nam7n4fs9r, under the owner's instruction of 2026-12-25 ("Technická rozhodnutí dělej dál sám").
Model: claude-opus-5-6. Date: 2026-12-25.
