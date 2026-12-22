---
status: accepted
date: 2026-12-22
area: [mobile]
supersedes: []
superseded-by: null
---

# A page's text refused because the member is a viewer leaves the page

## Context

[[2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device]] keeps the text of a note page that was not saved on
the device and sends it again later; its §4 leaves the text there after any refusal but a `404`. In a shared space an
editor can be made a viewer while a note is open. The server then refuses the save with `403 space_read_only`, and
every later one: the kept text would be sent, refused and shown again on each read, so the member would never see the
page the others write, in an editor that is read-only by then. If the member became an editor again, the next read
would send the old text to everyone without anyone asking for it.

## Decision

- When the `PUT` of a page of a space answers `403` with the code `space_read_only`, whether an editor, a background
  write or a read that writes first sent it, the text leaves the page. The page keeps the base, the text the server
  last held, and is read again at the next read, or shown from the base without a connection. The write answers its
  failure.
- The refused text is recorded among the refused changes of the queue
  ([[2026-12-16-mobile-the-device-answers-a-write-at-once-and-the-server-decides]]), as a change of its item that the
  server rejected. A page has one such record; a later refusal takes its place, because closing the editor writes the
  text once more. The page and the record change under one hold of the store's lock.
- The newest refused text of a page is the listed one: a text that was sent again and is refused after a newer text of
  its page was listed is not recorded.
- An editor that stays open over the refusal goes on from a text the page does not hold any more. The refused text is
  recorded with the server's text it was written against, and the next save of such an editor is merged against that
  one, so nothing typed before the refusal is taken for deleted. That ends when a later text of the page is saved: a
  writer then goes on from the saved text.
- The person sends it again or discards it. Sent again, it goes through the queue with the `If-Match` it was written
  against and is not merged, so it never overwrites a newer text; refused again, it is recorded again. A save of a page
  is still not a queued write otherwise: only a refused text that is sent again waits in the queue.
- A refused page text belongs to its page. When the space is lost it is deleted with the space's pages, recorded or
  waiting to be sent again, and one whose refusal arrives after the loss is not recorded. The space's other queued
  writes stay listed as refused, as [[2026-12-19-mobile-a-spaces-content-is-kept-apart-and-deleted-when-the-space-is-lost]]
  says.
- Every other refusal does as before: a `404` forgets the page with its text, and any other one, such as a `403`
  without that code or a `403` of a personal page, keeps the text in the page.

This narrows §4 of [[2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device]] ("Any other failure is returned as
it came; the text stays on the device") for this one refusal. Everything else in that record stays in force.

Rejected: keeping the text in the page and showing the server's beside it. The screens that list refused changes exist
already, and a text in the page is sent by the next background write.

## Consequences

- A member who is made a viewer sees the space's page as it is, and finds what they typed among the refused changes.
- A member who is an editor again decides whether the old text is sent; against a page that changed meanwhile it is
  refused, and they copy it over by hand.
- The refused list can hold the whole text of a page of a space, so `OfflineLayer.forgetSpaces` has to delete it there.
