# Canonical issue format

Issues are Markdown records in `issues/items/<id>.md` (see `issues/README.md` for the
metadata schema, the archive and the local commands). Every implementation issue follows
this exact structure. It is the contract between the planning side (`/define-behavior`)
and the implementing side (the `implement-issue` skill and the code-review bot): the
issue body is the implementing agent's **only** source of truth, so anything the
implementer needs must be inside it.

The physical first-line requirement below refers to the **body after the frontmatter**.
Imported `#N` blockers resolve to `gh-N`; local bodies also use complete `gh-N` and
`sp-<UUIDv4>` identities.

## Why these rules exist

- **A dependency DAG, not a chain.** `Blocked by:` names a real dependency only: a
  capability another issue's Task delivers that this one needs, or an unavoidable
  shared-file overlap (see "Touches and conflict hotspots"). Never "the previous issue
  in the batch" by default. Issues that need nothing from each other and touch disjoint
  files can be implemented at the same time.
- **Fully self-contained.** The implementing agent reads the issue body and, for each
  issue named in its `Blocked by:` line, that issue's handover. Referencing an external
  specification is a defect: specs drift, issues are the source of truth. An issue may
  reference **other issues** only.
- **Machine-parseable blocking.** The parser reads the first line of the body as the
  blocker list. A missing or malformed line breaks ordering.

## Title

```
[<batch-slug> NN/MM] Imperative summary in English
```

- `batch-slug` is a short kebab-case identifier of the batch (e.g. `inbox-v2`).
- `NN/MM` is the issue's position in the batch's topological creation order, zero-padded
  (`03/07`). It is not an execution-order promise.

## Body sections (in this order)

### 1. Blocked-by line (mandatory, first line of the body)

```
**Blocked by:** #24, #26
```

or, for an issue with no dependency:

```
**Blocked by:** none
```

- List every issue whose delivered capability this Task needs, plus any real cross-batch
  dependency, comma-separated (`#123`, `gh-123` or `sp-<UUIDv4>`). Do not add the
  previous issue in the batch by default.
- The one case that blocks a same-batch issue without a capability dependency is an
  unavoidable shared-file overlap: block the later-numbered issue on the earlier one.
- Epics cannot be blockers.

Issues created before this convention may carry `**Model tier:**` and `Model tier
rationale:` lines. They are ignored; new issues do not write them.

### 2. `## Context`

Why this issue exists, what earlier issues it builds on, what later issues build on it.
References to other issues only.

### 3. `## Task`

The exact deliverables. This is the law for the implementing agent: everything listed
here must be delivered, nothing beyond it may be built. Concrete names (endpoints,
tables, keys, view types) belong here, written out. Canonical stored keys are English
camelCase, view types kebab-case, user-facing labels via i18n.

**One issue implements exactly one mechanism.** A bundled issue makes one PR carry every
bundled mechanism's review surface, so a finding on any one blocks the whole PR and the
fix loop repeats for all of them. Several bullets are fine when they are steps of the same
mechanism (the schema change, the endpoint that uses it, the client call that hits it).
They are not fine when they enumerate separable mechanisms that need not each other's code
to exist or be tested. Mechanical test: could a reviewer approve the first bullet without
having read the third? If yes, split the issue.

**CI and branch protection.** A Task that changes `.github/workflows/` or branch
protection (an admin-only action) says so explicitly.

### 4. `## Touches`

```
### Touches
- backend/packages/data/src/mail/mailModuleManifest.ts
- backend/packages/data/src/index.ts (new manifest export line)
```

Every file this issue's Task creates or modifies, one per line, or a narrow area within a
file where that is more precise. It lets decomposition (`/define-behavior` Phase 4) and the
Phase 5 audit catch two concurrently eligible issues that would collide on the same file. A
file the issue creates counts too.

### 5. `## Scope`

```
### In scope
### Out of scope
```

Out of scope lists what is deliberately deferred and which issue (if known) picks it up.
The code-review bot treats implementing an out-of-scope item as a finding.

### 6. `## Acceptance criteria`

Observable, testable behaviors: "when X happens, Y is observable". The implementing
agent's self-check and tests are written against these.

## Touches and conflict hotspots

Decomposition checks that no two issues eligible at the same time (neither transitively
`Blocked by:` the other) declare overlapping `## Touches`. When they do, either add a real
`Blocked by:` edge or extract the shared change into its own earlier issue that both
depend on.

Known hotspots:

- **The baseline schema** (`backend/packages/data/src/db/migrations/0001_baseline.sql`) is
  frozen, as is the data the seed and the module manifests store. An issue that needs a change of either records the
  owner's consent.
- **Module manifests and registries**
  (`backend/packages/module-registry/src/{manifest,registry,catalog}.ts` and each module's
  `*ModuleManifest.ts`). One issue owns one manifest file's edit for a batch.
- **Barrel `index.ts` files** (e.g. `backend/packages/data/src/index.ts`). Declare the
  barrel file in `## Touches`; when two concurrently eligible issues both add an export,
  block the later on the earlier.
- **i18n message catalogs** (`web/src/i18n/messages.ts`). Declare them whenever the Task
  adds or changes a user-facing string.

A hotspot file in two issues' `## Touches` is a defect only when the two could be eligible
at the same time. An issue and its own `Blocked by:` dependency touching the same file is
normal.

## Epic issue (one per batch)

```
Title: [<batch-slug>] <Batch name> — epic
```

Body: the user-approved behavior specification and a `## Decisions` section recording the
load-bearing Q&A from the specification interview (question, adopted answer, reason). The
body does not list the batch's issues; children are derived from their `parent` field. An
epic is never labelled `spec:approved`, does not appear in any `Blocked by:` line and is
closed by hand once all its children are closed (`node .github/scripts/issues.mjs archive`
then moves it to the archive).

## Labels

| Label | Set by | Meaning |
|---|---|---|
| `spec:proposed` | `issues.mjs create`, `/define-behavior`, follow-up drafts | Awaiting approval |
| `spec:approved` | `/define-behavior` Phase 5 or a human, via `issues.mjs approve` | The specification passed the audit; the approval hash covers title, kind, parent and body |

Changing an approved specification needs a new approval. Closing is done by
`issues.mjs complete` (implemented work) or by editing the record.

## Hand-over context

An issue's `Blocked by:` line names local records. Read each dependency's handover with
`node .github/scripts/issues.mjs handover <id>` (it lives in `issues/handovers/` or, for an
archived issue, `issues/archive/handovers/`). A new implementation branch carries its own
handover and completion record together, so dependent work sees them after merge. Missing
local context blocks implementation; do not query GitHub Issues to fill it.
