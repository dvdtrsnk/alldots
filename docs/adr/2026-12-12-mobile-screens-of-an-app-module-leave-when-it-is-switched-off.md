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
  A screen that is not showing data yet, one of another app module, one of a database that belongs to none, and an app
  module that stays on are never touched.
- **A quiet read that finds the database gone finishes a collection too.** When the server answers a read of a
  collection that is showing rows of an app module's database with not found, the collection finishes the same way and
  shows no failure: the answer can be faster than the list. An item already closes on such an answer, as one deleted
  elsewhere. A collection that is not an app module's keeps showing the failure, and so does one opened while its app
  module is already off.
- **Apple: the screen leaves the stack by itself.** The collection screen dismisses itself when the effect reaches it,
  the item screen when its state says it is deleted, as it does for an item deleted here; the items of an app module
  open in a sheet, which that closes. NavigatorUI removes entries only from the end of a stack's path, so nothing
  removes an entry in the middle: a screen that another covers has no observer, its effect waits for the next one, and
  it leaves when it is revealed. The screens above it are never touched.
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

## Consequences

- The profile makes one more request for every change event of its window while it exists, the same as the other screens
  that follow their window.
- A collection that another screen covers leaves when that screen is gone, and shows a loading screen, without its
  title, until it has.
- A ViewModel that finished is closed: it sends nothing and ignores every action, and its host closing it again changes
  nothing.
