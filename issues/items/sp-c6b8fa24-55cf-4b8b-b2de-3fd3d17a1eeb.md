---
schemaVersion: 1
id: "sp-c6b8fa24-55cf-4b8b-b2de-3fd3d17a1eeb"
title: "Note the requests of a test on one thread in Recorder"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: null
assignees: []
milestone: null
createdAt: "2027-01-01T11:58:47.308Z"
updatedAt: "2027-01-01T19:36:06.388Z"
closedAt: "2027-01-01T19:36:06.388Z"
source: null
approval: {"specSha256":"74ee61430125bf0c0167b94daba9461173cc0067fab1bb0c6ca96071b86ecf87","source":"repository","actor":"claude-delegated-by-david","at":"2027-01-01T11:58:47.774Z"}
resolution: {"pullRequests":[],"commit":"7e8480042fdd86c9ba4c70885955c1551acec179","at":"2027-01-01T19:36:06.388Z"}
---
**Blocked by:** none

## Context

A record outside the epics. `MergedTaskRepositoryTest` (`shared/data`) fell in the runs of three threads on 2027-01-01, each on a branch of `18f53356d` that does not change the test, `Recorder` or `MergedTaskRepository`, and passed when it was run again. One of the branches (sp-bd846911-231d-4694-80c9-e8e3f1e55aee) changes `AuthenticatedApi`, but only what happens after a `401`, which this test never gets. **Host:** Mac mini.

**What was seen.** In two of the runs the report is kept: three failures, in "the pages of every tenant are followed and each task has its tenant" (twice) and "an id in two tenants counts once as the shared one has it". All three are the same: `list()` expected an answer and got `RepositoryResult.Failure`.

**The cause**, read in the code and not reproduced on purpose. The helper `Recorder` (`CollectionTestSupport.kt`) notes every request in two plain lists, `requests` and `bodies`, in the handler of a `MockEngine` that has no dispatcher of its own, so Ktor runs the handlers on several threads. `MergedTaskRepository` asks every tenant side by side. The handler of this test counts the earlier requests in `recorder.requests` while another handler adds to it. Such a count, or the adding itself, can throw. `ApiClient.send` turns every exception but a cancellation into a failed request, and when that is a request of the personal tenant, the whole list fails. An entry can also be lost, or the body of one request be noted at the index of another (`bodyJson`).

**It is not the repository.** `MergedTaskRepository.readAll` changes its maps only after all answers of a round are there, in one coroutine, and `TenantReads` holds what it remembers in an `AtomicReference`. The coroutines of the app run on the one thread of `runTest` in this test; only the handlers of the engine run elsewhere.

Other tests of this module have met it before: they give the engine the dispatcher of the test, which has one thread, and `MergedCatalogRepositoryTest` says why in a comment. `Recorder` is used by some forty test files and was left out.

## Task

1. The `MockEngine` of `Recorder` gets a dispatcher that runs its handlers on one thread at a time, such as `Dispatchers.Default.limitedParallelism(1)`. A handler that suspends lets the next one run, and tests rely on that (`MergedHabitsRepositoryTest`, `TenantReadsTest`), so no lock is held around a handler. The dispatcher of a test's scheduler does not fit, since a `Recorder` is often made before the test runs.
2. `Recorder` reads the body of a request first and then adds the request and its body together, with nothing between the two that can suspend. So the same index names the same request in both lists.
3. The comment of `Recorder` says both.

## Touches

- `mobile/shared/data/src/commonTest/kotlin/cz/alldots/app/data/CollectionTestSupport.kt`
- `mobile/shared/data/src/commonTest/kotlin/cz/alldots/app/data/RecorderTest.kt` (new)

## Scope

### In scope

- What the Task lists.

### Out of scope

- The code of the app. `ApiClient` goes on turning an exception into a failed request.
- Other fakes of a server in these tests, `ScriptedTenants` among them, which notes requests the same way. None of them is known to have failed.
- A change of what `MergedTaskRepositoryTest` or another test checks, and running a failed test again by itself.

## Acceptance criteria

- `RecorderTest`: 200 requests with a body of their own each, sent side by side through `Recorder.api`, with a handler that counts the requests noted so far. Every one is answered, 200 are noted, and the body at each index is the one of the request at that index. The pull request says in how many of 20 runs it fails on the helper as it was; it has to be at least one.
- `MergedTaskRepositoryTest` passes in 50 runs one after another, and the tests of `shared/data` pass in one. Every counted run, those of `RecorderTest` too, really executes the tests (`./gradlew :shared:data:jvmTest --tests '…' --rerun --no-watch-fs`), as Gradle takes a repeated run from its cache otherwise.
- No file outside of *Touches* changes, except this record and its handover. The Kotlin lint passes. `sharedAppleTest` is stated as "NOT RUN (owner decision: Apple build-only)".

## Execution

- Model: `claude-opus-5-6`.
- Load `implement-issue` first, then `kmp-shared`, `testing` and `mobile-verify`.
- Run Gradle with `--no-watch-fs`: without it a run can use the old classes.
- Work in a worktree created from `origin/develop`, which has the shared spaces program since #2798. Land with the `finish` skill; the pull request targets `develop`.
- The tests of `shared/data` are also named by sp-bd846911-231d-4694-80c9-e8e3f1e55aee, sp-9058ef00-de36-4129-aecd-94008533ba15, sp-a88b11ee-d585-487f-a21d-8ca75c6a642a, sp-1dfdf4a2-65d6-4a73-8a22-7b65e4fb0ebc and sp-3eb14682-e4a5-40f6-a8dd-9ad705f8fdd1. None of them names these two files. That is an accepted exception to the rule on overlapping *Touches*.
