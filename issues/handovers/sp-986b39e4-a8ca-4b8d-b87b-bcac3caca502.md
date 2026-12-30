# Handover: the owner of a shown health record sees its files once

Repository-Issue: sp-986b39e4-a8ca-4b8d-b87b-bcac3caca502

## Delivered behavior

- `GET /api/shared-projects/copies` names, besides each `healthRecord` pair, one pair for each file the record brought
  into the space: `kind: "file"`, the person's file as `originalId`, the item of the space as `copyId`, no projects.
  Only the person whose record it is gets them; subpages are not named.
- The pairs of record files come first in the answer, so a project's own copy of the same file is the last one of its
  space (`CopyList.of`).
- The rows are read by `listRecordFileCopies` (`sharedHealthRecords/store.ts`) with the person's membership; an
  original that is trashed or in a closed app module is left out.
- No production code of the apps changed; they leave the copy out by id.

## Notes for dependants

- None.

## Known limits

- Moving a task that uses a file of a shown record with bytes into the shared project fails with
  `health_record_locked` in the move, as it did before this change; the case of two copies of one file is reachable
  there only for a file without bytes.
- A file pair is named as long as its row stands in the space, so between the removal of a link and the job that
  erases the copy the owner still gets it.
