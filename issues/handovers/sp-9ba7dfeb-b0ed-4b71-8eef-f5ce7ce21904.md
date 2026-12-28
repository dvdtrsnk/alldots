# sp-9ba7dfeb-b0ed-4b71-8eef-f5ce7ce21904 — [shared-spaces-8 11/15] Keep a member's notes and privacy choice when their event enters a space

Repository-Issue: sp-9ba7dfeb-b0ed-4b71-8eef-f5ce7ce21904

## Delivered behavior

- **Page content keeps an event personal** (`docs/pageContent.ts`): content is a block other than an empty `text` one
  (a block of a type the reader does not know counts), an inline database (a trashed one included) or a subpage. A page
  that was opened and left empty, and a subpage trashed earlier, are no content.
  - `hasPageContent(client, itemIds)` takes no lock; `hasLinkedContent` ends with it, so the attach plan, the pairing
    job and an accepted merge proposal refuse as they do for a transcript (`linkedContent`).
  - `hasPageContentLocked(client, itemId)` decides. `removePersonalItems` calls it for each item after the soft delete
    and `lockTrashedItemBefore` (`FOR UPDATE`), and throws the error of its new `contentFound` argument, which rolls the
    transaction back. The attach answers 409 `The event changed while it was being attached`; the pairing job fails with
    a conflict and its retry leaves the copy personal.
  - `moveToSpace` also runs `hasLinkedContent` once it holds the Events.
  - `createDatabase` reads its parent item `FOR KEY SHARE` and refuses one that is gone.
  - The page of the Invitations item that a pairing would purge is checked the same way: text on it keeps the copy
    personal.
- **A repeated attach applies its own privacy choice**: when the `sourceOfTruth` binding of the existing space Event
  holds another `private_details`, `writeSpaceEvents` first calls `setEventPrivateDetails` (`calendarBindingStore.ts`),
  which sets it on every active binding, and then refreshes the content. A repeat that makes the details private also
  clears `description` and `url` of the live occurrence items of the series it does not write.
  - An attach answers 409 when the Event has the other choice, set by a concurrent attach, at its binding insert or
    before it moves the personal Event. Nothing is lost: the member repeats.
- **A running sync uses the current choice**: `writeInSpace` takes `privateDetails` from the binding row it locks.
- **Locks**: the advisory lock `event-private-details:<space>:<event>` orders whoever relies on the setting (shared:
  `eventKeepsDetailsPrivate`, so both pairings and the attach's last transaction) and whoever changes it (exclusive).
  `takeOverSpaceEventSource` locks the `sourceOfTruth` rows before the item, the order of the sync, the write guard and
  the repeated attach; with the former order a repeat and the takeover after a pairing deadlocked.

## For later issues

- A new path that removes a personal item for good goes through `removePersonalItems` and passes its conflict.
- A new writer of `private_details` takes the lock through `setEventPrivateDetails`; a new reader that copies the value
  uses `eventKeepsDetailsPrivate` inside its transaction. Binding rows are locked before the space Event's item.
- `testSupport/pageFixtures.ts` has `writeFirstPageText` and `appendPageText`, which write a page in the caller's
  transaction, for a test that holds a page write open. The `docs` key is deferred, so the first one checks it early.

## Known limits, left as they were or as the specification says

- After a public attach that failed halfway, a member whose event page has content by then cannot finish or repeat the
  attach: it answers `linkedContent` and changes nothing, so the unfinished space Event keeps its public details until
  it is trashed or the content is removed.
- An attach whose plan is older than another attach that has already moved the Event can still write its content and its
  choice to the space before it answers 409. Closing this needs a mark on the binding that the move is complete.
- `boundEventPushJob.ts` reads the Event and its binding in two statements, so a choice that changes from private to
  public between them could push an Event without its description.
- A repeat by a member whose source of truth was handed to another member fails on `space_event_bindings_source_uq`.
- A relation edge that commits between the relation check and the soft delete goes with the Event.
