# Handover: re-fetch the app modules when the realtime connection comes back

Implementation commits on `am/g5`: `9f3ed4fde` (code), `7481ac5e4` (tests), `470e85e6f` (architecture document and ADR),
`66c241940` (test names). All paths are under `mobile/` unless a path starts with `docs/`; every package is
`cz.alldots.app.<module>`. Nothing changed in `shared/domain`, `shared/presentation`, `shared/umbrella` (production),
`apple/` or `android/`.

## Delivered behavior

Every successful connect of the sync socket now reads `GET /api/app-modules` from the server itself and compares it with
the list the window loaded. A list that differs is applied exactly as an `appModules` frame is applied
(`AuthenticatedApi.appModulesSwitched`: every kept answer of the offline layer and the kept pages without a local text
are removed, the switch is counted, the schema the collection reads hold is read again). This happens before the offline
layer is told of the connect (`OfflineLayer.connected()`) and before any topic is raised, so what the windows read next
comes from the server. A window that comes back to the foreground is covered by the same trigger: `SyncSDK.start()` after
`stop()` opens a new connection, and that is the only foreground signal the shared layer has (the Apple `LiveUpdates`
modifier calls it by `scenePhase`; Android starts no socket).

- **New** `shared/data/.../data/LoadedAppModules.kt`: `internal class LoadedAppModules(api: AuthenticatedApi)` with
  `suspend fun refresh()` and `fun learn(answer: ApiResponse.Success, switches: Long)`.
  - It keeps, in an `AtomicReference`, the list this window last learned (`Map<AppModuleKey, Boolean>`) and the stamp
    `AuthenticatedApi.appModuleSwitches()` had when it was learned.
  - `refresh()` takes the count first, reads the list with `api.readFromServer("/api/app-modules")` and decodes it with the
    existing `AppModulesDto` (an entry of a key this app does not know is dropped, as everywhere). A read that fails in any
    way (no answer, a `4xx`/`5xx`, a body that is no list) returns at once: the loaded list is kept and nothing is
    dropped. With no loaded list (the first connect of a window) the list read becomes the loaded one and nothing is
    dropped. Otherwise a list that differs from the loaded one, or a loaded list whose stamp is older than the count
    taken (a frame, the window's own `PATCH` that could not be read back, or another window applied a switch since),
    calls `api.appModulesSwitched()` and stores the list with the new count.
  - `learn(answer, switches)` takes the list a successful own `PATCH /api/app-modules` was answered with as the loaded
    list, stamped with the count after that switch, so a switch made in this window is not applied a second time by the
    next connect. An answer that cannot be decoded leaves the loaded list, which the count then marks as older.
- `AuthenticatedApi.kt`: new `internal val loadedAppModules = LoadedAppModules(this)`; new
  `internal suspend fun readFromServer(path: String): ApiResponse` (a `GET` sent past the offline layer's kept answer; a
  `401` runs `onSessionRejected` as for `send`; it tells the offline layer nothing, because the connect that calls it
  does that afterwards); `appModulesSwitched()` now returns the new count (`Long`) and `send` hands the answer of an own
  successful `PATCH /api/app-modules` and that count to `loadedAppModules.learn`.
- `OfflineStore.kt`: `suspend fun clearAnswers(): Long` answers the new `answersCleared` count (read inside the same
  hold of the lock as the removal). Existing callers ignore the value.
- `SyncSocket.kt`: `listen` calls `api.loadedAppModules.refresh()` as its first step, before `offline?.connected()`; the
  class KDoc says so. `SyncSocket`'s constructors and `SyncSDK` are unchanged.
- `mobile/docs/architecture.md` ("Live updates"): the sentence that said a switch made while the socket was away drops
  nothing is replaced by the rule above. New ADR
  `docs/adr/2026-12-11-mobile-a-connect-reads-the-app-modules-and-applies-a-switch-no-frame-told.md` decides the paragraph
  "A switch that no frame told" of `2026-12-10-mobile-a-switch-of-an-app-module-empties-what-the-device-kept.md`, which
  left it open (`supersedes: []`, because the rest of that record stands and an accepted ADR's body is not edited).

### What a later issue can rely on

- `AuthenticatedApi.loadedAppModules.refresh()` and `.learn(...)` (internal to `:shared:data`), `AuthenticatedApi.readFromServer(path)`,
  `AuthenticatedApi.appModulesSwitched(): Long`, `OfflineStore.clearAnswers(): Long`.
- Every connect now costs one `GET /api/app-modules`. A fake server that serves `WS /api/sync` should answer that route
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

Not a defect of the design but of the loaded list (all tested): the first connect only loads
(`a connect that finds the app modules as they were leaves what is kept`, `the first read of a window only loads the app
modules`), an equal list applies nothing, a stamp older than the count applies a switch again even for an equal list
(`a switch that a frame or another window applied since is applied again though the lists are equal`), a switch made by
the window itself is not applied twice (`a switch made by this window is the loaded list and the next read does not apply it
again`, and the same switch undone by the server is applied: `a switch made by this window that the server then changed
again is applied`), and without an offline layer the window counts for itself.

Mutation checks: with `api.loadedAppModules.refresh()` removed from `listen`, four `SyncSocketTest` tests fail (the AC 1
test, the foreground test, the ordering test and the failing-read test); with it moved after `offline?.connected()`, the
ordering test fails.

## Fixtures and helpers

- `SyncSocketTest.kt` (`jvmTest`): `FakeSyncServer` now serves `GET /api/app-modules` and `POST /api/databases/{id}/query`;
  `switchBooks(on)` switches the Books app module on the fake server (the list and the Books query, which answers `404`
  while it is off, as a closed database does) and `appModulesReply` makes the list read answer a given status and body.
  Private `OfflineWindow` (store, layer, api, socket), `offlineWindow()`, `readBooks()`, `keptBooksPage()` and
  `whileTheSocketIsDown { change }` (the server goes away, the change is made, the socket connects again) are test-only.
- `LoadedAppModulesTest.kt` (`commonTest`, new, 12 tests): a `MockEngine` api over an `OfflineLayer`, with a `FAILING_READS`
  table. Test names carry no comma because Kotlin/Native rejects one.
- No fixture was added to the backend `testSupport`; nothing outside `mobile/` and `docs/` changed.

## Existing tests changed

No assertion was weakened and no test deleted.

- `shared/umbrella/src/jvmTest/.../AppModulesLiveSDKTest.kt`: two tests count the reads of `/api/app-modules` that a real
  `HomeSDK` makes (`an appModules frame reloads the settings that are open without a tap` and `a collection opened after
  the frame of a switch sees the database the switch opened`). A connect now makes one read of its own, so the count
  after the connect is `readsReach(3)` (was 2) and after the frame `readsReach(4)` (was 3); the comment says why. The
  assertions that the settings show `books = true` after the frame are unchanged. These counts also prove the fetch runs
  in the production composition (`HomeSDK.sync`).
- `shared/data/src/jvmTest/.../SyncSocketTest.kt`: only additions (fake server routes, helpers, five tests, imports); no
  existing test body changed, and all of them pass unchanged.

## Deviations and notes

- **The record title does not match its body.** The record `sp-fbd2323e-...` is titled "[app-modules-gaps 05/05] Leave a
  disabled app module out of system health and the project-id routes", which is the subject of the previous issue
  (the handover of `sp-e133dd95` notes the same shift for its own title), while the body, and the assignment this was
  built from, are "Re-fetch the app modules when the realtime connection comes back". I implemented the body and did not
  touch the approved record.
- **There was no loaded list in the shared layer.** The Context says the layer "loads the app modules with the session";
  only the settings view model loads them, and only while it is open. The "loaded state" of Task 1 is therefore new:
  `LoadedAppModules`, per window, in memory, loaded by the first connect of the window and kept up to date by the
  window's own `PATCH`. Because of that every connect reads the list, not only a reconnect: the first connect has nothing
  to compare with, and a window that loaded nothing could not notice a later switch.
- **The cache entries dropped are all of them.** "Applies the change exactly as it does for an `AppModulesChanged` frame"
  means `appModulesSwitched()`, which empties every kept answer, not only those of the databases of the module that
  changed (the 2026-12-10 ADR records why). A reconnect that finds a switch therefore empties the offline set the same way.
- **A new ADR, not an edit.** The earlier ADR is accepted, so its body is untouched; it still says that a switch no frame
  told drops nothing, and the new record says that this paragraph is decided there.
- **Scratch.** One scratch copy of `SyncSocket.kt` for a mutation check was written to a fixed name under `/tmp` and
  deleted again within the same session (the host rule asks for `mktemp`).

## Known limits

- The first connect of a window, such as the first one after the app starts, only loads the list. A switch made on another
  device while the app was not running is therefore still not noticed by it; the answers it closed stay until their
  requests are read again, as before. Noticing it needs a record kept on the device (a fingerprint per account), which the
  ADR names and does not build.
- A connect after a frame, or after a switch another window applied, applies a switch once more even when nothing
  changed (the loaded list is older than the count). With two windows of one process (iPad scenes) the second window does
  the same after the first. This is the price of never trusting a list that a later switch may have made stale.
- A device that is offline cannot know of a switch, and serves what it kept until the socket connects.
- Each connect adds one request; the offline layer is told of the connect after it, so a slow read delays that by the
  client's request timeout (30 s) at most. A read that gets no answer within it keeps the loaded list.

## Verification

Every command ran in `mobile/` after `eval "$(bb device-lab env)"` (JDK 21, Xcode 27).

| Command | Result | Note |
|---|---|---|
| `./gradlew :shared:data:jvmTest --tests ...SyncSocketTest --rerun-tasks` (three runs in a row) | PASS | the ordering test was flaky in its first version (a failed handshake's session check can end the offline state when the server restarts); it now closes the socket from the server side and passed three runs |
| `./gradlew :shared:data:jvmTest :shared:umbrella:jvmTest detektAll -PdetektAutoFix=false` | PASS | 826 tests in `:shared:data`, 60 in `:shared:umbrella`, 0 failures |
| `./gradlew :shared:data:macosArm64Test :shared:umbrella:macosArm64Test detektAll -PdetektAutoFix=false` | PASS | 778 and 42 tests natively on macOS, `LoadedAppModulesTest` included |
| `node scripts/check-changed.mjs --base bb/app-modules-plan-thr_wjc3ay93vv --ios-simulator C1C0ED72-76CF-4283-81B1-2FE039AF9027`, step `architecture rules` | PASS | |
| same, step `gradle :shared:data:jvmTest :shared:umbrella:jvmTest :android:app:lintDebug detektAll` | PASS | |
| same, step `tuist install + generate` | PASS | |
| same, step `Apple tests CoreKitTests` | PASS | on the reserved iOS simulator |
| same, step `iOS Simulator build` | PASS | links the Kotlin framework for `iosSimulatorArm64` |
| `connectedDebugAndroidTest` on an Android emulator | NOT RUN | no Android module changed, so `check-changed` plans no instrumented test and no emulator was reserved |
| `./gradlew sharedAppleTest -Pmobile.iosSimulatorId=...` (native tests on the simulator) | NOT RUN | the macOS native run above covers the same common tests; the simulator was used for CoreKitTests and the framework build |
| `jvmTest` of `:shared:core`, `:shared:domain`, `:shared:presentation` | NOT RUN | nothing in those modules changed; the umbrella tests that build their view models pass |
| backend and web | NOT RUN | not touched |
