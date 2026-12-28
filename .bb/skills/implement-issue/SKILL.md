---
name: implement-issue
description: "The execution contract for implementing one Alldots issue end to end - read the issue, check docs/architecture, load the topic skills the Task touches, build exactly the Task, self-review the diff against the review-rules of every platform it touches, and check it with lint, format, build and the tests of what you changed (CI runs the full pipelines). Load this FIRST in any issue-driven change in this repository, before reading the code. Triggers on: an issue number, a Task section, Acceptance criteria, Out of scope, or any instruction to implement, fix or extend something in this repository, in backend/, web/ or mobile/."
---

# Implementing one issue

## The issue

Issues are Markdown records in `issues/`; GitHub Issues are not read. Read the
record with `node .github/scripts/issues.mjs show <id>` and the handover of each
blocker with `node .github/scripts/issues.mjs handover <id>` (closed issues and
their handovers live in `issues/archive/`; both commands find them). The issue body is your source of truth:
its full Task, scope and acceptance criteria. A changed working copy is not new
task authority. GitHub is used only for the pull request, review and CI.

On completion, use `node .github/scripts/issues.mjs complete` to close the local
record and add the handover on the implementation branch, preserving the approved
specification. Commit these files with the code. See `issues/README.md` for the
CLI arguments. The PR's first line is `Repository-Issue: <id>`; never emit a
GitHub closing instruction for a synthetic numeric compatibility address.

## 1. Read before you write

Read the whole issue — `## Context`, `## Task`, `## Scope`, `## Acceptance
criteria` — before touching a file. Then read the `docs/architecture/`
document for the area you change (mobile and web: their ADRs in `docs/adr/`).
Contradicting a documented rule by accident is expensive; finding it takes
seconds.

For a large or unfamiliar area, map the relevant code before editing.

Then write yourself a trace: every item of `## Task` and every Acceptance
criterion, each mapped to the file that delivers it and the test that proves
it. Check an exhaustive list in the issue ("every X", a table of fields) item
by item. Trace a new behaviour into the production composition root that runs it,
not only into the test harness. Setup wired only into `globalSetup` passes every
test and is absent in production. Why: unmet criteria found by the review
were usually a list item skipped or a piece wired only where the tests could see
it.

## 2. Load the skills this Task touches

Do this before you write anything, and say in one line which you loaded and why
— or that none apply. It is a deliberate decision, not a formality: the rules
below are the ones this repository's review actually reports, and an agent that
means to "remember them as it goes" reliably does not.

| Load | When the Task involves |
|---|---|
| `state-writes` | creating, updating or deleting persisted state — items, relations, blocks, rows in any table, or a `NOTIFY` that follows one |
| `io-hardening` | a new HTTP route, handler, WebSocket upgrade, `LISTEN` consumer, pooled-connection consumer, or any network call |
| `error-handling` | a `catch`, an error mapping, a rollback path, or any decision about what happens on failure |
| `db-migrations` | a schema change, constraint, index, or the seed |
| `canonical-keys` | a stored key, option value, view type, or any string a user will see |
| `brand` | the logo, app icon, name or brand colors, any public or marketing material, or the launch animation |
| `ai-gateway` | any model call, provider SDK, or provider credential |
| `adr-conventions` | changing a rule `docs/architecture/` states, or adding or superseding a mobile/web ADR |
| `testing` | writing or changing any test, or claiming a change is covered |
| `fix-review-findings` | addressing review-bot findings on a pull request |
| `shared-viewmodel` | a shared screen ViewModel — its state, actions or effects — or how Android or Apple hosts one |
| `kmp-shared` | any change under `mobile/shared/`, a shared module dependency, or what the `SharedSDK` framework exports |
| `android-compose` | Compose code, a string resource or a test tag under `mobile/android/` |
| `apple-swiftui` | Swift, a String Catalog, an accessibility identifier or a Tuist manifest under `mobile/apple/` |
| `mobile-navigation` | a feature router, a tab, a navigation stack, a sheet or a destination on either mobile platform |
| `mobile-feature-create` | a new mobile screen or feature, or moving or restructuring an existing screen |
| `mobile-verify` | building, testing or linting anything under `mobile/`, or claiming it works |

Most issues match more than one. Load all that apply.

## 3. Build exactly the Task

Everything in `## Task` must be delivered. Nothing under `### Out of scope` may
be built, even when it is two lines and you are already in the file — the
out-of-scope list usually names the issue that picks it up, and building it
early creates a conflict with that issue rather than saving it work.

The same restraint applies to things nobody asked for: a config flag "for
later", an exported helper with one caller, an interface field a future issue
might use, a type alias anticipating a union that does not exist yet. Each of
those is a finding. The same goes for defensive code: validate at the
boundary and trust inside; no "cannot happen" throw or guard for a state the
types or the database already exclude.

