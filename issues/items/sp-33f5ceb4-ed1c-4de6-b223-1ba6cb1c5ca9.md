---
schemaVersion: 1
id: "sp-33f5ceb4-ed1c-4de6-b223-1ba6cb1c5ca9"
title: "[shared-spaces-2 07/07] Check the epic's exit criteria and plan the next epic"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-416ed98c-6052-4797-abf9-a53ffd41450a"
assignees: []
milestone: null
createdAt: "2026-12-18T10:11:57.896Z"
updatedAt: "2026-12-18T22:04:25.625Z"
closedAt: "2026-12-18T22:04:25.625Z"
source: null
approval: {"specSha256":"fa52e9b246510322b17f007534967acec8bffd9664fd431d45bea1af51f000ee","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-18T10:28:03.969Z"}
resolution: {"pullRequests":[],"commit":"eb63af47b5677e8b8991098d1b4e9b769cc88d50","at":"2026-12-18T22:04:25.625Z"}
---
**Blocked by:** sp-4a577834-4e66-4eb2-99eb-264d289cf18f, sp-edf4606c-c6a1-4396-aedc-e4a0577fdfbb, sp-7e88216a-df6f-4a4c-abc5-9f6dd8595539, sp-ad908dd5-3fcc-4cb0-a6ba-f0239797d674, sp-9f78d827-df7e-4684-a384-5af1a06d2dd2, sp-9828a42a-b2e0-4c0a-95da-7eda6b38d3d9

## Context

Last issue of epic sp-416ed98c-6052-4797-abf9-a53ffd41450a of the shared spaces program (sp-8f57fc03-6223-440a-a6b1-525a9f722da6). Every epic of the program
ends with a planning issue like this one: it checks that its epic delivered what it promised and
plans the next epic from the program epic and from what this epic learned. It writes issue records and
a handover, never product code.

The program epic (sp-8f57fc03-6223-440a-a6b1-525a9f722da6) holds the binding behavior specification, the decisions, the open
decisions, the architecture direction, the roadmap and the delivery process, including the
program-scale issue rule (one issue = one coherent capability slice, three to eight implementation
issues per epic, every implementation issue ends with an `## Execution` section naming
`claude-sonnet-5-5`) and the rule that the last issue of each epic is a planning issue on
`claude-opus-5-5`. This epic's record (sp-416ed98c-6052-4797-abf9-a53ffd41450a) lists its exit criteria. The handovers of this epic's
issues (sp-4a577834-4e66-4eb2-99eb-264d289cf18f to sp-9828a42a-b2e0-4c0a-95da-7eda6b38d3d9) record what was built, what was decided along the way and what was left.

## Task

1. **Exit check.** Check every exit criterion of sp-416ed98c-6052-4797-abf9-a53ffd41450a against `origin/feature/shared-spaces`: name the test or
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
   form of sp-416ed98c-6052-4797-abf9-a53ffd41450a.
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

- The handover records every exit criterion of sp-416ed98c-6052-4797-abf9-a53ffd41450a with its evidence and result.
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
