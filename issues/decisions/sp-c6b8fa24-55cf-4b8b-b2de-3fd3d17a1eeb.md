# Decision: the test helper Recorder notes requests on one thread (sp-c6b8fa24-55cf-4b8b-b2de-3fd3d17a1eeb)

## Question

`MergedTaskRepositoryTest` falls now and then. Is the repository wrong or the test, and what is repaired?

## Options

1. **Repair `MergedTaskRepository`.** Rejected: it was read for a race of its own and has none.
2. **A dispatcher with one thread at a time for the engine of `Recorder`.** Chosen.
3. **A lock around the handler.** Rejected: tests hold one handler until another request arrives, and would hang.
4. **Count the requests in `MergedTaskRepositoryTest` in another way.** Rejected: some forty test files use the same helper, and the lists would stay unsafe for them.
5. **Run a failed test again by itself.** Rejected: it hides the fault.

## Decision and reason

The second. Other tests of the module do the same with the dispatcher of the test. `ScriptedTenants` notes requests in the same way and is left out, as no failure of it is known.

The cause was read in the code and fits the three failures in the two kept reports. Nobody has reproduced it on purpose, so the record asks for a new test that fails on the helper as it was.

## Audit

One reader, as the controller asked: for the truth against the code, whether it can be built, and what it leaves out. The findings were taken in, and that last wording was read by the author and the controller only. The code was read at `18f53356d`; nothing was run.

## Approval

The controller asked for this record on 2027-01-01, after the test fell in three threads that carry out the repairs the owner asked for on that day as a whole. The owner was not asked about this record or its choices. The controller read the text in full and approved it on 2027-01-01 (sha256 of the text `40ce0e76611f606e0b688e2c908d68aae2a5fe744846494202a94c9597b0086b`).

## Actor and model

Actor: `claude-delegated-by-david`, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: `claude-opus-5-6`. Date: 2027-01-01.
