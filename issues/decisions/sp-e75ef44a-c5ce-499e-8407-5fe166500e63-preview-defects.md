# Three defects of the owner's preview

Issues `sp-e75ef44a-c5ce-499e-8407-5fe166500e63` (subpage), `sp-fd0d9c55-4d30-479c-892e-2297579756b2` (keyboard) and `sp-2bf707f8-b56e-4a29-81f9-1daffb18fcc5` (session of a preview that is gone). Looked up in the code at `d71fd7146`.

## Question

On 2026-12-25 the owner put defects of `develop` that they met in the preview into the program. What does each issue repair, and how far does it go?

## Options considered

**The subpage in the notes of a project**
- *Open it on the project's screen, in place of the notes.* Rejected: a subpage is a page of notes everywhere else, with its title and its way back.
- *Give the details of a task and the Inbox card the same router.* Rejected: both edit a text and not a page, so they have no subpages. The empty router is right there.
- *A request of the Collections feature that the app maps to its page of notes, as for the Notes feature and the diary.* Chosen.

**The keyboard over the edited task**
- *Name a repair now.* Rejected: the code that should prevent it exists, and why it has no effect is not known. Two suspicions are in the issue, marked as such.
- *Ask for a test that fails first.* Rejected: Apple tests do not run in the program, and the part that decides (`CardReveal`) has a test that passes.
- *Reproduce it by hand, find the cause, repair that.* Chosen.

**The session of a preview that is gone**
- *Carry the server's address in the phase `unreachable` and compare it.* Rejected: not needed. The check runs only after the preview's own server answered. Should the session be of that server after all, it is signed out while the device keeps nothing for it, and the form signs the preview's user in again.
- *Offer to sign out on the notice.* Rejected here: it changes a screen of the normal app and still asks the person to act in a build that is meant to sign in alone. It stays a follow-up.
- *Sign it out in the check.* Chosen, with a wait as long as the request may take.
- *Leave the late answer of a restore for later.* Rejected: the check restores the session a second time, so that answer can undo its sign-out.

**The label `PREVIEW T12 · n`**
- *Put it back into the app.* Rejected: `ff486e351` removed it on purpose, and the version in RoamRun names the thread.
- *Correct the documents.* Chosen, with the number of sign-ins that open the debug menu: five since the same commit, not ten.

## Decision

One issue for each, blocked by nothing. They do not block the exit check `sp-67069851-d27d-47bf-bc7d-8823a0b392a8`. Their parent is the program epic, because the epic for the new goal does not exist yet.

## Reason

All three hold for the new goal, where a shared project is an ordinary project in the ordinary screens. The screens of spaces that go away are touched by none.

**Tried.** Two tests of `HttpAuthRepository` on the JVM: a restore waits, the person signs out, the answer comes. With a `502` the status became `Unreachable`, with a `200` it became `SignedIn`; `SignedOut` was expected in both. They are not committed; the issue asks for them. Everything about the Apple app was read and not run. The numbers on the keyboard are those of the preview.

**No shared file.** The three name no file in common, and none that [shared-spaces-10 35/39] (`sp-ae14697f-8dc3-4810-a02a-e5e8a6230913`), 36 (`sp-79abbc6b-da28-4115-9b39-5650078a8969`), 39 (`sp-8517d2aa-f71b-4543-b33c-7577dd193ce9`), 40 (`sp-247a1cb4-165d-4dac-ba70-ff6a5b312994`) or the drafts of 37 and 38 name.

## Exact changes

- `issues/items/sp-e75ef44a-c5ce-499e-8407-5fe166500e63.md`, `issues/items/sp-fd0d9c55-4d30-479c-892e-2297579756b2.md`, `issues/items/sp-2bf707f8-b56e-4a29-81f9-1daffb18fcc5.md`: new
- `issues/decisions/sp-247a1cb4-165d-4dac-ba70-ff6a5b312994-preview.md`: the results of findings 1, 2 and 3 name these issues

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
