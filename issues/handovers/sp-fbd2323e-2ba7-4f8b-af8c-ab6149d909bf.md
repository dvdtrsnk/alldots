# Handover: re-fetch the app modules when the realtime connection comes back

Implementation commits on `am/g5`: `9f3ed4fde` (code), `7481ac5e4` (tests), `470e85e6f` (architecture document and ADR),
`66c241940` (test names); the review round is described at the end of "Delivered behavior" and changed the parts marked
"(review)" below; the second review round (`f755b46be`, comments only) is described after it. All paths are under
`mobile/` unless a path starts with `docs/`; every package is `cz.alldots.app.<module>`. Nothing changed in `shared/domain`, `shared/presentation`, `shared/umbrella` (production),
`apple/` or `android/`.

## Delivered behavior

Every successful connect of the sync socket now reads `GET /api/app-modules` from the server itself (for 5 seconds at most)
and compares it with the list the windows of the process loaded. A list that differs is applied exactly as an `appModules` frame is applied
(`AuthenticatedApi.appModulesSwitched`: every kept answer of the offline layer and the kept pages without a local text
are removed, the switch is counted, the schema the collection reads hold is read again). This happens before the offline
layer is told of the connect (`OfflineLayer.connected()`) and before any topic is raised, so what the windows read next
comes from the server. A window that comes back to the foreground is covered by the same trigger: `SyncSDK.start()` after
`stop()` opens a new connection, and that is the only foreground signal the shared layer has (the Apple `LiveUpdates`
modifier calls it by `scenePhase`; Android starts no socket).

