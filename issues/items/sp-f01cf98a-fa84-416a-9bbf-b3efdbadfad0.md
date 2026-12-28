---
schemaVersion: 1
id: "sp-f01cf98a-fa84-416a-9bbf-b3efdbadfad0"
title: "[app-modules-hardening 01/01] Close the three places where a switched-off Transcripts still starts work or gives something away"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-4db92567-573a-40be-b522-41df8fce620e"
assignees: []
milestone: null
createdAt: "2026-12-13T00:26:10.744Z"
updatedAt: "2026-12-13T00:54:07.887Z"
closedAt: "2026-12-13T00:54:07.887Z"
source: null
approval: {"specSha256":"1113b2270a7b659998281d42fc29972746a3d7315fbdf2ec489c656754625fd3","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-13T00:26:23.925Z"}
resolution: {"pullRequests":[],"commit":"2fdf69d5cbdcf7a8278cad3afc344371776ad922","at":"2026-12-13T00:54:07.887Z"}
---
**Blocked by:** none

## Context

An app module that is switched off is closed to the person, to the UI and to agents: nothing is deleted, a requested
write answers 403 `app_module_disabled`, a read of something in a closed database answers as for an id that names
nothing, the work the app module would start on its own does not start, and nothing tells a client about what is
hidden (`docs/architecture/data-model-and-writes.md`, *App modules*). Transcripts is the app module of wave 2. An
independent review of the merged waves found three places where Transcripts still gives something away or still
starts work while it is off. They share one rule, "a disabled app module starts nothing and tells nobody", and each
is closed with a mechanism that exists already (a gate that the sibling code uses): no new abstraction is needed.

1. **Speaker suggestions are asked again while Transcripts is off.** `transcriptSpeakerSuggestionEdgeChangedHook`
   (`transcription/transcriptSpeakerSuggestion.ts`) enqueues the `transcriptSpeakerSuggestion` job for every live
   transcript linked to an Event whose `people` edge is created or deleted. An Events `people` write is allowed while
   Transcripts is off (Events and People are open databases), and the `event` edges stay stored, so a participant
   change made by a person, an agent or a calendar sync queues a job that calls the AI gateway and stores hidden
   speaker cards and a checkpoint. The hook does not ask `isTranscriptsAppModuleClosed`. The job itself must keep
   running when it was queued or started before the switch: work that already started finishes.
2. **The `inboxCards` realtime frame names a hidden card.** `syncServer.ts` sends `{ type: "invalidate", scope:
   "inboxCards", op, cardId }` with `sendToTenant`, not through the closed-database gate that withholds the `item`
   frame of the same card. While Transcripts is off, a recording card, an Event card and a speaker card are hidden from
   every list (`listAppModuleHiddenItemIds`), but editing or deleting the Inbox item that owns a recording card, or a
   transcription job that finishes after the switch, still tells every open socket of the tenant the id and the op of
   the card. The same holds for a card that targets Books, Movies or Recipes. Only the id and the op leave; no
   content does.
3. **The Files item keeps the transcription checkpoints in `computed`.** The pipeline stores the raw result of speech
   recognition (`computed.asr`: the full text and the timed segments) and its other checkpoints (`create`, `prepare`,
   `diarize`, `suggestSpeakers`, `eventRecommendation`) on the source Files item. Files is an open database and a
   recording that was transcribed has no relation edge to the transcript (the link is a string property), so the Files
   item is not a satellite and stays visible while Transcripts is off. Every read of it (`GET /api/items/:id`, lists,
   queries, the trash, write responses, the generic item operations of agent projects and `/mcp` clients) returns the
   whole `computed`, including the transcript text. `POST /api/files` with the bytes of such a recording answers with
   the existing item and the same `computed`. The registry of closed computed values
   (`appModules/closedComputedValues.ts`, run by `hideClosedRollupValues`) hides the Journal day's cache for the
   same kind of reason and has no hider for these keys.

## Task

1. **Speaker suggestion hook.** In `transcriptSpeakerSuggestionEdgeChangedHook`, after the list of transcript ids has
   been resolved and only when it is not empty, return without enqueueing when `isTranscriptsAppModuleClosed(client)`
   (`transcription/transcriptsAppModule.ts`). It reads the switch without a lock, like the heartbeat actions, the Files
   transcription trigger and the Inbox tick. The job `transcriptSpeakerSuggestion`, `enqueueTranscriptSpeakerSuggestion`
   and the pipeline's own `suggestSpeakers` step are not changed: a job queued or running before the switch finishes.
2. **`inboxCards` frame through the gate.** In `backend/packages/realtime/src/closedDatabaseGate.ts` the gate also
   admits an `inboxCards` invalidation: it names the card as its item (`cardId`, lower case) and no database, so it is
   withheld when `listAppModuleHiddenItemIds` hides the card (a proposal card that targets a closed database, a recording
   card and a card of a transcript while `transcripts` is off). In `syncServer.ts` the `inboxCards` branch sends through
   `sendUnlessClosed` with the same frame and recipients (`parsed.userId`) it has today. The other scopes that are sent
   without the gate (`agentRuns`, `projectAgent`, `approvalRequest`) are not changed. The docblocks of `syncServer.ts`
   and `closedDatabaseGate.ts` and `docs/architecture/edges-io-and-errors.md` list `inboxCards` among the gated
   invalidations.
