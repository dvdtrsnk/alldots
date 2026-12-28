# Handover: the whole page comes back when a project returns to a former owner

Repository-Issue: sp-c0049ebc-bc8d-49e3-b05b-668db8bdd34d

## Delivered behavior

- **Which original** `transferPagesStore.listSharedSourceDocIds`: only the detached documents the share of the returned
  space made its pages from are originals of that share. Any other detached document of a returned item is older.
- **An older original** gets the whole present state of the space's page merged as one `system` update
  (`returnPages.appendToOriginal`, option `wholeState`), in the preparation and, for a page changed since, in the move.
  `mergedThrough` says when a page nobody wrote to still has to be merged.
- **`trashedPages`** of an older original: only entries of pages in the owner's trash are put back. The merge itself
  removes the others and brings the entries the space's page lists.
- An original of this share is treated as before.

## Notes for dependants

- In the move the space's documents are gone from its tenant, so `returnPages.takenStates` builds the whole state from
  the taken `doc_snapshots` and `doc_updates` rows.

## Known limits

- An older original of an item purged while away stays detached with its former owner, and a trashed subpage under it
  cannot be restored or purged.
- A merge into an older original does not carry the last editor of the space's page: `last_edited_at` is the time of the
  return and `last_edited_by` stays as the original had it.
- Versions of the last space and of the time between the shares are not in the older original.
