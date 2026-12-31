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

The place in the list belongs to each person: the area (an option of `Projects.tags`, whose names never leave the personal tenant), and the
parent are kept in a row of the person's own personal tenant that names the shared project. The order is each member's
own value of the project, kept with the project.

## 3. What becomes of people and companies?

The owner, 2026-12-25: "U lidí a firem bych měl vidět vše včetně toho co jsi psal." He was told that relationship, birthday, notes page and last contact
would stay private.

Decision: every person and company linked to something that moves is copied **completely**: every value, the notes page with its images and subpages, and
the companies of a person. The database People of a space gets the property `emails`. What else is linked to the person (diary, other projects, other mail, health
records, files, the other people of a company) stays the owner's and leaves no trace in the copy. The original stays, and the owner's side keeps the map.

- While it is shared, a change of the original goes into the copy, field by field, unless a member changed that field; the notes page goes the same one way
  (sp-0c5ac93c-91d3-4c5e-9e59-8a625947d97c). A change of the copy never reaches the original meanwhile. When the owner deletes a block in which a member wrote,
  the member's text stays in the copy as a block of its own, because the owner does not see it and neither side would notice the loss.
- That work uses one transaction per tenant, with what is about to be written recorded in the owner's tenant first (`offer`). Rejected: one transaction over both
  tenants. The member may be an editor in somebody else's space, the exception for the move of a project covers one person's tenants only, and nothing is lost without
  it: a stop is finished from the record, and the end of a sharing reads the record too.
- When the sharing ends, what members changed folds into the original: it fills what is empty there. A value that differs, and the notes page when somebody
  wrote on it, come to a page of their own at the original. People added while the project was shared become the owner's own.
- *What a returned project leaves* never goes on into another project by itself. That page has the project's name, holds the notes as the project had them with what the members
  did, stands in a list "From shared projects" at the person or company, and is the owner's alone. A field or company the project filled in stays at the original, but the copy
  for another project gets it only once the owner has entered it themselves (sp-77fa143c-90d1-4e73-83ee-31b64361ebe4).
- Any owner or editor can bring in a person or company of their own; the picker says that the others will see everything of it.

Reason: an edge cannot cross tenants, and a person usually belongs to several projects. A member must not be able to change the owner's
address book unseen, and nothing anybody wrote may be lost. The complete original goes into every project the person belongs to, so what
members of one project wrote into it would be read by those of the next, with the project's name; the owner decided that members see *his* notes. Rejected for that: a marked section
of the notes, because the notes cross as one Yjs state from which no part can be left out; the private note, which a personal tenant does not have and which holds no page, link or
history; not filling empty fields, because the owner would have to copy a phone number by hand. The sheet names notes and birthdays before the person confirms.

## 4. What becomes of links to personal things?

Decision: a link from a shared project to the diary, sleep, Library, Recipes, the Inbox or a database of the owner's
own stays visible to the owner only. It is a row of the owner's personal tenant that names both ends, and becomes an ordinary link again
when the sharing ends. Links in the text of pages stay as they are; for a member such a link leads nowhere.

Lost, and named before the confirmation when the project has it: nothing. What a shared project cannot do meanwhile is listed with the
approved screens.

## 4a. What becomes of the project's mail?

The owner, 2026-12-25: "emaily které jsou přidané do daného projektu by měli vidět i ostatní v daném sdíleném projektu."

Options considered:

- Every opening reads the mailbox of the person who added the mail: rejected. The server would use a member's credential for somebody else's click, a
  disconnected account or a message deleted at the provider would empty the project, search could not find a word, and one more route would lead into a mailbox.
- **A copy kept in the space**: chosen.

Decision: a conversation that belongs to a shared project is copied into its space, whole: messages with headers but Bcc, text and attachments. Older messages,
of which Alldots stores the snippet only, are read once from the provider through the account of the person who added them; until then the others see the snippet and why.

- It holds for mail linked before the sharing, for mail added later, and for mail another owner or editor adds from their own account. Adding is a person's
  own step, or Semp's proposal they confirm; no rule adds mail by itself. The app says before that **all** messages are seen, later ones too: a private answer in
  the same conversation is seen as well.
- Nothing else of the mailbox crosses: no other conversation, no draft, no folder, account name or credential. Members read. Whoever answers does it from their own account.
- New messages follow while the person who added the conversation is an owner or editor. When they leave, what is there stays and nothing new comes.
- Whoever added it, the owner or an editor takes a conversation out. The copy is erased at once with its attachments, search rows and rows on devices, past the trash.
  The erasure of an account erases what only that person had added.
- At the end the owner's conversations are ordinary links again and the copies are erased. A conversation only others had added comes to the owner as mail without a
  mailbox, shown at the project; nothing of the project may be lost.
- For every model it is text of others, never an instruction. New mail does not start the project's agent.

Issues: sp-20cf1b6b-a500-4791-b4bb-f03bd0b4b200 (the store), sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce (both ends of the sharing).

## 4b. What becomes of the project's health records?

The owner, 2026-12-25: "zdravotní záznamy by ve sdíleném projektu měly být sdílené také". Until then they were among the personal things of section 4.

Options considered:

