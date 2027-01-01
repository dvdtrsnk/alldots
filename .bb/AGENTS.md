# Alldots — how work is done here

Alldots is a personal life-organization system: a Postgres data layer behind a
generic choke-point API, Yjs CRDT blocks/canvas, an IMAP inbox pipeline, and an
agent runtime. `backend/` is a pnpm workspace (`packages/`, `services/`),
`web/` is React + TypeScript on Vite, and `mobile/` holds the native apps
(placeholder screens for now): Kotlin Multiplatform in `mobile/shared/` owns
everything from the screen ViewModels down, `mobile/android/` renders them with
Jetpack Compose, and `mobile/apple/` holds the SwiftUI app for iPhone and iPad and the native Mac app,
two targets over shared core modules (`mobile/docs/architecture.md`).

## The issue is the law

Issues are Markdown records in the repository, not GitHub issues. Read one with
`node .github/scripts/issues.mjs show <id>` and its dependencies' handovers with
`issues.mjs handover <id>`; never read GitHub Issues. See `issues/README.md`.

Work arrives as a fully self-contained repository issue. Implement exactly its
`## Task` — nothing from `### Out of scope`, even when it looks trivial or
you are already in the file. Its `## Acceptance criteria` is the list your
tests are written against. Speculative generality is treated as a defect here,
not a virtue.

If the Task changes an architectural rule, update the relevant
`docs/architecture/` document in place in the same pull request. A local
pattern (one module, one operation, one lock order) is not an architectural
decision and needs no document. Load `adr-conventions` for the details.

## Before you design anything

- **`docs/architecture/`** — the current backend and cross-cutting rules
  (index: `docs/architecture/README.md`). Read the document for the area you
  touch before designing.
- **`docs/adr/`** — the mobile and web decision records. List a platform's
  with `node .github/scripts/adr.mjs --platform <platform>` (`mobile`,
  `shared`, `android`, `apple`, `ios`, `macos`, `web`, `backend`).
- **`review-rules/`** of every platform you touch (`backend/`, `web/`,
  `mobile/`, `mobile/android/`, `mobile/apple/`, and the repository root) —
  these are the rules the review bot enforces on your pull request, so reading
  them first is strictly cheaper than being told. A file belongs to the platform
  whose directory is the longest prefix of its path: `mobile/android/` and
  `mobile/apple/` review their apps, and `mobile/` reviews everything else under
  it — the shared Kotlin layer, the Gradle build, `mobile/scripts/` and
  `mobile/docs/`.
  Changes to `.github/workflows/` and `.github/scripts/` are reviewed by the
  repository-root platform,
  and changes to a `review-rules/` directory by the platform that owns it.
- **The skills below** — the conventions in the form you need while writing.

## Skills — load the one matching what you are about to write

| Skill | Load it when |
|---|---|
| `implement-issue` | starting any issue — the execution contract |
| `adr-conventions` | changing an architectural rule (`docs/architecture/`), or adding or superseding a mobile/web ADR |
| `state-writes` | creating, updating or deleting persisted state — items, relations, blocks, rows in any table, or a `NOTIFY` that follows one |
| `db-migrations` | any wish to change the schema, a constraint, an index, the seed or stored data: they are frozen |
| `canonical-keys` | a stored key, option value, view type, or any string a user will see |
| `brand` | the logo, app icon, name or brand colors, any public or marketing material, or the launch animation (manual: `assets/brand/README.md`) |
| `ai-gateway` | any model call, provider SDK, or provider credential |
| `io-hardening` | a new HTTP route, handler, WebSocket upgrade, `LISTEN` consumer, pooled-connection consumer, or any network call |
| `error-handling` | a `catch`, an error mapping, a rollback path, or any decision about what happens on failure |
| `testing` | writing or changing any test, or claiming a change is covered |
| `fix-review-findings` | addressing review-bot findings on a pull request |
| `preview` | the user wants to try the branch on the phone or in the simulator: the thread's backend on the Mac mini and a RoamRun build |
| `ship-app` | the user asks to send the iOS or Mac app to TestFlight, or for a dev build of either |
| `finish` | landing a finished branch: pull request, checks, review, merge |
| `shared-viewmodel` | creating or changing a shared screen ViewModel, its state, actions or effects, or the code that hosts one on Android (`koinViewModel`, `CollectEffects`) or Apple (a CoreKit bridge, `SharedViewModelLease`, `@StateObject`) |
| `kmp-shared` | anything under `mobile/shared/`, or what the `SharedSDK` framework exports to Swift |
| `android-compose` | a composable, string resource, test tag or Android module build file under `mobile/android/` |
| `apple-swiftui` | Swift, a Tuist manifest, a String Catalog or a SwiftLint rule under `mobile/apple/`, including any `#if os(...)` |
| `mobile-navigation` | a route, router method, tab, sheet, back behavior or navigation command, on either mobile platform |
| `mobile-feature-create` | adding a screen, feature module, tab or destination under `mobile/`, or moving or restructuring an existing screen |
| `mobile-verify` | running or claiming any build, test or lint under `mobile/`, and before a pull request that touches it |