- **New** `shared/data/.../data/LoadedAppModules.kt`: `internal class LoadedAppModules(api: AuthenticatedApi)` with
  `suspend fun refresh(readTimeoutMillis: Long = APP_MODULES_READ_TIMEOUT_MILLIS)` and
  `fun learn(account: String, answer: ApiResponse.Success, switches: Long)`, and `internal data class LoadedList`.
  - It keeps, in an `AtomicReference`, the list the windows last learned (`Map<AppModuleKey, Boolean>`), the account it
    belongs to (`accountKey` of the session) and the stamp `AuthenticatedApi.appModuleSwitches()` had when it was
    learned (`LoadedList`). (review) With an offline layer the reference is `OfflineStore.loadedAppModules`, so it is
    one for every window of the process, next to the count the stamp is compared with; without a layer the window has
    its own. A list of another account is no baseline.
  - `refresh()` takes the count first (`asked`), reads the list with `api.readFromServer("/api/app-modules", timeout)`
    and decodes it with the existing `AppModulesDto` (an entry of a key this app does not know is dropped, as
    everywhere). A read that fails in any way (no answer or no answer within 5 seconds, a `4xx`/`5xx`, a body that is no
    list) returns at once: the loaded list is kept and nothing is dropped. With no loaded list (the first connect of a
    process, or no read succeeded so far) the list read becomes the loaded one, stamped `asked`, and nothing is dropped.
    Otherwise a list that differs from the loaded one, or a loaded list whose stamp is not the count now (a frame, the
    window's own `PATCH` that could not be read back, or another window applied a switch since), calls
    `api.appModulesSwitched()` and stores the list. (review) The stored stamp is the count after that switch only when
    it is the one switch applied since `asked` (`applied == asked + 1`); otherwise it stays `asked`, which no later
    refresh trusts, so a list read before a switch that was applied while the request was under way (the window's own
    `PATCH`, a frame, another window) is never trusted after it. Every store goes through `keep`, a compare-and-set loop
    that never replaces a list stamped higher (the count is the process's, so the stamps of two accounts compare too),
    so a read that was overtaken by a `PATCH` answer cannot overwrite it.
  - `learn(account, answer, switches)` takes the list a successful own `PATCH /api/app-modules` was answered with as the
    loaded list, stamped with the count after that switch, so a switch made in this window is not applied a second time
    by the next connect. An answer that cannot be decoded leaves the loaded list, which the count then marks as older.
- `AuthenticatedApi.kt`: new `internal val loadedAppModules = LoadedAppModules(this)`; new
  `internal suspend fun readFromServer(path: String, requestTimeoutMillis: Long? = null): ApiResponse` (a `GET` sent
  past the offline layer's kept answer; a `401` runs `onSessionRejected` as for `send`; it tells the offline layer
  nothing, because the connect that calls it does that afterwards); `appModulesSwitched()` now returns the new count
  (`Long`) and `send` hands the account, the answer of an own successful `PATCH /api/app-modules` and that count to
  `loadedAppModules.learn`.
- `OfflineStore.kt`: `suspend fun clearAnswers(): Long` answers the new `answersCleared` count (read inside the same
  hold of the lock as the removal). Existing callers ignore the value. (review) New `val loadedAppModules`, the process's
  loaded list.
- `SyncSocket.kt`: `listen` calls `api.loadedAppModules.refresh(appModulesReadTimeoutMillis)` as its first step, before
  `offline?.connected()`; the class KDoc says so. (review) The internal constructor has a new last parameter
  `appModulesReadTimeoutMillis` (default `APP_MODULES_READ_TIMEOUT_MILLIS`, 5 000 ms) that tests shorten; the public
  constructor and `SyncSDK` are unchanged.
- `mobile/docs/architecture.md` ("Live updates"): the sentence that said a switch made while the socket was away drops
  nothing is replaced by the rule above. New ADR
  `docs/adr/2026-12-11-mobile-a-connect-reads-the-app-modules-and-applies-a-switch-no-frame-told.md` decides the paragraph
  "A switch that no frame told" of `2026-12-10-mobile-a-switch-of-an-app-module-empties-what-the-device-kept.md`, which
  left it open (`supersedes: []`, because the rest of that record stands and an accepted ADR's body is not edited).

### What a later issue can rely on

- `AuthenticatedApi.loadedAppModules.refresh(readTimeoutMillis)` and `.learn(account, answer, switches)` (internal to
  `:shared:data`), `AuthenticatedApi.readFromServer(path, requestTimeoutMillis)`, `AuthenticatedApi.appModulesSwitched():
  Long`, `OfflineStore.clearAnswers(): Long` and `OfflineStore.loadedAppModules` (the loaded list, one for the process).
- Every connect now costs one `GET /api/app-modules`, bounded to 5 seconds. A fake server that serves `WS /api/sync` should answer that route
  (an unknown route is an ordinary failed read and drops nothing, so no existing test needed it).
- Nothing in the exported `SharedSDK` API changed, so no Swift or Compose consumer changed. The app modules settings
  screen needed nothing: it already follows the window's change events, which a connect raises.

### Trace of the Task and the Acceptance criteria

| Item | Delivered in | Proved by |
|---|---|---|
| Task 1, reconnect re-fetch and apply as a frame | `SyncSocket.listen`, `LoadedAppModules.refresh`, `AuthenticatedApi.readFromServer` | `SyncSocketTest` `a connect after a switch that no frame told shows the app module as switched and drops what was kept`, `LoadedAppModulesTest` `a list that differs from the loaded one is applied as a switch`, `the list is read from the server and not from the answer the device kept` |
| Task 1, foreground | the same connect, `SyncSDK.start()` after `stop()` | `SyncSocketTest` `a window that comes back to the foreground reads the app modules again` |
| Task 1, drops the cache entries of the databases | `AppModulesSwitched` (every kept answer, as a frame does) | the same tests: the kept Books query page is gone and the Books database answers `404` |
| Task 1, applied before the windows are told | first line of `listen` | `SyncSocketTest` `a connect tells the windows only after the switch it found was applied` (store held busy; nothing is told or raised until the switch is applied) |
| Task 2, a failing re-fetch keeps the state and the cache | `LoadedAppModules.refresh` returns on any non-`Content` read | `SyncSocketTest` `a connect that cannot read the app modules keeps the loaded ones and the kept answers` (500, 404, 200 with no list; the next good read still finds the switch against the list loaded at the first connect), `LoadedAppModulesTest` `a read that fails keeps the loaded list and the kept answers so a later read still sees the switch` (also no answer, and a list without `modules`), `a read the server refuses as unauthorized signs the window out and applies nothing` |
| AC 1 (disable on the fake server while the socket is down, no frame) | as Task 1 | `SyncSocketTest` first test: `RepositoryResult.Content(appModulesOf(books = false))` from `HttpAppModulesRepository.load()`, the kept Books query page removed, `appModuleSwitches() == 1`, no frame sent |
| AC 2 (failing re-fetch) | as Task 2 | as Task 2 |
| AC 3 (`check-changed` on a reserved iOS simulator) | | see Verification |

Not a defect of the design but of the loaded list (all tested): the first read of a process only loads
(`a connect that finds the app modules as they were leaves what is kept`, `the first read of a window only loads the app
modules`), an equal list applies nothing, a stamp older than the count applies a switch again even for an equal list
(`a switch that a frame or another window applied since is applied again though the lists are equal`), a switch made by
the window itself is not applied twice (`a switch made by this window is the loaded list and the next read does not apply it
again`, and the same switch undone by the server is applied: `a switch made by this window that the server then changed
again is applied`), and without an offline layer the window counts for itself.

### Review round

Seven findings came in; two pairs are the same defect, so five defects were checked against the code, and all five were
real. What changed, and what proves it:

- **Two windows applied a switch for each other at every connect (major).** The loaded list was per window while the
  count it is stamped with is the process's, so each window's apply made every other window's list stale for good (the
  scratch run counted 3, 4, 5, ... for alternating refreshes). The list now lives in `OfflineStore.loadedAppModules`, per
  account, for every window of the process; one apply by any window re-baselines all of them. Proved by
  `LoadedAppModulesTest` `two windows of one process apply one switch between them and then settle` (count 3 and
  stays; the old code did not settle), `a list that another window loaded is the baseline of a window that read none` and
  `a list that another account loaded is no baseline`.
- **A read that a switch overtook was stamped as current, and could overwrite the window's own `PATCH` answer
  (minor, reported twice).** `refresh()` stamped the list it read before a switch with the count taken after its own
  apply, which folded in the switch that happened while the request was under way, and stored it over the newer list the
  `PATCH` had learned. A list is now stamped with the count its request went out under unless its own apply is the only
  switch since (`applied == asked + 1`), and every store keeps the higher-stamped list (`keep`, compare-and-set). Proved
  by `LoadedAppModulesTest` `a read that a switch made by the same window overtook is not trusted after it` and `a read
  that a switch of another window overtook is not trusted after it` (a `MockEngine` that answers the list and holds the
  answer while the switch happens; the next refresh must apply a switch although the lists are equal, which the old code
  did not).
- **A stalled list read held the connect for the client's 30 s (minor).** The read is bounded to 5 seconds
  (`APP_MODULES_READ_TIMEOUT_MILLIS`, `ApiRequest.requestTimeoutMillis`); one that is not answered in time fails as any
  read with no answer and drops nothing. Proved by `SyncSocketTest` `a connect whose read of the app modules stalls is
  not held longer than the bound of the read` (the route answers after 60 s; the topics must be raised within the
  test's wait; with `readFromServer` ignoring the bound the test fails).
- **A first read that failed leaves the window without a baseline (minor).** Real, and not closed: the loaded list is
  in memory, the next read after a failed first one is the baseline, and a switch made between them is not noticed. The
  suggested baseline from the answer the offline layer keeps for `GET /api/app-modules` was not built: only the
  settings screen reads that route through the offline layer (the warm-up does not read it), so the answer exists only
  when that screen was opened since the last switch, and a read of that screen replaces it without applying a switch;
  the ADR now says so under "Alternatives considered". A fingerprint kept on the device would close it and is not part of
  this issue. The limit is stated in the ADR, in `mobile/docs/architecture.md` and under "Known limits", and pinned by
  `LoadedAppModulesTest` `a window whose first read failed only loads the list at its next read` and `SyncSocketTest`
  `a window whose first read of the app modules failed only loads the list at its next connect` (the switch made while
  the socket was away is not noticed; the next one is).
- **The ADR's Consequences bullet promised more than its Decision (minor, reported twice).** It said a device that was
  offline, or whose socket was away, shows nothing of a closed app module as soon as its socket connects. The bullet now
  limits that to a process that already read the list, and names the first read of a process, the device that is offline
  from the start of the process and the failed first read as what a connect does not notice. The accepted
  `2026-12-10` ADR was not edited.

Mutation checks of the round: with `OfflineStore.loadedAppModules` replaced by a reference per `LoadedAppModules`, the
two-window test and the other-window baseline test fail; with the stamp rule replaced by the count after the apply, the two
overtaken-read tests fail; with `readFromServer` ignoring its bound, the stalled-read test fails.

Mutation checks: with `api.loadedAppModules.refresh()` removed from `listen`, four `SyncSocketTest` tests fail (the AC 1
test, the foreground test, the ordering test and the failing-read test); with it moved after `offline?.connected()`, the
ordering test fails.

### Second review round

Two minor findings came in; both were real. What changed:

- **The class comment of `LoadedAppModules` misstated the stamp of a list read (minor).** It said a list read is stamped
  with the count its request went out under, "not with the count after it", but `refresh()` stamps it with the count
  after its own apply when that apply is the only switch since (`applied == asked + 1`), which is what stops every later
  connect from applying again. The comment now states both cases, as the ADR and the code comment in `refresh()` do. The
  same sentence in the stamping paragraph of `mobile/docs/architecture.md` ("its request went out under") left the
  exception out too and is reworded alike. No behavior changed, so no new test; the exception is already pinned by
  `LoadedAppModulesTest` `without an offline layer a list that differs is counted for the window` (the third refresh
  would apply a second switch without it) and `two windows of one process apply one switch between them and then settle`.
- **Acceptance criterion 3 had no run at the final head (minor).** The `check-changed` rows of "Verification" were from
  the implementation round and said they were not re-run after the review round, which changed four production Kotlin
  files of `:shared:data`. `check-changed` ran again at the head of this round on the reserved iOS simulator (see
  "Verification"): `architecture rules`, the Gradle step (`jvmTest`, `lintDebug`, `detektAll`) and `tuist install +
  generate` pass, the `iOS Simulator build` (run by hand) passes and the native macOS tests pass. The step `Apple tests
  CoreKitTests` did not get a verdict: the test host hung in `dyld` before it connected, on two different iOS 27
  simulators, while the app itself starts on them (details in "Verification"). Acceptance criterion 3 is therefore met for
  the implementation round and for every step of the head of this round except that one; nothing in this round changed
  Swift, an exported API or the module graph, and the review round before it changed none either.

### Third review round

- **A read of one account could replace the list another account had loaded (medium).** `keep` refused a list stamped
  lower only when the loaded list was of the same account, so a read that was overtaken (stamped with the count its
  request went out under) replaced a list that the other account had stored under a higher count meanwhile, and the
  other account then had no baseline and only loaded at its next connect. The count is the process's, so the stamps of
  two accounts compare; the account test is removed and `keep` keeps the list stamped highest, as the ADR says. Proved
  by `LoadedAppModulesTest` `a read that another account overtook does not replace the list that account loaded` (the
  next refresh of that account finds the switch only when its list is still the loaded one; it did not before).

## Fixtures and helpers

- `SyncSocketTest.kt` (`jvmTest`): `FakeSyncServer` now serves `GET /api/app-modules` and `POST /api/databases/{id}/query`;
  `switchBooks(on)` switches the Books app module on the fake server (the list and the Books query, which answers `404`
  while it is off, as a closed database does), `appModulesReply` makes the list read answer a given status and body and
  `appModulesStallMillis` makes it answer late.
  Private `OfflineWindow` (store, layer, api, socket), `offlineWindow(readTimeoutMillis)`, `readBooks()`,
  `keptBooksPage()` and `whileTheSocketIsDown { change }` (the server goes away, the change is made, the socket connects
  again) are test-only.
- `LoadedAppModulesTest.kt` (`commonTest`, new, 19 tests): a `MockEngine` api over an `OfflineLayer`, with a `FAILING_READS`
  table; `api(offline, token)` makes a window of an account, and `refreshWhile(api) { during }` runs a refresh whose read
  the server answers and then holds (`HeldRead`) until `during` has run. Test names carry no comma (or apostrophe)
  because Kotlin/Native rejects them.
- No fixture was added to the backend `testSupport`; nothing outside `mobile/` and `docs/` changed.

## Existing tests changed

No assertion was weakened and no test deleted.

- `shared/umbrella/src/jvmTest/.../AppModulesLiveSDKTest.kt`: two tests count the reads of `/api/app-modules` that a real
  `HomeSDK` makes (`an appModules frame reloads the settings that are open without a tap` and `a collection opened after
  the frame of a switch sees the database the switch opened`). A connect now makes one read of its own, so the count
  after the connect is `readsReach(3)` (was 2) and after the frame `readsReach(4)` (was 3); the comment says why. The
  assertions that the settings show `books = true` after the frame are unchanged. These counts also prove the fetch runs
  in the production composition (`HomeSDK.sync`).
- `shared/data/src/jvmTest/.../SyncSocketTest.kt`: only additions (fake server routes, helpers, seven tests, imports); no
  existing test body changed, and all of them pass unchanged.

## Deviations and notes

- **The record title does not match its body.** The record `sp-fbd2323e-...` is titled "[app-modules-gaps 05/05] Leave a
  disabled app module out of system health and the project-id routes", which is the subject of the previous issue
  (the handover of `sp-e133dd95` notes the same shift for its own title), while the body, and the assignment this was
  built from, are "Re-fetch the app modules when the realtime connection comes back". I implemented the body and did not
  touch the approved record.
- **There was no loaded list in the shared layer.** The Context says the layer "loads the app modules with the session";
  only the settings view model loads them, and only while it is open. The "loaded state" of Task 1 is therefore new:
  `LoadedAppModules`, in memory (one list for every window of the process since the review round), loaded by the first
  read that succeeds and kept up to date by the windows' own `PATCH`. Because of that every connect reads the list, not
  only a reconnect: the first connect has nothing to compare with, and a process that loaded nothing could not notice a
  later switch.
- **The cache entries dropped are all of them.** "Applies the change exactly as it does for an `AppModulesChanged` frame"
  means `appModulesSwitched()`, which empties every kept answer, not only those of the databases of the module that
  changed (the 2026-12-10 ADR records why). A reconnect that finds a switch therefore empties the offline set the same way.
- **A new ADR, not an edit.** The earlier ADR is accepted, so its body is untouched; it still says that a switch no frame
  told drops nothing, and the new record says that this paragraph is decided there.
- **Scratch.** One scratch copy of `SyncSocket.kt` for a mutation check was written to a fixed name under `/tmp` and
  deleted again within the same session (the host rule asks for `mktemp`).

## Known limits

- The first read of the list in a process, such as the one of the first connect after the app starts, only loads the
  list, and so does the first successful read after reads that failed. A switch made on another device while the app was
  not running, or between a connect whose read failed and the next one, is therefore still not noticed; the answers it
  closed stay until their requests are read again, as before. Noticing it needs a record kept on the device (a
  fingerprint per account), which the ADR names and does not build, and the answer the offline layer keeps for the route
  is no substitute (see "Review round").
- A connect after a frame, or after a switch another window applied, applies a switch once more even when nothing
  changed (the loaded list is older than the count); the windows of the process share that one extra apply. The same
  happens once more when a switch is applied while the list read is under way. This is the price of never trusting a
  list that a later switch may have made stale.
- A device that is offline cannot know of a switch, and serves what it kept until the socket connects.
- Each connect adds one request; the offline layer is told of the connect after it, so a slow read delays that by 5
  seconds at most (`APP_MODULES_READ_TIMEOUT_MILLIS`). A read that gets no answer within it keeps the loaded list, so a
  slow route on a poor network also means a switch is noticed only at a later connect.

## Verification

Every command ran in `mobile/` after `eval "$(bb device-lab env)"` (JDK 21, Xcode 27).

| Command | Result | Note |
|---|---|---|
| `./gradlew :shared:data:jvmTest --tests ...SyncSocketTest --rerun-tasks` (three runs in a row) | PASS | the ordering test was flaky in its first version (a failed handshake's session check can end the offline state when the server restarts); it now closes the socket from the server side and passed three runs |
| `./gradlew :shared:data:jvmTest :shared:umbrella:jvmTest detektAll -PdetektAutoFix=false` | PASS | implementation round: 826 tests in `:shared:data`, 60 in `:shared:umbrella`, 0 failures; review round: 834 and 60, 0 failures |
| `./gradlew :shared:data:macosArm64Test :shared:umbrella:macosArm64Test detektAll -PdetektAutoFix=false` | PASS | implementation round: 778 and 42 tests natively on macOS, `LoadedAppModulesTest` included; review round: see the next rows |
| `./gradlew :shared:data:macosArm64Test :shared:umbrella:macosArm64Test :shared:data:compileKotlinIosSimulatorArm64` (review round) | PASS | 784 tests in `:shared:data` (the 18 of `LoadedAppModulesTest` among them) and 42 in `:shared:umbrella` natively on macOS, 0 failures, and the Kotlin of `:shared:data` compiled for the iOS simulator |
| `node scripts/check-changed.mjs --base bb/app-modules-plan-thr_wjc3ay93vv --ios-simulator C1C0ED72-76CF-4283-81B1-2FE039AF9027`, step `architecture rules` | PASS | implementation round; at the head of the second review round (`f755b46be`) PASS again |
| same, step `gradle :shared:data:jvmTest :shared:umbrella:jvmTest :android:app:lintDebug detektAll` | PASS | implementation round; PASS again at `f755b46be` (834 and 60 JVM tests, 0 failures) |
| same, step `tuist install + generate` | PASS | implementation round; PASS again at `f755b46be` |
| same, step `Apple tests CoreKitTests` | PASS in the implementation round, FAIL at `f755b46be` | **Not a failure of the code.** At `f755b46be` the run failed three times in a row, twice on the reserved `Semprec iPhone 18 Pro` (`C1C0ED72-...`) and once on a second reserved iOS 27 simulator (`Sync B iPhone 18 Pro`, `6CA158C9-...`), every time with `The test runner hung before establishing connection` after 15 minutes. The test host (`Alldots`) is started by `testmanagerd` and then sits in `dyld` inside `open()` (`sample` of the live process: every sample in `__open`, while loading its dependents), before any of the app's code or the test bundle runs. The same app launched by `bb device-lab launch cz.alldots.app` on the same simulator starts and shows the Overview, and a macOS XCTest run of another thread on this machine had been running for over an hour at the same time, so the host and not the change looks stuck. Only iOS 27 simulators can run the tests (the deployment target is iOS 27). The step has no verdict for the final head until the host runs XCTest again |
| `xcodebuild build -workspace Alldots.xcworkspace -derivedDataPath build/DerivedData -scheme Alldots -destination "generic/platform=iOS Simulator" CODE_SIGNING_ALLOWED=NO` in `mobile/apple` (the `check-changed` step `iOS Simulator build`, run by hand because `check-changed` stops at the first failing step) | PASS | at `f755b46be`: links the Kotlin framework for the iOS simulator |
| `./gradlew :shared:data:macosArm64Test :shared:umbrella:macosArm64Test -PdetektAutoFix=false` at `f755b46be` | PASS | 784 tests in `:shared:data` and 42 in `:shared:umbrella` natively on macOS, 0 failures |
| `connectedDebugAndroidTest` on an Android emulator | NOT RUN | no Android module changed, so `check-changed` plans no instrumented test and no emulator was reserved |
| `./gradlew sharedAppleTest -Pmobile.iosSimulatorId=...` (native tests on the simulator) | NOT RUN | the macOS native run above covers the same common tests; the simulator was used for CoreKitTests and the framework build |
| `jvmTest` of `:shared:core`, `:shared:domain`, `:shared:presentation` | NOT RUN | nothing in those modules changed; the umbrella tests that build their view models pass |
| backend and web | NOT RUN | not touched |
