import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { writeComputed } from "../chokePoint/itemsStore.js";
import {
  TRANSCRIPTION_ASR_COMPUTED_KEY,
  TRANSCRIPTION_CREATE_COMPUTED_KEY,
  TRANSCRIPTION_DIARIZE_COMPUTED_KEY,
  TRANSCRIPTION_EVENT_RECOMMENDATION_COMPUTED_KEY,
  TRANSCRIPTION_PREPARE_COMPUTED_KEY,
  TRANSCRIPTION_SUGGEST_SPEAKERS_COMPUTED_KEY,
} from "../transcription/transcriptionComputedKeys.js";

// The pipeline keeps its checkpoints in `computed` of the Files item of a recording. A test writes them as the pipeline
// does (`writeComputed`, a raw write of one key) and looks for the text it hid.

/** The text of the raw speech recognition result: no read of a disabled Transcripts may carry it. */
export const TRANSCRIPTION_ASR_TEXT = "SENTINEL-ASR-TEXT thanks for joining";
/** The reason an Event was recommended, which a model wrote about the meeting. */
export const TRANSCRIPTION_RECOMMENDATION_REASON = "SENTINEL-REASON the meeting was about the budget";
/** A `computed` key of the same item that is no checkpoint of the app module. */
export const UNRELATED_COMPUTED_KEY = "unrelated";
export const UNRELATED_COMPUTED_VALUE = { kept: true };

/** The checkpoints of a transcription, in the order the pipeline writes them. */
export const TRANSCRIPTION_CHECKPOINT_COMPUTED_KEYS: readonly string[] = [
  TRANSCRIPTION_CREATE_COMPUTED_KEY,
  TRANSCRIPTION_PREPARE_COMPUTED_KEY,
  TRANSCRIPTION_DIARIZE_COMPUTED_KEY,
  TRANSCRIPTION_ASR_COMPUTED_KEY,
  TRANSCRIPTION_SUGGEST_SPEAKERS_COMPUTED_KEY,
  TRANSCRIPTION_EVENT_RECOMMENDATION_COMPUTED_KEY,
];

/** The keys of `computed` among the checkpoints of a transcription. */
export function transcriptionCheckpointKeysOf(computed: Record<string, unknown> | null): string[] {
  return TRANSCRIPTION_CHECKPOINT_COMPUTED_KEYS.filter((key) => computed !== null && Object.hasOwn(computed, key));
}

/** Writes every checkpoint, and one key that is none, on the Files item. */
export async function writeTranscriptionCheckpoints(
  client: PoolClient,
  filesDatabaseId: string,
  fileItemId: string,
): Promise<void> {
  const values: Record<string, unknown> = {
    [TRANSCRIPTION_CREATE_COMPUTED_KEY]: { transcriptItemId: randomUUID() },
    [TRANSCRIPTION_PREPARE_COMPUTED_KEY]: { normalizedBlobId: randomUUID(), durationSeconds: 1380 },
    [TRANSCRIPTION_DIARIZE_COMPUTED_KEY]: [{ speaker: "SPEAKER_00", start: 0, end: 4 }],
    [TRANSCRIPTION_ASR_COMPUTED_KEY]: {
      language: "en",
      chunks: { "0": { text: TRANSCRIPTION_ASR_TEXT, segments: [{ start: 0, end: 4, text: TRANSCRIPTION_ASR_TEXT }] } },
    },
    [TRANSCRIPTION_SUGGEST_SPEAKERS_COMPUTED_KEY]: { proposedSpeakers: [], eventId: null, candidateIds: [] },
    [TRANSCRIPTION_EVENT_RECOMMENDATION_COMPUTED_KEY]: {
      recommendedEventId: null,
      reason: TRANSCRIPTION_RECOMMENDATION_REASON,
    },
    [UNRELATED_COMPUTED_KEY]: UNRELATED_COMPUTED_VALUE,
  };
  for (const [key, value] of Object.entries(values))
    await writeComputed(client, filesDatabaseId, fileItemId, key, value);
}
