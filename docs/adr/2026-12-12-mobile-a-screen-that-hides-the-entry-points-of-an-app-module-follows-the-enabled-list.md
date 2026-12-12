---
status: accepted
date: 2026-12-12
area: [mobile]
supersedes: []
superseded-by: null
---

# A screen that hides the entry points of an app module follows the list of the app modules that are on

## Context

[[2026-12-12-mobile-screens-of-an-app-module-leave-when-it-is-switched-off]] makes the screens of a database an app
module owns finish when the window reports the app module off. A screen that stays open and only offers a way into an
app module is another case: the Overview row into Recordings, the recordings and the recorder on the page of an event,
the mark of a ready transcript in the Journal, the icon of a transcription problem in Semp. Its data is not a database of
the app module, so nothing finishes it, and while the app module is off every way in from it ends in a screen that the
server answers with not found.

The report that exists, `AuthenticatedApi.switchedOffAppModules`, answers the other question and with the opposite
default: nothing counts as off until a list is loaded, because leaving a screen that was open on a wrong guess is worse
than a screen that shows an error for a moment.

## Decision

- **The window says which app modules are on.** `AuthenticatedApi.enabledAppModules` emits the app modules that the list
  the windows of the process loaded has on, each time that changes. While no list of the account is loaded it is the
  empty set, and an app module the list does not name is not in it, so an app module counts as off until the window has
  learned the list, as it does for an account that switched none on. It is built on the loaded list that
  [[2026-12-12-mobile-the-first-load-after-a-launch-compares-with-the-list-the-device-kept]] describes, so a connect, a
  frame and the answer of the window's own switch update it and nothing new is loaded.
- **The ViewModel of the screen follows the one app module it hides things of.** It calls
  `followAppModule(enabledAppModules, AppModuleKey.X) { ... }` and carries the answer in its state as a typed flag
  (`transcriptsEnabled`), `false` until the first answer and kept through every reset the ViewModel does. The native screen
  reads the flag and nothing else; it does not read the list and does not decide what an unknown list means.
- **What the screen hides is decided in a function of the state.** On Apple, a screen asks its state (`MeetingState`,
  `JournalState`, `SempStatusState`) or the rows built from it (`OverviewRows`), never a boolean its caller chose, so a
  test of the decision tests the screen's wiring too.
- **A screen does not read what belongs to the app module while the flag is off.** The server answers not found for it,
  and a page that reads it together with its own data would fail as a whole. It reads again, quietly, when the flag turns
  on, and drops what it showed when the flag turns off.
- **What is already in hand is not taken away.** A take that is open, a file on its way or a file that failed to upload
  keeps the recorder that can end it, whatever the flag says; the entry points that start something new go.
- **A read of the list that failed is read again.** After a connect or a frame whose read of the list failed, the sync
  socket reads it again with the backoff of a reconnect until a read succeeds, although a list is loaded
  (`LoadedAppModules.needsRead`), and tells the windows as for a frame when it did. Until then the flag stays what the
  last list said.

## Alternatives considered

- **Reuse `switchedOffAppModules` and show an entry point unless its app module is reported off.** Before the first list
  every entry point would show, and the person who switched none on, the default of a new account, would see all of them
  until the list arrives and then lose them.
- **Count an app module as off while the last read of the list failed.** The entry points would disappear on a timeout
  of the read after a frame about another app module, and come back with the retry; with the retry alone they are wrong
  only for as long as the server cannot be read, which the socket that carries the frame can also not tell.
- **Each screen reads `GET /api/app-modules` itself.** One request per screen, and a list that differs between screens
  for as long as their reads are apart.

## Consequences

- Another app module whose entry points a screen hides adds its key, hands `api.enabledAppModules` to the ViewModel
  through the factory and the SDK, follows it in the ViewModel, carries a flag in the state and decides in a function of
  the state; nothing is added to the window.
- The flag can be `true` for as long as it takes the socket to read the list again after a frame whose read failed, and an
  entry point shown then leads to the not-found screen of the app module, as the screens of a database do.
- Taking the recorder away only when it holds nothing means a recorder that failed without a file, which only offers a
  new take, goes with the flag.