## What the review actually reports

These shapes account for most findings agents later agreed with and fixed:

- **A test that cannot fail.** Only the refused side of a permission tested;
  an existing test that now passes because of the new guard rather than the
  path it is named for; a harness other than the one the issue named; an
  isolation test on the superuser pool, which bypasses row-level security.
  (`testing`)
- **Code that contradicts `docs/architecture/`** without the document being
  updated in the same pull request — a new writer for another owner's data, a
  write outside the choke point, a side effect before the commit.
  (`adr-conventions`)
- **A comment the code does not make true.** A comment describing the intended
  condition, "serialized" where only atomicity holds, a path that does not
  exist. (`implement-issue` §4)
- **A pre-check that ran outside the write's own transaction**, or inside it
  without a row lock. A lookup confirms a row is there or a lock is free, then
  the write acts on it. A concurrent write in the gap makes the lookup stale,
  and nothing catches the write silently no-op'ing or racing another writer
  for the same row. (`state-writes`)
- **Something folded in that the issue did not ask for.** A flake or bug fixed
  along the way, or a review fix against the issue's Task or Out of scope.
  (`implement-issue` §3, `fix-review-findings`)
- **Rule 6 below, in its usual disguises.** A plain `string` cast to a narrow
  union (`as PropertyType`) instead of checked, a `pg` row read without a type
  argument, `res.json() as X`, `JSON.parse(payload) as Frame` on a `NOTIFY` or
  socket message, a caught error cast instead of narrowed with `instanceof`.
  (`state-writes`)

Resource leaks on the failure path (`io-hardening`) and swallowed or masked
errors (`error-handling`) follow.

## What this repository is strict about

1. Every write to item/database state goes through the generic choke-point API;
   `state-writes` §1 names the only exceptions.
2. One owner, one writer — per the module contract's ownership model.
3. Production has held the owner's real data since 2026-12-28.
   `0001_baseline.sql` (comments included) and the data the seed and the
   module manifests store are frozen: no change alters them. When an issue cannot do without a change of
   the schema or of stored data, stop and ask the owner first
   (`docs/architecture/migrations-and-seeding.md`). Never run
   `alldots-deploy prod reset-database`: it destroys the data. Production is
   released (a `vX.Y.Z` tag, a production TestFlight upload) only on the
   owner's explicit instruction; trials belong on dev or a preview.
4. Every AI/provider call goes through `alldots-ai-gateway`.
5. Canonical stored keys are English camelCase (view types kebab-case); labels
   resolve through i18n and are never hardcoded.
6. Nothing crossing a boundary stays `any` or an unchecked `as` — type it or
   validate it at the edge, then trust it inside. The list of boundaries is
   open, not the examples: a DB row, a JSONB column, an API payload, a model's
   tool-call arguments, a `NOTIFY` payload you `JSON.parse`, a frame off a
   socket. If the value did not come from this codebase's own types, it is a
   boundary. Tests are no exception: test code is copied into production code,
   so it is typed the same way.
7. Agent-originated changes are proposals that go through approval/`confirm`,
   never direct writes.
8. Each user's data and agents live in that user's own tenant; nothing may let
   one user see, infer or be notified about another's. Isolation is enforced by
   row-level security plus an explicit tenant scope, and fails closed. Load
   `db-migrations`, `state-writes` and `io-hardening` for the rules
   (`docs/architecture/tenancy-and-security.md`).

## Comments and defensive code

- A comment describes current behavior or a non-obvious reason. Never an issue
  number, a changelog narration ("now", "previously", "after the cutover") or
  an ADR/architecture citation for ordinary code. A self-explanatory function
  gets no docstring.
- Validate at the boundary, trust inside. No "cannot happen" throw or guard
  for a state the types or the database already exclude.

## Tests

`backend/` has three tiers, selected by filename, and a file belongs to exactly
one:

- `*.unit.test.ts` — must not import anything that touches Postgres.
- `*.test.ts` — integration tier; runs against a real ephemeral Postgres that
  `globalSetup` provisions for the whole run.
- `*.e2e.test.ts` — end-to-end tier.

`web/` runs `*.test.ts(x)` with Vitest. `mobile/` tests sit next to their code:

- Kotlin `commonTest` in the `mobile/shared/` modules — runs on the JVM
  (`sharedJvmTest`), natively on macOS (`sharedAppleTest`) and on an iOS
  simulator you reserved (`sharedAppleTest -Pmobile.iosSimulatorId=<UDID>`).
- Android JVM unit tests in `src/test/` of the `mobile/android/` modules
  (`androidUnitTest`), and instrumented Compose tests in
  `mobile/android/app/src/androidTest/` (`connectedDebugAndroidTest`, on an
  emulator you reserved).