3. **Closed computed value hider for the transcription checkpoints.** Add a `ClosedComputedValueHider`
   (`appModules/closedComputedValues.ts`) in `transcription/transcriptsAppModule.ts`: `carries(computed)` is true when
   `computed` has an own key among `create`, `prepare`, `diarize`, `asr`, `suggestSpeakers` and `eventRecommendation`
   (the constants of `transcription/transcriptionComputedKeys.ts`); `hide` reads `isTranscriptsAppModuleClosed` once and,
   when the app module is off, returns each `computed` without those six keys, and unchanged when it is on. Register it
   in `domainWriteHooks.ts` next to `journalInboxClosedTargetsHider`. It then applies to every read and write response
   that runs `hideClosedRollupValues`, for the person, an agent's project and an external client. The stored `computed`
   and the reads without a reader (the pipeline, the transcript routes) are unchanged. `ingestUploadedFile`
   (`blobs/fileUploadStore.ts`) passes the Files item that it reuses for identical bytes through
   `hideClosedComputedValues` before it returns it, because that path never runs a reader. `data-model-and-writes.md`
   (the Transcripts bullet and the Journal days paragraph of *App modules*) says that the Files item of a recording
   stays visible and its checkpoints are left out of every read and write response while Transcripts is off.
4. Tests, each written first and seen to fail on the unchanged code, both sides of every switch (see the acceptance
   criteria). The tenant in a test is on the runtime-role pool, the switch is turned through the production route
   (`setAppModulesForTest`), and a second tenant proves the isolation of the gate where the criterion names one.

## Touches

- backend/packages/data/src/transcription/transcriptSpeakerSuggestion.ts
- backend/packages/data/src/transcription/transcriptsAppModule.ts
- backend/packages/data/src/domainWriteHooks.ts (one `registerClosedComputedValueHider` line)
- backend/packages/data/src/blobs/fileUploadStore.ts
- backend/packages/realtime/src/closedDatabaseGate.ts
- backend/packages/realtime/src/syncServer.ts
- docs/architecture/data-model-and-writes.md, docs/architecture/domain-calendar-tasks-and-media.md,
  docs/architecture/edges-io-and-errors.md
- backend/packages/data/src/__tests__/appModulesTranscriptionIntake.test.ts
- backend/packages/data/src/__tests__/appModulesTranscriptionCheckpoints.test.ts (new)
- backend/packages/data/src/__tests__/appModulesPagesAndUploads.test.ts
- backend/packages/realtime/src/__tests__/closedDatabaseFrames.test.ts
- backend/packages/realtime/src/__tests__/appModulesLeakMatrixRealtime.test.ts
- backend/services/alldots-api/src/__tests__/transcriptSpeakerSuggestionTrigger.test.ts
- backend/services/alldots-api/src/__tests__/appModulesPersonHttp.test.ts

## Scope

### In scope

- The three mechanisms above and the tests and documents that go with them.

### Out of scope

- Gating the `transcriptSpeakerSuggestion` job, `enqueueTranscriptSpeakerSuggestion` or the pipeline's
  `suggestSpeakers` step. Work that started before the switch finishes.
- Replaying a participant change that was made while Transcripts was off when it is switched on again. The next edge
  change asks again.
- The `agentRuns`, `projectAgent` and `approvalRequest` invalidations, which name nothing a closed Transcripts
  database holds or are decided by `approvalRequestClosedSql` and not by a database id.
- Changing or deleting the stored `computed` of any Files item, and any change of what the transcription pipeline
  writes or reads.
- Mobile and web clients.

## Acceptance criteria

- With `transcripts` off, creating and deleting an Events `people` edge on an Event that a live transcript is linked to
  succeeds (the edge is written and removed) and queues no `transcriptSpeakerSuggestion` job. With `transcripts` on,
  each of the two writes queues exactly one job with the key `transcript-speaker-suggestion:<transcriptId>`. A job
  queued while it was on is unchanged when a participant edge is written after it was switched off. One tenant's switch
  does not decide another tenant's write. The generic edge `PUT` and `DELETE` of the API behave the same.
- With `transcripts` off, no connected client receives an `inboxCards` frame (`created`, `updated` or `closed`) that
  names a recording card, an Event card or a speaker card of that tenant, or a card that targets a closed Books, Movies
  or Recipes database, and still receives the frame of a card that targets an open database and every frame
  after it, in order. With the app module on, the three frames of the card reach every socket of the tenant and
  none of another tenant. When the gate cannot read the closed databases, the frame is dropped and the failure
  logged, as for an `item` frame.
- With `transcripts` off, `GET /api/items/:id`, the item list and query of the Files database, a curated view query, the
  trash list and point read, the response of an update and the `current` of a version conflict, for the person, an
  agent's project and an external client, return a Files item that holds the six checkpoints without `create`,
  `prepare`, `diarize`, `asr`, `suggestSpeakers` and `eventRecommendation`, and the body contains no text of the
  transcript; the item itself is still returned and a Files item without checkpoints is returned unchanged.
  `POST /api/files` with identical bytes answers 200 with that item and no checkpoint. With `transcripts` on, or on
  again, every key is back with no recompute and the stored `computed` is the same in all three states. A read without
  a reader (the pipeline's) still returns all six keys. With only Books, Movies or Recipes off, the keys are returned.
- A transcription job that is running when `transcripts` is switched off finishes and writes `computed.asr` on the
  Files item; a read without a reader returns it and a person's read does not.
- `data-model-and-writes.md`, `domain-calendar-tasks-and-media.md` and `edges-io-and-errors.md` state the three rules
  as current behaviour.
