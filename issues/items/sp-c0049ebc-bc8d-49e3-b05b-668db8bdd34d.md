---
schemaVersion: 1
id: "sp-c0049ebc-bc8d-49e3-b05b-668db8bdd34d"
title: "[shared-spaces-11 18/22] Bring the whole page back when a project returns to a former owner"
kind: "implementation"
state: "open"
stateReason: null
labels: ["spec:approved"]
parent: "sp-5c245428-a287-4510-a69a-8b09b356ad28"
assignees: []
milestone: null
createdAt: "2026-12-28T01:23:40.503Z"
updatedAt: "2026-12-28T01:23:41.917Z"
closedAt: null
source: null
approval: {"specSha256":"dfc0d9b8a2d6ebebd7c4f7a61e291db8f4f359d55bce5a9f4b12d0e6373f4517","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-28T01:23:41.917Z"}
resolution: null
---
**Blocked by:** none

## Context

Found by the review of sp-74f39d4c-d2c0-45d2-b09e-6233d35aacfd, which this issue blocks. sp-934e82ab-8cce-41ce-bf16-b8a050c7ed08 leaves the original document of every shared page detached with the owner and, on the way back, appends to it what was written in the space. sp-b76a935d-a98e-49ac-8805-76eccab2315e lets a project come back to the person who owns the space at that time.

Together they lose text. A shares a project with B and hands the space over. B ends the sharing, so the project is B's; A keeps the detached original of the first share. B writes on, shares the project again and hands that space to A. When A ends it, `listDetachedDocs` (`projectTransfer/returnPages.ts`) finds the old original by the item alone. The return treats it as the original of the second share, appends only what the history of the second space holds and drops the space's document. Everything written between the two shares, and in the first space, is gone for good, and nobody is told. Confirmed by a test: the page holds "by A before", and "by B while shared" and "by B at home" are missing.

## Task

1. The return tells the original of the share that made this space from an older one: only the share of this space names its originals in `project_transfer_pages` (`source_doc_id`, `direction = 'share'`, the same `space_tenant_id`) of the owner's tenant.
2. With an original of this share nothing changes. With an older one the whole present state of the space's page is merged into it as one `system` update of the return's time, before what the space's history holds is judged as already present, in the preparation (`returnContent.ts`) and for a page changed since in the move (`bringPages`). It is merged also when nobody wrote in the space, a page the preparation passes over today because it has no update. The older versions the person has of the page stay in its history. Of the entries of `trashedPages` the older original has, which `appendToOriginal` puts back, only those of a subpage that is still in the trash stay.
3. A page of the space is never dropped unless its content is in the document that stays.
4. `docs/architecture/data-model-and-writes.md`, _Documents and their items_: say which original a return appends to and what happens to an older one.

## Touches

- backend/packages/data/src/projectTransfer/returnPages.ts, returnContent.ts, transferPagesStore.ts
- backend/packages/data/src/__tests__/projectTransferContent.test.ts
- docs/architecture/data-model-and-writes.md (_Documents and their items_)

## Scope

### In scope

- The page of an item that comes back to a person who keeps a detached original of an earlier share.

### Out of scope

- How long a former owner keeps detached originals of a project that never comes back.
- Versions of the time between the two shares: the person gets the present page and their own older versions.
- How many rows the move reads of documents it does not need (the last issue of this batch).

## Acceptance criteria

- A shares, B writes, A hands over, B ends and writes, B shares again and hands over to A, A ends: the page of the project and of a subpage hold every text once, in their order. The same when A or B wrote in the second space. This test fails today.
- The same with the project's history of the second space folded into a baseline.
- A stop after the preparation, and a page changed between preparation and move, end with the same page.
- In A's tenant the versions from before the first share can still be read, and no detached document of a returned item is left.
- A subpage that was in A's trash at the first share and that B restored or purged since has no entry in `trashedPages` of the returned page.
- A project shared and ended twice by one owner comes back as today, and so does one that was handed over and handed back before its end.

## Execution

- Model: `claude-opus-5-6`.
- The program integrates on the branch `feature/shared-spaces`. Work in a worktree created from
  `origin/feature/shared-spaces`; the pull request targets `feature/shared-spaces`, never `develop`.
- Load `implement-issue` first, then the topic skills the Task touches.
- Independent parts of the Task may be split across subagents or a workflow. This issue's thread
  integrates their work, runs the checks of `implement-issue` §4 and owns the pull request.
- Land with the `finish` skill, reading every `develop` in it as `feature/shared-spaces` (rebase, comparisons,
  pull request base, up-to-date check). That branch has no branch protection, so merge only when every
  check `docs/operations/required-checks.md` requires on `develop` is green on the head commit and the
  review bot's verdict has no blocking finding. The owner authorized finishing and merging program
  issues on these terms (program epic sp-8f57fc03-6223-440a-a6b1-525a9f722da6, Delivery process).
- When the Task cannot be delivered as written, stop as `implement-issue` §6 says and report BLOCKED
  with the reason and the smallest specification correction; the controller decides it under the
  Autonomy section of `issues/README.md` and retries. Never ask the owner.
