---
status: superseded
date: 2027-01-01
area: [mobile]
supersedes: []
superseded-by: 2027-01-02-mobile-a-kept-file-stays-readable-to-the-release-before
---

# A page remembers the save that was not answered

## Context

[[2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device]] keeps the base of a page, the text the server last
held, and the local text, what the person wrote since. A save without an answer leaves both as they were, because the
device does not know whether the server took it. When the server did take it and the person typed on, the next save is
refused as stale and merged: over the old base the piece that was stored and the same piece with more behind it are two
different changes in one place, and the merge keeps both, as it must for the texts of two people. One lost answer is
enough to store a piece twice, for good.

Rejected:

- To merge as soon as the read before the next save shows another version. A person who can only read by then is refused
  the merge in place of their own text, and an editor still open, which goes on from that text and its version, would
  take what was typed for something deleted elsewhere.
- To use the sent text as the base only when the server holds exactly that text. One other change anywhere on the page
  doubles the piece again.
- To send the unanswered text again before anything newer. It is a state the person has left since, and a link to a
  subpage that is missing in it would move that subpage to the trash.
- To remember every text sent without an answer. Their number grows with every pause in typing without a connection.
- To drop a piece in `NoteMerge.merge` wherever both sides wrote something alike. Two people who write alike words
  would lose some of them.
- A server that recognises a repeated save. It needs stored data, and the schema is frozen.

## Decision

This adds to [[2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device]], which stays in force.

1. **One more text.** A kept page has, beside its base and its local text, the text that was sent against the version of
   the base and of which no answer is known (`KeptPage.unanswered`). It is in the file before the request goes out. It
   goes when a save of the page is taken, when the server's text is merged into the page and when the local text is
   taken out of the page. Every other answer leaves it, a `409` too: the HTTP client may repeat a request by itself when
   its connection breaks, and the refusal then answers the repetition. Without room for the file the save goes out all
   the same and nothing is remembered.
2. **A read before the next save.** A page that remembers a text reads the server's page before it is saved again, by
   whomever. With the version of the base the server did not take the text, and the local text is remembered in its
   place. With another version the remembered text stays, as it may have made that version. Either way the local text
   then goes out against the version of the base, so a page is still merged only after a `409` or `412`. Every other end
   of the read is what it is after a `409`. This read is none of the merge rounds. So a page remembers one text at most.
   A read that succeeds does not end an offline state, the answer to the save after it does: otherwise a connection
   that loses only saves would start one try after another without a pause. A writer is told the version of a merge also when the merge
   is the text it sent, because an editor that went on from the old version would lose text after a later refusal.
3. **The merge starts from what both hold.** The base of that merge is the base with every change that the remembered
   and the server's text made alike (`NoteMerge.mergeBase`). Both are compared with the remembered text. A block counts
   when the server holds it unchanged, a stretch of a line when it is the same as a whole between two characters that
   all three texts hold, and a type, an indent, a tick, a toggle and a page id when they are the same. Of two equal
   letters or blocks side by side it can stay open which one the server holds; when its text is then as near to the base
   as to the remembered text, that text was not taken and the base stays. Where anything else is not certain the base
   stays too and the merge keeps both: a text that is there twice can be repaired by hand, a lost one cannot.
4. **A move takes it along.** A page carried to another tenant or to the server's id keeps its remembered text. Where
   two copies become one, the local text of the older copy is merged by point 3 with the newer base as the server's
   text; with one version in both, over its own base. The joined page remembers the text of the newer copy, else that of
   the older one when both name one version. With another version that save is settled, and its text beside the newer
   base would bring back what was deleted.

## Consequences

- A text whose answer was lost is stored once, also after the app was ended, a move or hours without a connection. It
  costs one read before the next save, one more write of the page's file before each save, and, where the server has
  another version, a save that is known to be refused.
- A piece can still be stored twice when somebody else wrote directly at it or inside it before the next save, when the
  server replaced an id in it in another tenant, when two copies of one version each remember a text, and when the
  device has no room for the file.
- When the save was not taken, somebody else wrote exactly the same text in the same place and the person then took
  their own back or changed it, the other's goes with it. The device cannot tell it from its own stored text.
