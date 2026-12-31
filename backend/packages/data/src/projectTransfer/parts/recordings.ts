// The part `recordings` of a shared project: the transcripts of its projects and of their events, the recordings they
// were made from, and the state of the transcription, so that what was transcribed is not transcribed and paid again.
import type { PoolClient } from "pg";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { FILES_MODULE_ID, TRANSCRIPTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import {
  TRANSCRIPT_DURATION_SECONDS_COMPUTED_KEY,
  TRANSCRIPT_FINALIZED_AT_COMPUTED_KEY,
  TRANSCRIPT_LANGUAGE_COMPUTED_KEY,
  TRANSCRIPT_MEETING_NOTES_COMPUTED_KEY,
  TRANSCRIPT_SEGMENTS_COMPUTED_KEY,
  TRANSCRIPTION_ASR_COMPUTED_KEY,
  TRANSCRIPTION_CREATE_COMPUTED_KEY,
  TRANSCRIPTION_DIARIZE_COMPUTED_KEY,
  TRANSCRIPTION_EVENT_RECOMMENDATION_COMPUTED_KEY,
  TRANSCRIPTION_SUGGEST_SPEAKERS_COMPUTED_KEY,
} from "../../transcription/transcriptionComputedKeys.js";
import {
  enqueueTranscriptionCreate,
  enqueueTranscriptionJob,
  listOpenTranscriptionJobs,
  readTranscriptionSourceFileItemId,
  type OpenTranscriptionJob,
} from "../../transcription/transcriptionJob.js";
import type { TransferHalf } from "../moveBetweenOwnTenants.js";
import { insertRows, requireRowCount, takeRows } from "../movedRows.js";
import { insertParkedRows } from "../parkedRowsStore.js";
import type { ReadParked } from "../parkedRowsStore.js";
import type { ProjectSet } from "../projectSet.js";
import { requireDatabaseId, type SystemSchema } from "../systemSchema.js";
import { NotPreparedError } from "../transferStorage.js";
import type { PartInsert, PartReturn, TransferPart } from "./part.js";

/** How long a move waits for a transcription that runs before it goes on from the run's last checkpoint. */
const RUNNING_WAIT_MINUTES = 10;

/** The keys that cross as they are; `prepare` crosses with its files, which have other blob ids there. */
const CROSSING_KEYS = [
  TRANSCRIPTION_CREATE_COMPUTED_KEY,
  TRANSCRIPTION_DIARIZE_COMPUTED_KEY,
  TRANSCRIPTION_ASR_COMPUTED_KEY,
  TRANSCRIPT_SEGMENTS_COMPUTED_KEY,
  TRANSCRIPT_LANGUAGE_COMPUTED_KEY,
  TRANSCRIPT_MEETING_NOTES_COMPUTED_KEY,
  TRANSCRIPT_DURATION_SECONDS_COMPUTED_KEY,
  TRANSCRIPT_FINALIZED_AT_COMPUTED_KEY,
];

/** The keys that quote other events and people of the owner. */
const PARKED_KEYS = [TRANSCRIPTION_SUGGEST_SPEAKERS_COMPUTED_KEY, TRANSCRIPTION_EVENT_RECOMMENDATION_COMPUTED_KEY];

const ids = (rows: readonly { id: string }[]): string[] => rows.map((row) => row.id);

/**
 * The transcripts that belong to the project because one of `itemIds` does, a project's own and those of an event that
 * have no project, with their recordings; and the recordings not transcribed yet that were uploaded to them.
 */
async function relatedRecordings(
  client: PoolClient,
  schema: SystemSchema,
  itemIds: readonly string[],
): Promise<string[]> {
  const projectTranscripts = schema.properties.get("projects.transcripts")?.definition?.id ?? null;
  const transcriptEvent = schema.properties.get("transcripts.event")?.definition?.id ?? null;
  const transcriptsDatabaseId = requireDatabaseId(schema, TRANSCRIPTS_MODULE_ID);
  const { rows: transcripts } = await client.query<{ id: string; link: unknown }>(
    `SELECT transcript.id, transcript.properties->'link' AS link FROM items transcript
      WHERE transcript.tenant_id = app_tenant_default() AND transcript.database_id = $2 AND transcript.deleted_at IS NULL
        AND (EXISTS (SELECT 1 FROM item_relations edge WHERE edge.tenant_id = transcript.tenant_id
                       AND edge.relation_definition_id = $3 AND edge.item_a = ANY($1::uuid[]) AND edge.item_b = transcript.id)
          OR EXISTS (SELECT 1 FROM item_relations edge WHERE edge.tenant_id = transcript.tenant_id
                       AND edge.relation_definition_id = $4 AND transcript.id IN (edge.item_a, edge.item_b)
                       AND (edge.item_a = ANY($1::uuid[]) OR edge.item_b = ANY($1::uuid[])))
             AND NOT EXISTS (SELECT 1 FROM item_relations own WHERE own.tenant_id = transcript.tenant_id
                               AND own.relation_definition_id = $3 AND own.item_b = transcript.id))`,
    [itemIds, transcriptsDatabaseId, projectTranscripts, transcriptEvent],
  );
  const sources = transcripts.map((row) => readTranscriptionSourceFileItemId(row.link)).filter((id) => id !== null);
  const { rows: files } = await client.query<{ id: string }>(
    `SELECT file.id FROM items file
      WHERE file.tenant_id = app_tenant_default() AND file.database_id = $2 AND file.deleted_at IS NULL
        AND (file.id = ANY($3::uuid[])
          OR EXISTS (SELECT 1 FROM recording_requests r WHERE r.tenant_id = file.tenant_id AND r.file_item_id = file.id
                       AND (r.project_item_id = ANY($1::uuid[])
                         OR r.project_item_id IS NULL AND r.event_item_id = ANY($1::uuid[])))
             AND NOT EXISTS (SELECT 1 FROM items transcript
                              WHERE transcript.tenant_id = file.tenant_id AND transcript.database_id = $4
                                AND transcript.deleted_at IS NULL
                                AND transcript.properties->>'link' = 'alldots://items/' || file.id::text))`,
    [itemIds, requireDatabaseId(schema, FILES_MODULE_ID), sources, transcriptsDatabaseId],
  );
  return ids([...transcripts, ...files]);
}

interface Computed {
  id: string;
  computed: Record<string, unknown>;
}

interface Recordings {
  computed: readonly Computed[];
  requests: readonly string[];
  states: readonly string[];
  automation: readonly string[];
  jobs: readonly OpenTranscriptionJob[];
}

/** Takes the rows of the items that move; a transcription that runs holds the move for a while. */
async function takeRecordings({ client, transfer }: TransferHalf, itemIds: readonly string[]): Promise<Recordings> {
  const jobs = await listOpenTranscriptionJobs(client, itemIds);
  if (jobs.some((job) => job.running) && (await isYoungerThanTheWait(client, transfer.id))) {
    throw new NotPreparedError("a transcription runs");
  }
  const { rows: computed } = await client.query<Computed>(
    `SELECT id, computed FROM items
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND computed <> '{}'::jsonb`,
    [itemIds],
  );
  return {
    computed,
    jobs,
    requests: await takeRows(client, "recording_requests", "x.file_item_id = ANY($1::uuid[])", [itemIds]),
    states: await takeRows(client, "transcript_action_item_states", "x.transcript_item_id = ANY($1::uuid[])", [
      itemIds,
    ]),
    automation: await takeRows(client, "item_automation", "x.item_id = ANY($1::uuid[])", [itemIds]),
  };
}

async function isYoungerThanTheWait(client: PoolClient, transferId: string): Promise<boolean> {
  const { rows } = await client.query<{ young: boolean }>(
    "SELECT created_at > now() - make_interval(mins => $2) AS young FROM project_transfers WHERE id = $1",
    [transferId, RUNNING_WAIT_MINUTES],
  );
  return rows[0]?.young === true;
}

/** Of the items, those something was recorded about: a request, a checkpoint that crosses or an open job. */
export async function listRecordedItemIds(client: PoolClient, itemIds: readonly string[]): Promise<Set<string>> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND computed ?| $2::text[]
     UNION
     SELECT file_item_id FROM recording_requests
      WHERE tenant_id = app_tenant_default() AND file_item_id = ANY($1::uuid[])`,
    [itemIds, CROSSING_KEYS],
  );
  const jobs = await listOpenTranscriptionJobs(client, itemIds);
  return new Set([...ids(rows), ...jobs.map((job) => job.fileItemId)]);
}

const pick = (computed: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(computed).filter(([key]) => keys.includes(key)));

async function addComputed(client: PoolClient, values: readonly Computed[]): Promise<void> {
  for (const { id, computed } of values) {
    if (Object.keys(computed).length === 0) continue;
    const result = await client.query(
      "UPDATE items SET computed = computed || $2::jsonb WHERE tenant_id = app_tenant_default() AND id = $1",
      [id, JSON.stringify(computed)],
    );
    requireRowCount(result, 1, "the computed values of a moved item");
  }
}

/** The runs that were still to come, from their checkpoints. */
async function queueAgain(client: PoolClient, jobs: readonly OpenTranscriptionJob[]): Promise<void> {
  for (const { fileItemId, kind } of jobs) {
    if (kind === "create") await enqueueTranscriptionCreate(client, { fileItemId });
    else await enqueueTranscriptionJob(client, { fileItemId });
  }
}

/** Puts the rows into the tenant in scope; `owner` is the SQL of the person of an action item there. */
async function insertRecordings(
  client: PoolClient,
  taken: Recordings,
  itemIds: readonly string[],
  people: ReadonlyMap<string, string>,
  owner: string,
): Promise<void> {
  await addComputed(
    client,
    taken.computed.map(({ id, computed }) => ({ id, computed: pick(computed, CROSSING_KEYS) })),
  );
  // The column is interpolated: its type is the closed list of what can be.
  const here = (column: "project_item_id" | "event_item_id" | "task_item_id") =>
    `CASE WHEN x."${column}" = ANY($2::uuid[]) THEN x."${column}" END`;
  await insertRows(
    client,
    "recording_requests",
    taken.requests,
    { project_item_id: here("project_item_id"), event_item_id: here("event_item_id") },
    [itemIds],
  );
  await insertRows(
    client,
    "transcript_action_item_states",
    taken.states,
    { task_item_id: here("task_item_id"), owner_person_id: owner },
    [itemIds, JSON.stringify(Object.fromEntries(people))],
  );
  await insertRows(client, "item_automation", taken.automation);
  await queueAgain(client, taken.jobs);
}

async function takeForSpace(half: TransferHalf, set: ProjectSet): Promise<PartInsert> {
  const { client, transfer } = half;
  await parkRequests(client, transfer.spaceTenantId, set.itemIds);
  await parkActionItemLinks(client, transfer.spaceTenantId, set.itemIds);
  const taken = await takeRecordings(half, set.itemIds);
  await insertParkedRows(
    client,
    transfer.spaceTenantId,
    "items",
    taken.computed
      .map(({ id, computed }) => ({ id, computed: pick(computed, PARKED_KEYS) }))
      .filter(({ computed }) => Object.keys(computed).length > 0)
      .map((row) => ({ itemId: row.id, row: JSON.stringify(row) })),
  );
  await detachFromWhatStays(client, set.itemIds);
  return async (target, copies) => {
    // A person that neither moved nor was copied is not there.
    await insertRecordings(target.client, taken, set.itemIds, copies, `($3::jsonb ->> x.owner_person_id::text)::uuid`);
  };
}

/**
 * Keeps what a recording request is about to lose: a moved one the project or Event that stays, one that stays the
 * moved project or Event.
 */
async function parkRequests(client: PoolClient, spaceTenantId: string, itemIds: readonly string[]) {
  const { rows } = await client.query<{ file_item_id: string }>(
    `SELECT file_item_id,
            CASE WHEN (file_item_id = ANY($1::uuid[])) <> (project_item_id = ANY($1::uuid[]))
                 THEN project_item_id END AS project_item_id,
            CASE WHEN (file_item_id = ANY($1::uuid[])) <> (event_item_id = ANY($1::uuid[]))
                 THEN event_item_id END AS event_item_id
       FROM recording_requests
      WHERE tenant_id = app_tenant_default() AND CASE WHEN file_item_id = ANY($1::uuid[])
              THEN NOT (project_item_id = ANY($1::uuid[])) OR NOT (event_item_id = ANY($1::uuid[]))
              ELSE project_item_id = ANY($1::uuid[]) OR event_item_id = ANY($1::uuid[]) END
      FOR UPDATE`,
    [itemIds],
  );
  await insertParkedRows(
    client,
    spaceTenantId,
    "recording_requests",
    rows.map((row) => ({ itemId: row.file_item_id, row: JSON.stringify(row) })),
  );
}

/**
 * Keeps what the action items are about to lose: of a moved transcript the task that stays and the person the space gets
 * no copy of, of one that stays the task that moves.
 */
async function parkActionItemLinks(client: PoolClient, spaceTenantId: string, itemIds: readonly string[]) {
  const { rows } = await client.query<{ transcript_item_id: string }>(
    `SELECT s.transcript_item_id, s.action_item_id,
            CASE WHEN (s.transcript_item_id = ANY($1::uuid[])) <> (s.task_item_id = ANY($1::uuid[]))
                 THEN s.task_item_id END AS task_item_id,
            CASE WHEN s.transcript_item_id = ANY($1::uuid[]) AND NOT (s.owner_person_id = ANY($1::uuid[]))
                  AND NOT EXISTS (SELECT 1 FROM item_relations edge WHERE edge.tenant_id = s.tenant_id
                        AND (edge.item_a = s.owner_person_id AND edge.item_b = ANY($1::uuid[])
                          OR edge.item_b = s.owner_person_id AND edge.item_a = ANY($1::uuid[])))
                 THEN s.owner_person_id END AS owner_person_id
       FROM transcript_action_item_states s
      WHERE s.tenant_id = app_tenant_default()
        AND (s.transcript_item_id = ANY($1::uuid[]) OR s.task_item_id = ANY($1::uuid[]))
      FOR UPDATE OF s`,
    [itemIds],
  );
  await insertParkedRows(
    client,
    spaceTenantId,
    "transcript_action_item_states",
    rows.map((row) => ({ itemId: row.transcript_item_id, row: JSON.stringify(row) })),
  );
}

/** What stays with the owner names no moved item. */
async function detachFromWhatStays(client: PoolClient, itemIds: readonly string[]) {
  await client.query(
    `UPDATE recording_requests SET
        project_item_id = CASE WHEN project_item_id = ANY($1::uuid[]) THEN NULL ELSE project_item_id END,
        event_item_id = CASE WHEN event_item_id = ANY($1::uuid[]) THEN NULL ELSE event_item_id END
      WHERE tenant_id = app_tenant_default() AND (project_item_id = ANY($1::uuid[]) OR event_item_id = ANY($1::uuid[]))`,
    [itemIds],
  );
  await client.query(
    `UPDATE transcript_action_item_states SET task_item_id = NULL
      WHERE tenant_id = app_tenant_default() AND task_item_id = ANY($1::uuid[])`,
    [itemIds],
  );
}

/** Gives what was parked back to the rows that have nothing in its place, where its item is there again. */
async function restoreParkedLinks(client: PoolClient, read: ReadParked): Promise<void> {
  const here = "(SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ";
  for (const row of await read("recording_requests")) {
    await client.query(
      `UPDATE recording_requests SET project_item_id = coalesce(project_item_id, ${here}$2)),
          event_item_id = coalesce(event_item_id, ${here}$3))
        WHERE tenant_id = app_tenant_default() AND file_item_id = $1`,
      [row.file_item_id, row.project_item_id, row.event_item_id],
    );
  }
  for (const row of await read("transcript_action_item_states")) {
    await client.query(
      `UPDATE transcript_action_item_states SET task_item_id = coalesce(task_item_id, ${here}$3)),
          owner_person_id = coalesce(owner_person_id, ${here}$4))
        WHERE tenant_id = app_tenant_default() AND transcript_item_id = $1 AND action_item_id = $2`,
      [row.transcript_item_id, row.action_item_id, row.task_item_id ?? null, row.owner_person_id ?? null],
    );
  }
}

async function takeForOwner(
  half: TransferHalf,
  itemIds: readonly string[],
  _space: SystemSchema,
  ofSet: boolean,
): Promise<PartReturn> {
  const taken = await takeRecordings(half, itemIds);
  // What stays in a space that goes on names a moved item no longer.
  if (ofSet) await detachFromWhatStays(half.client, itemIds);
  return async ({ client }, ids, read) => {
    // A person who does not come along is assigned to nothing there.
    const mapped = `($3::jsonb ->> x.owner_person_id::text)::uuid`;
    const own = ofSet ? mapped : `coalesce(${mapped}, x.owner_person_id)`;
    await insertRecordings(client, taken, itemIds, ids, own);
    const parked = await read("items");
    // What was parked for an item that was purged in the space has nowhere to go back to.
    const returned = new Set(itemIds);
    await addComputed(
      client,
      parked.flatMap(({ id, computed }) => (computed && returned.has(id) ? [{ id, computed }] : [])),
    );
    await restoreParkedLinks(client, read);
  };
}

export const recordingsPart: TransferPart = {
  name: "recordings",
  classes: {
    tables: {
      recording_requests: {
        class: "moves",
        columns: { file_item_id: "item", event_item_id: "item", project_item_id: "item" },
      },
      transcript_action_item_states: {
        class: "moves",
        columns: { transcript_item_id: "item", task_item_id: "item", owner_person_id: "item" },
      },
      item_automation: { class: "moves", columns: { item_id: "item" }, keys: { item_automation_pkey: "rowMoves" } },
    },
    computed: {
      "files.create": { holds: ["item"], writer: "transcription/recordingIntake.ts#recordRecordingIntake" },
      "files.diarize": [],
      "files.asr": [],
      "transcripts.segments": [],
      "transcripts.language": [],
      "transcripts.meetingNotes": [],
      "transcripts.durationSeconds": [],
      "transcripts.finalizedAt": [],
    },
    tasks: {
      [CORE_TASK_NAMES.TRANSCRIPTION_JOB]: "part",
      [CORE_TASK_NAMES.TRANSCRIPTION_CREATE]: "part",
      [CORE_TASK_NAMES.TRANSCRIPT_CARD_RECOMPUTE]: "stays",
      // A space asks for no speakers, so a waiting run has nothing to do there.
      [CORE_TASK_NAMES.TRANSCRIPT_SPEAKER_SUGGESTION]: "ends",
    },
  },
  related: (client, { itemIds, schema }) => relatedRecordings(client, schema, itemIds),
  take: takeForSpace,
  takeBack: takeForOwner,
};
