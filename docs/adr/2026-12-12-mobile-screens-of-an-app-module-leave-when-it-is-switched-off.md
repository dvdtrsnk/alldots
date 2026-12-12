---
status: accepted
date: 2026-12-12
area: [mobile]
supersedes: []
superseded-by: null
---

# The screens of an app module leave on their own when it is switched off

## Context

[[2026-12-10-mobile-a-switch-of-an-app-module-empties-what-the-device-kept]] drops what a window kept of the databases
an app module closes, and the open screens read again. A collection or an item of the app module that is open then reads
a database the server no longer answers, and shows the failure for it, with the name of the module, until the person
leaves it. The profile does not read again at all: its trash count, which the server answers without the closed
databases, stays what it was before the switch.

## Decision

- **The profile follows the window's change events.** Like the other screens that follow their window
  ([[2026-11-16-open-mobile-screens-reload-after-any-write-of-their-window]]), it reads its account summary again,
  quietly, on every change event: a switch made here and an `appModules` frame both raise one. The figures stay on
  screen while the read runs and when it fails. A newer read supersedes an older one, so an answer that was read before
  the latest event and arrives after it is dropped.
- **The window says which app modules are off.** The list the windows of the process loaded (`LoadedAppModules`) is a
  flow: `AuthenticatedApi.switchedOffAppModules` emits the app modules the list of the account signed in has off, and
  nothing while no list of the account is loaded, so nothing counts as off before the window has learned it. The answer
  of the window's own `PATCH` becomes the loaded list before the open screens are told to read again, and so does the
  list the socket reads after a frame, so a screen usually knows its app module is off before it reads what the server
  then answers for it. When that list could not be read, the not-found answer below is the way out.
- **A screen of an app module finishes itself.** A collection or an item that is showing a database whose key is the key
  of an app module (`AppModuleKey.owningDatabase`) finishes when that app module is reported off: its state goes back to
  its start, with `deleted` set for an item, so nothing of it is shown, the one effect that asks the host to close the
  screen is sent (`CollectionEffect.Close`, `ItemEffect.Close`), and the ViewModel closes, so it asks for nothing more.
  A screen of a database that belongs to no app module, and an app module that stays on, are never touched.
- **A screen that is still reading finishes when its read answers.** The report of the list comes and goes while the
  first read is under way, so the screen remembers the latest set it was told and the one it opened under. When the read
  answers with data of an app module that is reported off, or with not found for a screen whose app module went off
  after it opened (a schema that no longer lists the database, a query or an item the server hides), the screen
  finishes the same way instead of showing the data or the failure; a retry that finds the database gone does the same.
  A screen that opened while its app module was already off, and has not seen it on since, shows the failure of its read
  as before: it was opened for an answer that is a failure.
- **The screen knows its app module before it reads.** A collection opened by its canonical key has the app module in
  the key. One opened by its id, as the overview opens each of its rows, has none until the schema read answers with the
  database, and that read is the one that no longer lists it when the app module went off meanwhile. The target of such a
  collection therefore names the module that owns the database (`CollectionTarget.ownerModuleId`: the overview row
  carries it), and the database an open found replaces it and is kept for a retry, so a collection that read its database
  once and failed later still knows its module. An item knows its module from the key of the database the caller expects
  it in; an item opened without one, and a collection whose target names no module, are attributed to their app module
  once their read has answered with the database, and show the failure of a read that never did.
- **A quiet read that finds the database gone finishes a collection too.** When the server answers a read of a
  collection that is showing rows of an app module's database with not found, the collection finishes the same way and
  shows no failure: the answer can be faster than the list. An item already closes on such an answer, as one deleted
  elsewhere, by setting `deleted` and sending `Close` (it keeps its other state, and the host closes its screen as for
  a delete). A collection that is not an app module's keeps showing the failure.
- **The page of an item finishes the same way, when a switch is the likely reason.** A page screen has no app module
  key, and cannot get one: the page of a project note belongs to a project, and the page of a hidden item (a satellite
  of an app module such as its system project, or a subpage under one, or an item of its database) is answered as one
  that does not exist, which is also how a page that was deleted is answered. The switch is the evidence instead: when a
  read of a page of an item (`NoteEditorSource.Page`) is answered with not found, and the window reported an app module
  as switched off that was not off, without a break, since the editor opened (`ScreenViewModel.anAppModuleWentOffSinceOpening`),
  and no change is waiting to be written or arrived meanwhile, the note editor finishes (`NoteEditorEffect.Close`). That
  holds for the first read, a retry and a read made again after a change event, and a screen that is still reading
  finishes when its read answers, as a collection does. A page that is not found with no app module switched off since
  it opened was deleted, and stays on screen as it did before this decision, as does a page that is not found while only
  app modules that were off when it opened are off; a Journal period and a text its owner keeps are not items an app
  module can close and are never ended by it. The change event that follows a switch always comes after the list it
  switched, so a read the server answered before the window knew of the switch is made again.
