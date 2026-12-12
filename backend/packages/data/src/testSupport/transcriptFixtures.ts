import type { Pool, PoolClient } from "pg";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { writeComputed } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import {
  TRANSCRIPT_MEETING_NOTES_COMPUTED_KEY,
  TRANSCRIPT_SEGMENTS_COMPUTED_KEY,
} from "../transcription/transcriptionComputedKeys.js";
import { TRANSCRIPTION_OWNER_PROCESS } from "../transcription/transcriptionJob.js";
import type { ItemRow } from "../types.js";

export interface TranscriptSegmentRecord {
  speaker: string;
  text: string;
  startsAt: number;
  endsAt: number;
}

/** What a test says about a transcript; every field is left out of the item when it is not given. */
export interface TranscriptRecord {
  /** The title the person gave it. */
  name?: string;
  /** The person's own notes on it. */
  notes?: string;
  /** The fields below belong to the transcription process. */
  status?: string;
  date?: string;
  link?: string;
  segments?: readonly TranscriptSegmentRecord[];
  meetingNotes?: unknown;
}

const PIPELINE_FIELDS = ["status", "date", "link"] as const;

/** The segments and meeting notes of a transcript, written as the pipeline writes them: as computed values. */
export async function writeTranscriptContent(
  client: PoolClient,
  transcriptsDatabaseId: string,
  transcriptId: string,
  content: Pick<TranscriptRecord, "segments" | "meetingNotes">,
): Promise<void> {
  if (content.segments !== undefined) {
    await writeComputed(
      client,
      transcriptsDatabaseId,
      transcriptId,
      TRANSCRIPT_SEGMENTS_COMPUTED_KEY,
      content.segments,
    );
  }
  if (content.meetingNotes !== undefined) {
    await writeComputed(
      client,
      transcriptsDatabaseId,
      transcriptId,
      TRANSCRIPT_MEETING_NOTES_COMPUTED_KEY,
      content.meetingNotes,
    );
  }
}

/**
 * A Transcripts item the way the pipeline leaves it: the system-owned fields are written as the transcription process
 * writes them, and the segments and meeting notes are the computed values of the item. Runs in the ambient tenant scope
 * and goes through the choke point as the system writer, which a closed database does not refuse, so it works while the
 * `transcripts` app module is off.
 */
export function createTranscriptRecord(
  pool: Pool,
  transcriptsDatabaseId: string,
  record: TranscriptRecord = {},
): Promise<ItemRow> {
  const { segments, meetingNotes, ...fields } = record;
  const properties = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
  const allowedSystemKeys = PIPELINE_FIELDS.filter((key) => key in properties);
  return withTransaction(pool, async (client) => {
    const item = await createItemWithClient(
      client,
      { databaseId: transcriptsDatabaseId, properties },
      { allowedSystemKeys, systemOwnerProcess: TRANSCRIPTION_OWNER_PROCESS },
    );
    await writeTranscriptContent(client, transcriptsDatabaseId, item.id, { segments, meetingNotes });
    return item;
  });
}
