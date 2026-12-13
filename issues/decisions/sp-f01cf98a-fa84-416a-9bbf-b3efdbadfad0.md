# Decision: sp-f01cf98a-fa84-416a-9bbf-b3efdbadfad0 (app modules hardening, backend)

## Question

Independent reviewers confirmed three places where a switched-off Transcripts still starts work or gives something
away: the speaker suggestion hook, the `inboxCards` realtime frame and the transcription checkpoints in the `computed`
of the Files item. Is the specification sound against the integration tip, and is one implementation issue the right
size, given that the issue format asks for one mechanism per issue?

## Options considered

- Three issues, one per gap: rejected. The three share one rule ("a disabled app module starts nothing and tells
  nobody") and one set of documents and test files, and each is a few lines on a gate that already exists. Three pull
  requests would repeat the same review surface and conflict on `data-model-and-writes.md` and
  `appModulesTranscriptionIntake.test.ts`.
- Gate the `transcriptSpeakerSuggestion` job as well as the hook: rejected. A job queued or running before the switch
  finishes by design (*App modules*, Transcripts bullet), and the pipeline's own `suggestSpeakers` step must not be
  gated.
- Gate `agentRuns`, `projectAgent` and `approvalRequest` frames together with `inboxCards`: rejected. Transcripts owns
  no system project and the approval requests are decided by `approvalRequestClosedSql`, not by a database id, which is
  a different decision.
- Strip only `computed.asr`: rejected. The other five checkpoints hold the hidden transcript's id, the audio blob ids,
  the speaker turns, the candidate people of the recording and a model-written reason about the meeting.

## Decision

APPROVE the issue as written. It is one issue because it applies one rule to three paths with mechanisms that exist.

## Spec change

None. The approved body is the body as created, after one wording correction of the last acceptance criterion made
before approval.

## Actor and model

Actor: claude-delegated-by-david, implementing in thr_wjc3ay93vv under the owner's instruction to harden the app
modules. Model: claude-sonnet-5-5.

## Date

2026-12-13