- **Apple: the screen leaves the stack by itself.** The collection screen dismisses itself when the effect reaches it,
  the note editor of a page likewise, the item screen when its state says it is deleted, as it does for an item deleted
  here, and one that is created already deleted leaves too; the items of an app module open in a sheet, which that
  closes. NavigatorUI removes entries only from the end of a stack's path, so nothing removes an entry in the middle: a
  screen that another covers does not observe, its effect waits for the next observer, and it leaves when it is
  revealed. The screens above it are never touched. A covered screen is therefore the one exception to leaving at once,
  against the issue's wording that every such screen leaves the stack on its own: removing it from the middle is not
  possible, and dismissing it from above would take the screens above it with it.
- **Apple: the depth of the stack says that a screen is covered.** The screen's own disappearance does not: macOS
  reports no disappearance for a screen another one covers and no appearance when it is revealed, and iOS reports the
  disappearance only once the push has finished. The navigation stack of a tab (`TabStack`) therefore tells the screens
  it shows how many screens it holds, and a screen is covered (`isCovered`, set by `coveredByLaterScreens()` and read
  from `DesignSystem`) while its stack holds more screens than it held when the screen appeared. The collection, item
  and note editor screens observe their shared ViewModel only while they are not covered, and dismiss themselves only
  while they are not covered (`observing(leavingWhen:)`), the same on both platforms: a covered screen takes no effect,
  what it was asked while covered is done when it is revealed, and its dismissal never reaches the screen above it. A
  stack that is not a tab's, such as the one of a sheet, does not tell its depth, so its screens are never covered.
- **Apple: a revealed screen shows what finished.** What the covered screen shows is not left to its observer: a screen
  that appears takes the state of its shared ViewModel at once (`takeCurrentState` of the collection, item and note
  editor screens, called from their `onAppear`), which the shared model offers synchronously, before its observer
  restarts. A screen that was never reported as gone, as on macOS, takes it from the first value of its restarted
  observer. That state is the one of a screen that finished, so nothing of the module is rendered for it beyond the one
  render pass that precedes it.
- **Android: nothing to do yet.** The Android app has no profile, collection or item screen. The shared ViewModels do
  all of it, so a screen added there collects the effect and closes the entry.

## Alternatives considered

- **Removing the screens from the stack in the router when the list changes.** The stack can drop entries only from its
  end, so a screen of another feature above one of the module would go with it; a screen that is not on top would need
  the stack to know which of its entries show the module.
- **Closing only on the not-found answer.** The screen then keeps showing the app module until the answer arrives, and
  an answer that is not read, as when the list is not, would leave it open. It stays as the second way out.
- **Reading the profile again only where the module is switched.** A switch made on another device reaches the window as
  a frame and would leave the count stale.
- **Closing a page on every not-found answer.** The page of a project that was deleted on another device would then
  close too, which no app module asked for; the switch since the editor opened keeps the screens of other pages as they
  were.
- **Observing a screen while another covers it.** Its state would be reset before it is revealed, but every covered screen
  would then map each state of its shared ViewModel, and its effects would need a second consumer that dismisses only
  when the screen is visible. Reading the state once when the screen appears costs one read.
- **Taking a screen to be covered when it disappears.** A covered collection on macOS then kept its observer, took the
  effect and dismissed itself from below, which removed the screen above it and left the collection on the stack; on iOS
  an effect that came while the push was still running was taken and its dismissal was lost.

## Consequences

- The profile makes one more request for every change event of its window while it exists, the same as the other screens
  that follow their window.
- A collection that another screen covers leaves when that screen is gone. It holds the state it had when it was covered
  (the title and the rows of the module) until it is revealed, as nothing observes it, and takes the state of its shared
  ViewModel when it is revealed, which is the state of a screen that finished, without a title, while it dismisses itself
  once its observer has restarted and taken the effect. What can still be rendered is the render pass before the screen
  takes that state; hiding what a covered screen holds for every screen that is revealed would blank each one
  that is returned to, and keeping every covered screen observed would map each of its states for nothing. The stack
  entry of such a screen stays until it is revealed, which no one sees; this stays a deviation from the issue's wording
  that the screen leaves the stack on its own, which only the issue's author can accept, as a screen cannot be removed
  from the middle of a stack.
- A ViewModel that finished is closed: it sends nothing and ignores every action, and its host closing it again changes
  nothing.
- A note editor of a page that is gone ends only when nothing waits to be written and nothing arrived meanwhile, so a
  change that was typed is never dropped with the screen; a write the server refuses is shown as the failed write it
  is.
- A page that is deleted elsewhere while no app module is switched off is not closed by this decision: the screens of
  the pages of other items keep what they did, and are touched only after a switch.
