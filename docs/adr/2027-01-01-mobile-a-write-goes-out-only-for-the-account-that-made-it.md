---
status: accepted
date: 2027-01-01
area: [mobile]
supersedes: [2026-12-31-mobile-a-page-is-written-only-for-the-account-that-wrote-it]
superseded-by: null
---

# A write goes out only for the account that made it

## Context

A change can wait on the device, behind another change or for an answer, while the person who made it signs out and
another one signs in. A session taken from the storage only as a request is sent is then the next person's. Where that
person may write too, as another member of a shared project may, the change is made in their name, and a capture lands
in their Inbox. This touches the queue, the captures, the undo, every screen that lives on past a sign-out (the sleep
sheet, the task list, a page on the Mac, a second window of the iPad) and the preferences.

[[2026-12-31-mobile-a-page-is-written-only-for-the-account-that-wrote-it]] settled this for the text of a page and some
writes of the note editor. This decision replaces it with one rule for every write.

## Decision

**A request can name its account.** `WrittenFor`, an element of the coroutine context, names the account its requests
are for, or nobody. `AuthenticatedApi` compares it with the very session it sends with. For another account, and when
nobody is signed in, the request is held back: it is not sent, queued or kept, it does not end the session, and it
fails as `UNAUTHORIZED` without a status. A request of a coroutine without the element goes out with the session
signed in.

The rule lives below the screens: `AuthenticatedApi` compares the account of every request that names one. The queue,
the captures, the pages and the undo name theirs. The work of a screen belongs to the account of its first request,
the making, copying and restoring of a subpage included.

- **A screen.** `viewModelScope` of every `ScreenViewModel` carries a `WrittenFor` that is open until the first request
  settles it, once and for all. A screen that is still there when another person signs in sends nothing more, and keeps
  no capture. Work that names its account itself replaces the element. The requests of a sign-out name the session that
  ends, so one screen can sign out one person after the other.
- **The queue and the captures.** `QueueSender` takes the account with every request and has no form without it. A
  capture is delivered as a whole with the one session its owner was read from.
- **Undo.** A step belongs to the account its change was made for, and is made only for it. It is not stored when that
  account is not signed in any more, and it is dropped without a request or a notice when it is met, or ends, after the
  account changed. An undo asked for by one person never goes on to a step of the next.
- **The recordings and the preferences.** A round of recordings and a run of the preferences belong to the account they
  began for. A run whose account changed fails and stores nothing.

**Held back says nothing about the server.** It is told from no answer, which is `UNAVAILABLE` without a status, and
asked for first. The device does not count as offline, no attempt and no refusal is counted, and no retry is planned.
The replay of that account stops, and what the account signed in has waiting is replayed. A capture stays with its
owner for their next sign-in. The device's own copy of a setting is not put back, for it is the next person's by then.

**The author of a page.** It is the account signed in when the person tapped "Save" on an item's page, or when typing
began in the note editor on a page with nothing unwritten; in a screen that has sent a request, the account the screen
belongs to. A step of undo or redo keeps the author of its change.

**Every sign-in is an author and an account of its own**, also of the same person, because signing out removes what the
device kept.

## Consequences

- A text that still waited at the sign-out is gone once its screen is closed, as is everything else signing out
  removes. A capture waits for its owner.
- While the note editor stays open, it still shows the text, and its save fails. An item's page shows the failure, and
  the draft is gone once the save, or trying it again, is refused for the account.
- A screen that was open before a person signed out and in again has to be opened anew before it can write.
- A screen that sent no request before the change of person belongs to the next one. The wake settings change the
  device before they send, so they also remember who opened them and take no change once that account is not signed in.
- Work that starts its own coroutines outside `viewModelScope` has to hand the element on, or it goes out for whoever
  is signed in.

One consequence of [[2026-12-31-mobile-a-page-save-outlives-its-item-viewmodel]], which stays accepted, was not exact.
It holds as follows: A save that fails after the screen closed tells nobody at once. Where the device keeps the offline
set, it holds the text of a save the server could not take. A text refused because the member only reads the project, or
whose item is gone, is listed among the refused changes instead, unless the person deleted the item on this device.
Without the offline set, when the device could not keep it, or once the person signed out, the text is gone.
