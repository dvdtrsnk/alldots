# sp-f01cf98a-fa84-416a-9bbf-b3efdbadfad0 — [app-modules-hardening 01/01] Close the three places where a switched-off Transcripts still starts work or gives something away

Repository-Issue: sp-f01cf98a-fa84-416a-9bbf-b3efdbadfad0

Implementation commits on `bb/app-modules-hardening-backend` (on top of `origin/develop`): `eaad6afe4` (the speaker
suggestion hook), `f871c130c` and `760fbf686` (the `inboxCards` frame through the gate), `53a8fbe41` (the transcription
checkpoints), `d00e68f1c` (the architecture notes) and `2fdf69d5c` (the wording of three comments). The completion step
was run with `2fdf69d5c`. No pull request was opened by this worker.

## Delivered behavior

Skills used: `implement-issue`, `state-writes`, `io-hardening`, `error-handling`, `adr-conventions`, `testing`.

- **Speaker suggestion hook** (`transcription/transcriptSpeakerSuggestion.ts`). `transcriptSpeakerSuggestionEdgeChangedHook`
  resolves the transcript ids as before and, only when the list is not empty, returns without enqueueing when
  `isTranscriptsAppModuleClosed(client)`. An edge write that names no transcript reads no switch. The job, its
  enqueue function and the `suggestSpeakers` step are unchanged, so a job queued or running before the switch finishes.
- **`inboxCards` frame through the gate** (`realtime/src/closedDatabaseGate.ts`, `realtime/src/syncServer.ts`).
  `DatabaseInvalidation` now includes the `inboxCards` scope. `itemOf` names the card (`cardId`, lower case) and the new
  `databaseIdsOf` names no database for it, so the frame is withheld when `listAppModuleHiddenItemIds` hides the card.
  The `inboxCards` branch of `syncServer.ts` sends through `sendUnlessClosed` with the same frame and recipients as
  before, in the order the messages arrived, and a read of the closed databases that fails drops the frame and logs it,
  as for an `item` frame. `agentRuns`, `projectAgent` and `approvalRequest` are unchanged.
- **Transcription checkpoints** (`transcription/transcriptsAppModule.ts`, `domainWriteHooks.ts`,
  `blobs/fileUploadStore.ts`). `transcriptionCheckpointsHider` is a `ClosedComputedValueHider` that carries the six keys
  of `transcriptionComputedKeys.ts` (`create`, `prepare`, `diarize`, `asr`, `suggestSpeakers`, `eventRecommendation`) and,
  while Transcripts is off, returns each `computed` without them; it reads the switch once, without a lock. It is
  registered next to `journalInboxClosedTargetsHider`, so every read and write response that runs
  `hideClosedRollupValues` leaves the keys out for the person, an agent's project and an external client.
  `ingestUploadedFileWithTransaction` passes the Files item it reuses for identical bytes through
  `hideClosedComputedValues`, because that path runs no reader. The stored `computed` is unchanged and a read without a
  reader (the pipeline's) still sees all six keys.
- **Documents.** `data-model-and-writes.md` (the Transcripts bullet and the Journal days paragraph),
  `domain-calendar-tasks-and-media.md` (the Transcripts app module and the speaker suggestions) and
  `edges-io-and-errors.md` (the gated invalidations) state the three rules as current behaviour.

## Tests

Each was written first and seen to fail on the unchanged code (the red logs are in the pull request body), and each
runs through the production composition: the runtime-role pool, the switch turned through the production route
(`setAppModulesForTest`) and a second tenant where the criterion names one.

- `appModulesTranscriptionIntake.test.ts`: the speaker suggestion trigger (nothing queued while off, one job each
  while on, the switch of the writing tenant decides, a job queued before the switch is left as it is) and the
  announcement of an edit and a delete of a card that the gate hides.
- `transcriptSpeakerSuggestionTrigger.test.ts` (API): the generic edge `PUT` and `DELETE` queue nothing while off and
  one job each while on.
- `closedDatabaseFrames.test.ts`, `appModulesLeakMatrixRealtime.test.ts`: the `inboxCards` frames reach every socket of
  the tenant in order and no other tenant's, go only to the user a message names, are withheld for a hidden card, and
  are dropped and logged when the gate cannot read the closed databases.
- `appModulesTranscriptionCheckpoints.test.ts` (new, with `testSupport/transcriptionCheckpointFixtures.ts`): the six
  keys and the text are served while on, none while off and all again once on, for the person, an agent's project and an
  external client, on every read and write path; Books, Movies and Recipes off do not hide them; a read without a reader
  still sees them. `appModulesPagesAndUploads.test.ts`: `POST /api/files` with identical bytes. `appModulesPersonHttp.test.ts`:
  the same over HTTP. `transcriptionTask.test.ts`: a job that finishes after the switch stores its checkpoints and the
  person's read leaves them out.
- `transcriptSpeakerSuggestionTask.test.ts` (`alldots-transcribe`, an existing file that the issue's Touches list does
  not name; the approved specification is left as it was): the speaker suggestion hook now queues
  nothing while Transcripts is off, and a new tenant starts with every app module off, so five of its 13 tests (the ones
  that write an Events `people` edge or the edge the match step writes and expect a job) failed on the branch. Its
  `beforeEach` now switches Transcripts on through the production route (`setAppModulesForTest`), as
  `transcriptSpeakerSuggestion.test.ts` and `transcriptSpeakerSuggestionTrigger.test.ts` do. The task is run
  directly by the other tests and is not gated, so they are unaffected. The whole `alldots-transcribe` test directory passes,
  and so does every other file of the backend integration tier except two that the branch does not touch
  (`mcpConnectionFactory.test.ts` counts a macOS-only environment name, and `acceptInvitation.test.ts` passed alone
  after a statement timeout under the full run's load).

## Known gaps

- A participant change made while Transcripts is off is not replayed when it is switched on again; the next edge change
  asks again (out of scope of the issue).
- The `agentRuns`, `projectAgent` and `approvalRequest` frames are not gated (out of scope of the issue).
- The type name `DatabaseInvalidation` is kept although an `inboxCards` invalidation names no database.
- `integrationFileDurations.json` has no entry for the new test file.
- A realtime test logs "Cannot use a pool after calling end" at teardown; it is not caused by this change and was not
  touched.
