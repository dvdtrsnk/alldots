# Repository issues

Issues are Markdown records with stable identities and a small YAML metadata header.
`issues/migration/state.json` records the cutover from GitHub Issues: the repository is
the authority, GitHub hosts only pull requests, reviews and CI. Read issues and
dependency handovers locally; never fall back to GitHub issue reads.

## Layout

| Path | Holds |
|---|---|
| `items/<id>.md` | **Open** issues only (the active set) |
| `handovers/<id>.md`, `decisions/`, `history/<id>/` | Companions of the open issues |
| `archive/items/<id>.md` | Closed issues, unchanged |
| `archive/handovers/`, `archive/decisions/` | Companions of the closed issues |
| `archive/history/<id>/` | The imported GitHub history (`source.json`, `events.json`, comments) of the closed issues |
| `archive/batches/backend/` | The finished backend delivery program (controller rules, manifest, acceptance snapshots) |
| `archive/audits/`, `archive/migration/` | The design-artifact audit and the GitHub import manifest, verification report and export format |
| `templates/` | `implementation.md` and `epic.md` |

`node .github/scripts/issues.mjs archive` puts every issue where its state says: closed
issues and their companions move to `archive/`, a reopened one comes back. Run it after
closing issues. Commands read the archive on demand, so `show` and `handover` work for a
closed issue and an open issue's blockers resolve into the archive; `list` and `validate`
walk the active set only.

## Commands

Run from the repository root with Node 22 or later; no install is needed:

```sh
node .github/scripts/issues.mjs list [--all]
node .github/scripts/issues.mjs show gh-2035
node .github/scripts/issues.mjs handover gh-2035
node .github/scripts/issues.mjs ready
node .github/scripts/issues.mjs validate
node .github/scripts/issues.mjs create 'Implement the operation' /path/to/body.md
node .github/scripts/issues.mjs create 'Batch — epic' issues/templates/epic.md --kind epic
node .github/scripts/issues.mjs archive
```

`show` includes the exact file SHA-256. Mutations require that hash, so a stale caller
cannot overwrite a newer CLI update:

```sh
node .github/scripts/issues.mjs approve <id> <expected-file-sha256> <actor>
node .github/scripts/issues.mjs reopen <id> <expected-file-sha256>
```

Creation produces an unapproved proposal. Approval requires the owner's authorization, or
a decision agent acting under the delegation in the Autonomy section below. Actor metadata
is an audit annotation in a Git-reviewed file, not independent authentication.

`ready` is a local eligibility calculation: open, approved implementation issues whose
specification is valid and current and whose blockers are completed and have a handover.
It makes no network calls and claims no work. `validate` reports specification
diagnostics for the active issues and fails on any.

## Record format

See [`schema.json`](schema.json) for metadata. Each frontmatter field has one
physical line, with its value encoded as JSON (a subset of YAML). Use quoted
strings, `null`, JSON arrays and JSON objects; do not use YAML aliases,
multiline values, comments or implicit types. The record envelope uses LF;
the body is preserved byte-for-byte, including any CRLFs it already contains.

`schemaVersion`, `id`, `title`, `kind`, `state`, `stateReason`, `labels`, `parent`,
`assignees`, `milestone`, `createdAt`, `updatedAt`, `closedAt`, `source`,
`approval` and `resolution` are required. The CLI serializes the complete header.

Imported identifiers are `gh-<GitHub number>`. New identifiers are `sp-<UUIDv4>`.
A record is not renamed; `archive` moves a closed one unchanged. A parent reference records
hierarchy; it is not a blocking dependency. Children are derived from parent
references, not maintained as a second list on an epic.

Implementation bodies follow [the canonical issue format](../.github/ISSUE_FORMAT.md).
`Blocked by` is the first line **of the body, after the closing frontmatter
delimiter**; its value is not duplicated in the frontmatter. Older records may
also carry `Model tier` lines, which are ignored. Keep the original sections, scope, rationale and acceptance
criteria. Use comma-separated `#123`, `gh-123` or `sp-<UUIDv4>` dependencies;
`none` means no dependency. Epics cannot be implementation blockers.

Approval hashes the title, kind, parent and body. Changing those requires a new
approval before implementation.

## Completion

An implementer completes an approved issue on its feature branch:

```sh
node .github/scripts/issues.mjs complete <id> <expected-file-sha256> <handover.md> <implementation-commit> [pr-number]
```

Commit the issue and handover with the implementation. The CLI checks that the commit is
an ancestor of `HEAD`; `resolution.commit` identifies the original implementation
proposal, because a merge commit cannot be known before review. The record becomes
canonical when the branch merges. PR descriptions begin with `Repository-Issue: <id>`;
CI's completion check (`issues/check-pr-completion.mjs`) verifies the completion against
the issue as it is on the PR base, which is the first parent of the merge commit CI checks
out, so the issue must still be in `items/` there.

The review bot reads the approved specification from the PR base Git blob, without
executing repository code.

CLI writers reserve `<directory>/.<id>.lock`. If a process crashes, inspect the owning
operation before removing its lock; never clear another agent's active lock.

## Autonomy

No issue waits for a person by default. When an open question blocks dispatch,
a decision agent decides it and the dispatch continues. The owner delegated
the following decisions on 2026-10-29:

1. Approval of an implementation proposal whose specification is sound against
   the integration tip.
2. A minimal correction of a specification defect (Task, Touches, Blocked-by,
   Acceptance criteria). The exact old and new lines are recorded.
3. A new ADR that supersedes or narrows an accepted decision. Accepted ADR
   bodies are never edited.
4. Resolution of an implementation refused as BLOCKED, followed by one retry of
   the implementation on the corrected specification.

A decision agent never implements the Task.

Not delegated: any assertion of a fact outside the repository, such as
production state, an external reviewer's identity or review, a third-party
account, or a human attestation. An issue that needs such a fact gets the
decision `PRECONDITION`. The fact is written into its decision record as a
deployment precondition, and the issue stops blocking the dispatch of its
dependants. No agent closes or attests such an issue.

Every decision writes `issues/decisions/<id>.md` (question, options considered,
decision, exact spec change, actor, model, date) and commits it together with
the change it made. Approvals made under this section use the actor
`claude-delegated-by-david`.
