---
status: accepted
date: 2026-12-30
area: [mobile]
supersedes: []
superseded-by: null
---

# A note's editor reads where its page is

## Context

`2026-12-26-mobile-a-waiting-change-keeps-its-address-and-its-text-is-listed` lets only undo and redo follow a moved
item, and `2026-12-29-mobile-the-read-of-a-created-task-follows-it` adds the read of a created task. A screen learns of
the move and replaces itself. An editor somebody types in is not replaced before the typing stops, and until then the
failed reads of its old address put a banner above a page that is there and right.

## Decision

The reads of an open note's editor go to the tenant its item is in: the text, which follows the kept page, and the
summary and the check for a shared record, which `MovedItemReads` sends.

- A first `410 item_moved` is followed in the same read. After it nothing of the editor asks the old address.
- Without a connection and with nothing kept at the new address, the device answers from what it still keeps under the
  old one, without a request.
- The app is still told of the move, once for each editor and move, also when it was known before the editor opened, so
  the screen is replaced when it can be.

This narrows the rule of both records; their other decisions stand. Every other read of a screen fails on a moved item,
and so does a read made for no editor, such as those that fill the device for later.

## Alternatives

- `FollowsMovedItems`, as undo and redo use it: it starts at the old address every time, so each check of the editor
  would send a request that is answered `410`.
- Replacing the editor at once: the caret, the keyboard and the keys pressed meanwhile would be lost.