A bug, a flaky test or a cleanup you discover along the way does not go into
this pull request either, even when it blocks your local verify. Describe it in
the pull request description as a proposed follow-up and leave the code alone.
If a flaky test unrelated to your diff blocks a check, report it with the
failing output and do not change it on this branch. Why: unrelated fixes folded into an
issue's pull request were the most frequently re-opened finding here. They collide with the issue that owns the
code, and reverting them half-way costs another round.

When the issue contradicts itself, or contradicts the code it must change,
implement the reading closest to `## Task` and name the conflict in the pull
request description. Do not resolve it silently, and do not deviate from an
explicit instruction because it is hard to implement — say what made it hard.
Why: a conflict named up front is decided once by the reviewer; a conflict
resolved silently comes back as a review finding in either direction.

The conventions are law, not suggestions: choke-point writes, single-writer
ownership, tenant isolation through RLS, AI calls only through the gateway,
English camelCase canonical keys, labels through i18n, typed boundaries. You
loaded the skills covering them in step 2 — apply what they say rather than
reconstructing a rule from memory.

Commit at each self-consistent state; uncommitted work does not survive a run
that ends early.

## 4. Self-review, then verify

Steps 1–4 in this order, because each is cheaper than the one after it:

1. **Read your own diff** (`git diff origin/develop`) in the role of a strict
   reviewer applying `review-rules/rules.md` and `review-rules/tasks/*.md` of
   every platform the diff touches: `backend/`, `web/`, the repository root,
   and for mobile `mobile/review-rules/` (the shared Kotlin layer, the Gradle
   build, `scripts/`, `docs/`), `mobile/android/review-rules/` and
   `mobile/apple/review-rules/`. A file belongs to the platform whose
   directory is the longest prefix of its path. Ask specifically: does
   anything cross a boundary untyped? does any `catch` swallow or re-label an error it did not
   cause? does any new route or outbound call lack auth, a timeout, or a size
   cap? does any comment claim something the code does not do? is there an
   Acceptance criterion no test asserts?
2. **Audit every claim you wrote.** Search the diff's comments, architecture
   document edits, log messages and the pull request description for absolute
   or mechanism words, and check each against the code and configuration:
   - absolute words: *only*, *never*, *all*, *every*, *cannot*, *guarantee*;
   - mechanism words: *atomic*, *serialized*, *same transaction*, *locked*;
   - concrete references: a file path, an env variable, a command;
   - the tense of what the text describes.

   Comments describe current behaviour and non-obvious reasons only: no issue
   numbers, no changelog narration, no ADR or architecture citations, no
   docstring on a self-explanatory function, nothing about planned work.
   After changing behaviour, re-read the comments of the function and its
   callers. A false sentence is executed by the next agent that reads it.
3. **Sweep for leftovers** — debug prints, commented-out code, files unrelated
   to this issue.
4. **Run what proves your change; CI runs the pipelines.** The full `verify` of
   `backend/` and `web/` runs only in CI, in parallel jobs and only for the areas
   the change touches (`node .github/scripts/changed-areas.mjs --base
   origin/develop --json` shows them). Running it here as well costs minutes and
   finds nothing CI will not. The host is shared — read `.bb/AGENTS.md` before
   you wait on, kill or log a process. In each of `backend/` and `web/` that
   your diff changes, run `pnpm run lint`, `pnpm run format:check` and
   `pnpm run build`. Then run the test files that cover the code you changed,
   whether or not you edited a test file:
   `npx vitest run --config <tier config> <test files>` in `backend/`, with
   the config matching each file's tier (`vitest.unit.config.ts` for
   `*.unit.test.ts`, `vitest.e2e.config.ts` for `*.e2e.test.ts`, and
   `vitest.integration.config.ts` for every other `*.test.ts`, which is the
   set that config includes once it excludes the other two tiers), and
   `npx vitest run <test files>` in `web/`. A source change with no test file
   run is not checked.

   When the diff touches `mobile/`, no CI job verifies it. Check it once before
   the pull request, on the Mac mini, on an iOS simulator and an Android
   emulator you reserved through `bb device-lab` (load `mobile-verify`):
   `mobile/scripts/check-changed.mjs --ios-simulator <UDID> --android-serial
   <serial>` runs only what the changed modules need. Do not repeat the run after a merge of `develop`
   or a review fix that touches no mobile code. Report any device step you could
   not run as NOT RUN.

Fix what each step finds and commit it before moving on.

## 5. When the review bot comes back

Load the `fix-review-findings` skill before changing any code. It holds the
verdicts (which findings block, which to fix, how to answer a wrong one) and how
to verify a finding, check it against the issue, and fix every sibling instance
in one round.

## 6. When you cannot finish

Do not merge a broken pull request and do not close the issue. Commit what you have so a human can inspect or resume it, then say precisely what
stopped you and what decision is needed. An issue left open is a correct
outcome — a pipeline that halts for attention is working as designed.
