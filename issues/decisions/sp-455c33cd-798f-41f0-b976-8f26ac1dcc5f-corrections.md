# Decision: where 12/06 sends a batch and which files it touches

Question: building `sp-455c33cd-798f-41f0-b976-8f26ac1dcc5f` (12/06) needed a parameter and files its record does not name. Read at `4d214e67e` (12/06).

- **`BatchedReads` gets the scope of `batched`** (chosen). The record wants one cancelled caller to leave the others. Options: *send in the coroutine of the caller that fills the batch* (rejected: its
  cancellation would end the request of all the others), *a scope that outlives `batched`* (rejected: its cancellation has to end all).
- **`SyncTenants.kt` and `SyncPositions.kt`** hold the reads of the tenants with their database keys, and the cursors, schema versions and `catchUp`, in this order; all of it is a part of `SyncSocket.kt` today or would become one. *Leave them there* is rejected: with the connect request and
  its fallback the socket would do three things.
- `MovedUndoLiveSDKTest.kt` comes from sp-d12a5b12-3d71-4865-86da-c070fb91a9c8 and runs against the connect of this issue, so it may change here.
- *Kept data* says today that each connect reads `GET /api/sync/changes`; that is only the fallback from this issue on.

## Exact changes

Line breaks inside a quote are written as `⏎`.

`issues/items/sp-455c33cd-798f-41f0-b976-8f26ac1dcc5f.md`:

- ````` `internal class BatchedReads(api: AuthenticatedApi) : ReadCarrier()` ````` became ````` `internal class BatchedReads(api: AuthenticatedApi, scope: CoroutineScope) : ReadCarrier()` `````
- ````` - Cancelling one caller leaves the others; cancelling `batched` ends all. ````` became ````` - The batch is sent in `scope`, the scope of `batched`: cancelling one caller leaves the others, cancelling `batched` ends all. `````
- ````` `SyncSocket.connected()`:⏎⏎1. ````` became ````` `SyncSocket.connected()` (two new files take over from the socket: `X/SyncPositions.kt` holds the cursors, the schema versions and `catchUp`; `X/SyncTenants.kt` reads the tenants on a connect and on a frame `spaces`, with their database keys):⏎⏎1. `````
- ````` `movedItems` and `goneSpaces`. At the end of *Kept data* ````` became ````` `movedItems` and `goneSpaces`. *Kept data*: the sentence on what a connect reads (`GET /api/sync/changes` since the cursor) names the one request, and the old way as its fallback. At the end of *Kept data* `````
- ````` `SyncConnect.kt`, `BatchedReads.kt` (new) ````` became ````` `SyncConnect.kt`, `SyncTenants.kt`, `SyncPositions.kt`, `BatchedReads.kt` (new) `````
- ````` jvmTest `MovedItemsLiveSDKTest.kt` (new) ````` became ````` jvmTest `MovedItemsLiveSDKTest.kt` (new), `MovedUndoLiveSDKTest.kt` `````
- ````` `mobile/docs/architecture.md`: *Live updates*, a new last paragraph of *Kept data* ````` became ````` `mobile/docs/architecture.md`: *Live updates*, the sentence of *Kept data* on what a connect reads, a new last paragraph of *Kept data* `````

## The record of the connect and the app that closes screens

Question: the pull request (2537) adds a decision record and changes one more sentence of *Kept data*; does the issue ask for them? Read at `b9855f8d3`.

- **A decision record of its own** (chosen): two accepted records say that each connect reads `GET /api/schema` and `GET /api/sync/changes`, and their bodies are not edited. *Only `mobile/docs/architecture.md`* is rejected, because it would contradict two accepted records without a word. *Supersede them* is rejected, because every other rule in them holds.
- **The sentence names the Apple app and `goneSpaces`** (chosen). *Leave "The app closes"* is rejected: from this issue on the loss reaches the screens by `goneSpaces`, which only the Apple app follows.

