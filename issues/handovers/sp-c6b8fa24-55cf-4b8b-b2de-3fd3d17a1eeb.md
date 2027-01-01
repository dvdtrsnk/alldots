# Handover: Recorder notes the requests of a test on one thread

Repository-Issue: sp-c6b8fa24-55cf-4b8b-b2de-3fd3d17a1eeb

## Delivered behavior

- `Recorder` (`CollectionTestSupport.kt`) runs the handlers of its `MockEngine` on
  `Dispatchers.Default.limitedParallelism(1)`. A handler may read `requests` and `bodies` without a lock, and one that
  suspends lets the next one run.
- The body of a request is read before the request and the body are added together, so an index names the same request
  in both lists.
- `RecorderTest` sends 200 requests from several threads. It failed in 20 of 20 runs on the helper as it was and
  passed in 50 of 50 with the change, as `MergedTaskRepositoryTest` did.

## Known limits

- `ScriptedTenants` and other fakes of a server in these tests note requests without this, as the record leaves them out.
- `sharedAppleTest`: NOT RUN (owner decision: Apple build-only).