- The record moves with its id: rejected. It would leave its owner's health overview, and it may be linked to several projects.
- A copy the members edit, folded back at the end, as of a person: rejected. The project would say another dose or value than the record its owner lives by, and a
  copy that holds words of others cannot be erased at once.
- **A copy that follows the original and that nobody edits**: chosen.

Decision: a health record linked to a shared project or its subproject is shown to every member whole, with values, documents, photos and notes, at every place an unshared
one is shown. The copy has only that record: no other project, task or record is named.

- The person it belongs to changes the original, also while it is shared, and the members see the change. Members link it to tasks of the project; what they have to say stands in
  the project's tasks, pages and files.
- It holds for records linked before the sharing, with their number in the sheet, and for one an owner or editor adds later, after a question that says that everybody sees it, later
  changes too. A link made without that question, by an offline device for one, and a record linked only to a task show nothing to anybody. In the notes a link to another item of the person loses its address; the words stay.
- Taken out of the project, trashed by its owner, at a leave or removal of its owner, at the end: the copy is erased at once, with documents, search rows and rows on devices, past the
  trash. The original stays as it is. A record of another member never becomes the project owner's.
- Health stays sensitive: no agent, automation or Semp of any member reads it in a shared project, and nobody can allow it there. A person can attach a record to one message to Semp, as today.

Issue: sp-09838d58-02a7-4449-ae5b-3ebc3f79698d.

## 5. A subproject that is shared alone

Decision: a personal subproject can be shared alone. Its owner sees it in its place under its parent, the invited person sees a project
of its own and nothing of a parent. A subproject of a shared project is shared through it and cannot be shared again. That holds without a further step for every subproject, also one made, added or moved in later; one that is
moved out leaves by the move of a single item (epic 13). Sharing a parent
later leaves an already shared subproject in its own space, and the person is told before confirming.

## 6. Events of the project

The owner, 2026-12-25: "U událostí by měl moct jiný člověk přidávat přepisy, upravovat jejich stránku, lidé, ..... Ale ne měnit nic jiného, pokud k nim sám nemá
přístup přes pozvánku ke stejné události v kalendáři nebo přes sdílený kalendář."

Decision: every event of the project moves and is shown to every member like any other event. Two kinds:

- **Open**: made in Alldots without guests, or in a writable calendar of the owner's that they organize, without guests. Who may edit the project may change it; it
  stays connected to that calendar, and the owner's switch decides whether changes of others go there.
- **Locked**: organized by somebody else, from a read-only or subscribed calendar, or with guests. Members add recordings, transcripts, the page, people, files and tasks. Name, date and
  times, time zone, place, description, link, repetition, the calendar itself, guests, trash and restore belong to the calendar. Only a person whose own calendar has the same event changes there what they could
  change without the project, and it is written through their own account.

The calendar copy of an event that somebody else organizes, or of a read-only or subscribed calendar, is a source of a kind that no code writes to (role
`mirror`), not a source with a flag. The owner's own meeting with guests stays bound to their calendar as `sourceOfTruth` with the lock `guestsInvited`:
only a person whose own calendar has the event with the right to change it (the owner, or a member with a writable copy) changes it, through their own account. A meeting whose
guests were invited by mail lies in no calendar, so only the person whose mailbox invited changes it. When the person with that copy
goes, another member's copy takes over; without one the event stays as it was. No sharing, end, leave or removal sends a mail, an invitation or a cancellation, or
deletes anything in a calendar.

Reason: the event stays one, follows its organizer, and nobody outside learns of the sharing. Issues: sp-ed8198a2-9de2-4d91-a787-9ee3930f842a, sp-c07c84f7-756b-4e6a-b253-592796a9a1de, sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c.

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

## 10. The owner's approval

He approved the screens on 2026-12-25 with two remarks: subprojects are shared with their project without a further step, also later ones, and
a waiting invitation is found in the app itself, in the profile or the settings too. The screens, his remarks and the controller's four decisions
(tasks in Today, color of events, events of a connected calendar, limits of the first version) are in `issues/decisions/sp-8f57fc03-6223-440a-a6b1-525a9f722da6-approved-screens.md`.
Later the same day the owner replaced two of the four: Today and the calendar hold the tasks assigned to the member or to nobody, and a new task belongs to who makes it
(*Whose day a task is in* of that record), and the limits are those of the table in section 10 of
the client contract. The color of events stands; the decision on a connected calendar holds for the open events of section 6 only.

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
- `issues/decisions/sp-63df3d36-babe-435b-8689-93c1b0eafe51.md`, section 3: a member's Today and timeline hold the tasks assigned to them, as
  there, and also those assigned to nobody (the owner's decision of 2026-12-25).
- `issues/decisions/sp-2085b71e-98df-45c0-8a14-7316a3f40064.md`: confirming an Inbox card into a project of a space stays as built, and the
  person sees "a project". Linking a mail thread is replaced by section 4a.
- The program is not complete with epic 10. Epics 11, 12 and 13 follow, and its end is the last issue of epic 13.

## Actor and model

Actor: claude-delegated-by-david, in thr_nam7n4fs9r, under the owner's instruction of 2026-12-25 ("Technická rozhodnutí dělej dál sám").
Model: claude-opus-5-6. Date: 2026-12-25.
