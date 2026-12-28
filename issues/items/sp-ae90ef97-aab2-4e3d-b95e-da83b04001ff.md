---
schemaVersion: 1
id: "sp-ae90ef97-aab2-4e3d-b95e-da83b04001ff"
title: "[shared-spaces-10 08/09] Review what this epic adds and write the program summary"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8"
assignees: []
milestone: null
createdAt: "2026-12-23T17:48:18.690Z"
updatedAt: "2026-12-24T09:04:59.921Z"
closedAt: "2026-12-24T09:04:59.921Z"
source: null
approval: {"specSha256":"bd00486368c455651d6819d00ae19a08ca65600d01a25e4f4cb135c1ba9ee62e","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-23T19:47:52.839Z"}
resolution: {"pullRequests":[],"commit":"d1d048c80283ea0a29081fdc2726d0b67e3aedb6","at":"2026-12-24T09:04:59.921Z"}
---
**Blocked by:** sp-9157b2c9-f02f-4fb2-b534-7b514cc26f7f, sp-7ad9873d-16aa-49f8-b5ce-2f2ca152f8b3, sp-42b8b244-9648-446c-aec4-0e90a125d3ec, sp-da947f17-ffba-4161-a46f-5656ba6844d7, sp-7e8a63d9-19d4-4403-83da-302dfb37aacd, sp-641c0741-5afd-4121-aee9-d22844e15528, sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68, sp-834a0337-dc61-419c-af42-313f9a49e05f, sp-28e26920-0b44-44fa-bd4e-65fa86d8ad5f, sp-a91333e5-a3ca-440f-88ae-434c6c8c617f, sp-d8c4d874-c8de-4f6d-a3ee-6b1547cfe128, sp-3120eedf-cf3f-4b66-8093-482ad268fe21, sp-cc4a834c-2124-484f-b42d-65e9fdf01c7f

## Context

Part of epic sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8, the last of the shared spaces program (sp-8f57fc03-6223-440a-a6b1-525a9f722da6). sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68 reviewed the
program's isolation on the code merged when it started. This issue covers what was merged after it, and leaves the summary
the controller needs for the final pull request from `feature/shared-spaces` to `develop`. It writes records and no product
code.

## Task

1. **The last pass.** Read the difference between the commit sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68 reviewed and `origin/feature/shared-spaces`, with the
   scope table and the rule for findings of sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68. The areas that are new since: the export of a space (its
   routes, the classification of tables, the transfer), the erasure of a purged member, a day of a series written into a
   member's calendar, the named target of a copy, the bytes kept after a lost commit, and every fix of the review's findings.
   What `develop` brought by a merge is read only where a space reaches it. Two independent reviewers per area and one that
   refutes are enough. The full tenant isolation suite is run on the commit read last.
2. **A finding** that the rule makes an issue is written, approved and blocks the epic's planning issue, as sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68 says. The
   next such pass covers only that issue's change and is part of that issue. When there is none, the record says that the
   final isolation review has passed.
3. **The program summary**, in this issue's handover under the heading "Program summary". It is written for a reader who
   knows `develop` and not the program, from the code, the program epic, the epics' decision records and the handovers:
   - what the program adds, by area, in the terms of the specification;
   - every difference from `develop` that is not the program's own feature: changed rules of existing code, schema, CI,
     scripts, tests, skills and review rules, with those the pull requests that merged `develop` name in their description
     (the last of them #2359 and the ones after it);
   - the decisions, each in one line with its record, owner decisions apart from delegated ones;
   - the known limits, by area, one line of reason each, merged from the handovers of the planning issues and of the review
     and checked against the code: what was fixed since is left out. An agent session does not keep the previous owner as its
     actor through an ownership transfer: the actor is read at every call;
   - defects of `develop`'s own code that the program found and did not change;
   - follow-up work: shared spaces in the native Mac app; the Apple tests and UI flows the owner's decision left out, with
     the pull requests that list them NOT RUN; an export and an account deletion in the Apple app; Android;
   - how to verify and to revert: the integration as one merge, and that every database is recreated from the baseline.

## Touches

- `issues/items/` (new issues if there are any, the `Blocked by` line and approval of the planning issue, this record),
  `issues/decisions/`, `issues/handovers/`

## Scope

### In scope

The pass, its record and the summary.

### Out of scope

- Any change to code, tests, `docs/` or skills. The final pull request itself, which the controller opens.
- Reviewing again what sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68 covered.

## Acceptance criteria

- `issues/decisions/` holds a record under this issue's id with both commits, the areas, every candidate with its verdict and
  proof, and the sentence that the final isolation review has passed, or the approved issues that stand against it.
- The full tenant isolation suite passed on the commit read last; the run is in the record.
- The handover holds the program summary with every section the Task names; each known limit in it is true of the code at
  that commit.
- `node .github/scripts/issues.mjs validate` passes and the pull request changes nothing outside `issues/`.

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
