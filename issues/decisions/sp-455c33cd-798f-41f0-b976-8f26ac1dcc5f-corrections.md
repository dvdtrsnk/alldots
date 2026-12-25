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

## Actor and model

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-25.