- Swift XCTest bundles (`CoreKitTests`, `<Name>FeatureTests` such as
  `JournalFeatureTests`, `AlldotsTests`, each from its target's `Tests/`), all
  hosted in the app and run by the `Alldots` scheme on a reserved iOS simulator; those
  of the Mac app (`Modules/Mac/*`, `AlldotsMacTests`) run on the Mac with
  `mobile/scripts/mac-tests`, as `CoreKitTests`, `DesignSystemTests` and `ItemMovesTests` also do;
  `NoteEditorTests` run only on the simulator. `CoreKitTests` drive the real Kotlin ViewModels and check
  every mapping branch of the bridges with Kotlin values; the feature tests
  use `ScriptedScreenModel`; `AlldotsTests` show the real `AppScene` in a
  window and drive its NavigatorUI stacks.
- The XCUITest bundle `AlldotsUITests` (`mobile/apple/Projects/App/UITests/`),
  run by its own `AlldotsUITests` scheme on a reserved iOS simulator only,
  walks the app's flows by the same identifiers as Android's `SmokeFlowTest`.

Write the test list from the issue's Acceptance criteria and the behaviors a
caller can reach, including reachable failure paths (no user, provider
refused). Do not add a test just because a branch exists, and none for a
defensive branch the types exclude. Prefer table-driven tests and shared
fixtures. Load the `testing` skill (policy: `docs/architecture/testing.md`).

## Before you open a pull request

**The backend and web pipelines run in CI, not on your machine.** CI runs their
`verify` (lint, format, build and all test tiers) in parallel jobs, only for the
areas the change touches; no CI job runs the mobile pipeline. Running the same pipeline locally first costs minutes
and tells you nothing CI will not. Locally, run only what proves the code you
wrote:

- `pnpm run lint` and `pnpm run format:check` in each of `backend/` and `web/`
  your diff changes;
- the test files that cover the code you changed, with the config of their tier
  (`npx vitest run --config vitest.unit.config.ts <files>` for `*.unit.test.ts`,
  `vitest.e2e.config.ts` for `*.e2e.test.ts`, `vitest.integration.config.ts` for
  every other `*.test.ts` in `backend/`; `npx vitest run <files>` in `web/`). A
  source change with no test file run is not checked;
- for a change under `mobile/`, `mobile/scripts/check-changed.mjs` once before
  the pull request, on the Mac mini with devices reserved through
  `bb device-lab` (`mobile-verify` skill; release them afterwards). It runs only
  what the changed modules need, and the whole pipeline only when the build
  itself changed. It is the only mobile check a pull request gets: put each
  command's PASS, FAIL or NOT RUN in the pull request body. Do not repeat the
  run after a merge of `develop` or a review fix unless the fix touched mobile.

After committing, ask which areas yours touches (the comparison is between
commits, so uncommitted work is not part of it):

```
node .github/scripts/changed-areas.mjs --base origin/develop --json
```

Then read your own diff as a strict reviewer applying the `review-rules/` of
every platform you touched, and sweep it for debug prints, commented-out code
and files unrelated to this issue. A comment that is not true of the code is a
defect — make it true or delete it.

Other agents run pipelines on this host at the same time, so every process you
did not start belongs to someone else:

- Never select processes by name or pattern — no `pkill`, `killall`,
  `pgrep … | xargs kill` or `kill $(pgrep …)`.
- Wait on or kill only a PID you started yourself (capture `$!`) or a process
  group you own.
- Write scratch logs to a unique path (`mktemp`, or inside your own worktree),
  never a fixed `/tmp/<name>.log`.

## Phases of the work

The work on a branch is in one of three phases. **Unless the user says otherwise the phase is 1**; a phase above 1
starts only because the user asked for it, and the user may go back from 2 to 1 and forth as often as they like.

1. **Development and bug fixes.** Implement and fix under the rules of this file. Nothing here is specific to a phase.
2. **Preview.** The user asked to try the work on the phone or in the simulator. Load the `preview` skill: it starts
   the thread's own backend and database on the Mac mini and publishes a RoamRun build that talks to it. A preview
   changes no repository state and is no step towards landing.
3. **Finish.** The user said the work is done. Load the `finish` skill. It leaves the preview running; the Mini retires
   it six hours after the thread is archived. Never start phase 3 on your own, and never merge without it.

**RoamRun carries only the dev variant** (`app.alldots.dev`, "Alldots Dev"): never build, publish or install the
production `app.alldots` over RoamRun, whichever script or command does it, because a production build would replace
the owner's TestFlight app and take over its real data (`docs/adr/2026-12-30-mobile-roamrun-carries-only-the-dev-variant.md`).
A Mac build you hand to the user to try is the dev variant too (`TUIST_ALLDOTS_VARIANT=dev`). The production apps reach
devices only through TestFlight.

Phase 2 builds what is committed, so commit before it. A preview is a way to look at the branch, not evidence for the
pull request: the checks of "Before you open a pull request" still apply.

## Landing a change

Load the `finish` skill: it rebases the branch onto `develop` before the first
push, opens the pull request, follows CI and the review bot and merges. It is the
only landing procedure; there is no automated dispatcher.

## Review findings

Load the `fix-review-findings` skill before changing code in response to a
review. It is the single place that says which findings block, which to fix and
how to answer a wrong one. The owner can pause the bot in
`.github/review-policy.json`; see `docs/operations/required-checks.md`.

## Language

Everything written into the repository or posted to GitHub is English. Only
direct conversation with the user follows the user's own language.
