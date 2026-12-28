---
schemaVersion: 1
id: "sp-bb9b2e89-8c91-4ac2-9ba5-e7ca6adfb219"
title: "[shared-spaces-1 08/08] Check the epic's exit criteria and plan the next epic"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a"
assignees: []
milestone: null
createdAt: "2026-12-17T22:00:07.026Z"
updatedAt: "2026-12-18T10:28:25.659Z"
closedAt: "2026-12-18T10:28:25.659Z"
source: null
approval: {"specSha256":"18713cdebc6b1fc31097cc29a7835c87cd8161a5851f6fc8c4d8f74552b09bff","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-17T22:12:38.118Z"}
resolution: {"pullRequests":[],"commit":"2d3aa3a8929f9e5a2e3ebadd70fdaac93293c2b2","at":"2026-12-18T10:28:25.659Z"}
---
**Blocked by:** sp-6fd01aeb-6224-4a84-acd6-4045bf2480cc, sp-67fd9d02-8aff-439c-ae68-3d922dd5c4ff, sp-0f2a5c3e-f28c-4791-b73a-f0689e507f2a, sp-069dc49b-4a7e-4bc5-8109-30861db7842f, sp-0b63add0-1a5e-42d2-bcba-8fbfa93ed464, sp-9b9c046d-aaec-4b7f-8460-dbdfd3dd31e8, sp-874fc903-0e2d-4f7a-ac36-54fdfc81b147

## Context

Last issue of epic sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a of the shared spaces program (sp-8f57fc03-6223-440a-a6b1-525a9f722da6). Every epic of the program
ends with a planning issue like this one: it checks that its epic delivered what it promised and
plans the next epic from the program epic and from what this epic learned. It writes issue records and
a handover, never product code.

The program epic (sp-8f57fc03-6223-440a-a6b1-525a9f722da6) holds the binding behavior specification, the decisions, the open
decisions, the architecture direction, the roadmap and the delivery process, including the
program-scale issue rule (one issue = one coherent capability slice, three to eight implementation
issues per epic, every implementation issue ends with an `## Execution` section naming
`claude-sonnet-5-5`) and the rule that the last issue of each epic is a planning issue on
`claude-opus-5-5`. This epic's record (sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a) lists its exit criteria. The handovers of this epic's
issues (sp-6fd01aeb-6224-4a84-acd6-4045bf2480cc to sp-874fc903-0e2d-4f7a-ac36-54fdfc81b147) record what was built, what was decided along the way and what was left.

## Task

1. **Exit check.** Check every exit criterion of sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a against `origin/feature/shared-spaces`: name the test or
   document that proves it and run the tests. Record the result per criterion, with evidence, in the
   handover. An unmet criterion becomes an issue of the next epic; when it is a defect in delivered
   code it is the next epic's first issue and blocks the others that depend on that code.
2. **Choose the next epic.** Read the program epic, the handovers of this epic and the code the next
   epic will change. Take the next roadmap entry unless what this epic learned requires merging,
   splitting or reordering entries; record any change and its reason in the handover and in the
   program epic's Roadmap section. When the next epic needs a decision listed under "Open decisions" in
   the program epic, or any product decision the program epic does not answer, decide it: choose the
   option that best fits the behavior specification, record it in `issues/decisions/<id>.md`
   (question, options, decision, reason, actor `claude-delegated-by-david`, model, date) and add it to
   the program epic's Decisions marked as delegated. Never ask the owner. When the roadmap is finished, plan nothing, record in the
   handover that the program is complete, and go to step 6.
3. **Write the next epic.** Create it as a child of the program epic with `node
   .github/scripts/issues.mjs create '<title>' <body> --kind epic --parent sp-8f57fc03-6223-440a-a6b1-525a9f722da6`, titled
   `[shared-spaces-<n>] <name> — epic`, with sections Context, Decisions (the epic's load-bearing
   choices with question, adopted answer and reason), Behavior specification and Exit criteria, in the
   form of sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a.
4. **Write its issues.** Follow `.claude/skills/define-behavior/SKILL.md` Phase 4 and Phase 5 with
   these changes, which the program epic's delivery process sets:
   - the program epic and the new epic stand in for the user-approved specification of Phases 1 to 3;
   - the decomposition makes program-scale issues: three to eight implementation issues, each one
     coherent capability slice that may hold several mechanisms built and tested together; step 7
     (one mechanism per issue) does not apply; step 8 (no overlapping `## Touches` between issues that
     can be eligible at the same time) does;
   - every implementation issue follows `.github/ISSUE_FORMAT.md` and ends with the `## Execution`
     section of this epic's implementation issues, copied unchanged;
   - Phase 5 runs as written (two independent auditors, the consensus gate, at most two rounds) and
     approves the implementation issues with `node .github/scripts/issues.mjs approve <id> <sha256>
     claude-delegated-by-david` under the Autonomy section of `issues/README.md`.
5. **Add the next planning issue.** Create the next epic's planning issue as its last child: this
   issue's body with the epic, issue and program ids replaced and nothing else changed, blocked by
   every implementation issue of the new epic, approved like the others.
6. **Complete.** Write the handover (exit check, the next epic's id and issue ids, roadmap changes,
   advisory audit findings left open, anything the controller must know), run `node
   .github/scripts/issues.mjs validate`, complete this issue with `issues.mjs complete`, and land
   everything in one pull request.

## Touches

- issues/items/ (the new epic and its issue records, this issue's record)
- issues/handovers/ (this issue's handover)
- issues/decisions/ (delegated decisions)
- issues/items/sp-8f57fc03-6223-440a-a6b1-525a9f722da6.md (Roadmap, Decisions and Open decisions sections)

## Scope

### In scope

- The exit check, the next epic, its implementation issues and its planning issue, the delegated
  decisions, the program epic's Roadmap, Decisions and Open decisions sections, the audit and approval, this issue's completion.

### Out of scope

- Any change to product code, tests, documentation under `docs/` or skills.
- Changing the program epic's behavior specification or delivery process.

## Acceptance criteria

- The handover records every exit criterion of sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a with its evidence and result.
- Either the next epic exists as a child of sp-8f57fc03-6223-440a-a6b1-525a9f722da6 with three to eight approved implementation
  issues and an approved planning issue blocked by all of them, or the handover states that the
  roadmap is finished.
- Every new implementation issue passes `node .github/scripts/issues.mjs validate`, ends with the
  `## Execution` section, and no two issues that can be eligible at the same time declare overlapping
  `## Touches`.
- The new epic's first issues are listed by `node .github/scripts/issues.mjs ready` once this pull
  request is merged.
- The pull request changes nothing outside `issues/`.

## Execution

- Model: `claude-opus-5-5`.
- The program integrates on `feature/shared-spaces`. Work in a worktree created from `origin/feature/shared-spaces`; the
  pull request targets `feature/shared-spaces`. Load `implement-issue` first; read
  `.claude/skills/define-behavior/SKILL.md` and `.github/ISSUE_FORMAT.md` before writing any issue.
- Use subagents for reading code and for the two auditors of Phase 5; the decisions, the issue
  bodies and the consensus gate stay with this thread.
- Land with the `finish` skill, reading every `develop` in it as `feature/shared-spaces`; merge only when every
  check `docs/operations/required-checks.md` requires on `develop` is green on the head commit and the
  review bot has no blocking finding. The owner authorized this (program epic sp-8f57fc03-6223-440a-a6b1-525a9f722da6, Delivery process).
- Never ask the owner; decide as Task step 2 says.