Exact changes in `issues/items/sp-455c33cd-798f-41f0-b976-8f26ac1dcc5f.md`:

- ````` At the end of *Kept data* a new paragraph on reading ahead, the shared projects included; today that section says nothing of it. ````` became ````` At the end of *Kept data* a new paragraph on reading ahead, the shared projects included; today that section says nothing of it. Its sentence "The app closes the screens of `SpaceContentSDK` on it" names the Apple app and `goneSpaces`: a project that came back closes nothing, and the Android app starts no socket.⏎⏎New `docs/adr/2026-12-25-mobile-a-connect-reads-every-tenant-with-one-request.md`: the one connect request with its fallback, and `batched`. It quotes the two rules of accepted records it narrows, that each connect reads `GET /api/schema` and `GET /api/sync/changes`; those records stay `accepted` and unchanged. `````
- ````` *Live updates*, the sentence of *Kept data* on what a connect reads, a new last paragraph of *Kept data* ````` became ````` *Live updates*, the sentences of *Kept data* on what a connect reads and on which app closes the screens of `SpaceContentSDK`, a new last paragraph of *Kept data*⏎- `docs/adr/2026-12-25-mobile-a-connect-reads-every-tenant-with-one-request.md` (new) `````

## Where the decision record of the connect lies

Question: Paths of the issue are under `mobile/`; where is the new record? Read at `4d99413cc`.

- At the repository root, said in both places (chosen). *Leave it* is rejected: the path reads as `mobile/docs/adr/`, which does not exist.

Exact changes in `issues/items/sp-455c33cd-798f-41f0-b976-8f26ac1dcc5f.md`:

- ````` New `docs/adr/2026-12-25-mobile-a-connect-reads-every-tenant-with-one-request.md`: the one connect request ````` became ````` New `docs/adr/2026-12-25-mobile-a-connect-reads-every-tenant-with-one-request.md` (at the repository root): the one connect request `````
- ````` - `docs/adr/2026-12-25-mobile-a-connect-reads-every-tenant-with-one-request.md` (new) ````` became ````` - `docs/adr/2026-12-25-mobile-a-connect-reads-every-tenant-with-one-request.md` (new, at the repository root) `````

## Who bounds the reads that settle an unlisted space

Question: `SpaceMembership.refreshBy` of sp-d12a5b12-3d71-4865-86da-c070fb91a9c8 has no way to be told a timeout, and this record keeps away from every file that issue touches. Read at `96cc5630c` and in pull request 2537.

- **`refreshBy` takes the request timeout of the connect** (chosen) and passes it to the reads that ask an unlisted space whether it moved or is lost. Without it those reads wait as long as any request, and the connect waits for them. *Bound the whole refresh from outside* is rejected: a cancelled refresh would settle nothing and the space would stay in doubt. *A new issue* is rejected: the parameter has one caller, which is this issue's.
- The file joins Touches, and Out of scope gives way to what Touches names, since sp-d12a5b12-3d71-4865-86da-c070fb91a9c8 is closed and nobody else changes it.

Exact changes in `issues/items/sp-455c33cd-798f-41f0-b976-8f26ac1dcc5f.md`:

- ````` 3. `api.spaces.refreshBy { … }` runs the read ````` became ````` 3. `api.spaces.refreshBy(timeoutMillis) { … }` runs the read `````
- ````` `OfflineWarmup.kt`, `OfflineWarmupSchedule.kt`⏎- shared/data commonTest ````` became ````` `OfflineWarmup.kt`, `OfflineWarmupSchedule.kt`, `SpaceMembership.kt` (`refreshBy` takes the request timeout of the connect and passes it to the reads that settle an unlisted space)⏎- shared/data commonTest `````
- ````` and every file sp-d12a5b12-3d71-4865-86da-c070fb91a9c8 touches. ````` became ````` and every file sp-d12a5b12-3d71-4865-86da-c070fb91a9c8 touches that Touches above does not name. `````

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25, the last section 2026-12-26.
