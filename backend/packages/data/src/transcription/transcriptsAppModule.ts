import type { PoolClient } from "pg";
import { appModuleClosedSql } from "../appModules/closedAppModuleDatabases.js";
import type { ClosedComputedValueHider } from "../appModules/closedComputedValues.js";
import { assertDatabaseAppModuleOpen, isDatabaseAppModuleClosed } from "../chokePoint/databaseGuards.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { NotFoundError } from "../errors.js";
import { TRANSCRIPTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { DatabaseRow } from "../types.js";
import {
  TRANSCRIPTION_ASR_COMPUTED_KEY,
  TRANSCRIPTION_CREATE_COMPUTED_KEY,
  TRANSCRIPTION_DIARIZE_COMPUTED_KEY,
  TRANSCRIPTION_EVENT_RECOMMENDATION_COMPUTED_KEY,
  TRANSCRIPTION_PREPARE_COMPUTED_KEY,
  TRANSCRIPTION_SUGGEST_SPEAKERS_COMPUTED_KEY,
} from "./transcriptionComputedKeys.js";

function transcriptNotFound(): NotFoundError {
  return new NotFoundError("Transcript not found");
}

/**
 * The Transcripts database for a route of the signed-in person that reads or changes a transcript. While the
 * `transcripts` app module is off the database is closed and does not exist for the person: the route answers the 404
 * `asMissing` builds, before it reads or writes anything. Every route passes the builder of its own answer for a
 * transcript (or Event) that does not exist, so the answer of a closed route has the message and details of that one,
 * not only its status and code; the default is the detail route's. The switch rows are taken `FOR SHARE` in the
 * route's transaction, so a `PATCH /api/app-modules` that disables the app module waits for the route and one that
 * committed first is seen. A tenant without the database answers the same 404.
 */
export async function openTranscriptsDatabase(
  client: PoolClient,
  asMissing: () => NotFoundError = transcriptNotFound,
): Promise<DatabaseRow> {
  const database = await getDatabaseByModuleId(client, TRANSCRIPTS_MODULE_ID);
  if (!database || (await isDatabaseAppModuleClosed(client, database.id))) throw asMissing();
  return database;
}

/**
 * Whether the `transcripts` app module is off, for work that it would start on its own (a transcription job, a
 * recording card) as opposed to a route of the person: that work does not start while it is off, and what already runs
 * finishes. The switch is read without a lock, as the listings read it: a `PATCH /api/app-modules` that commits during
 * the check leaves work that started before it, like a job already queued, so waiting for it would change nothing the
 * person can observe. A tenant without the database counts as off.
 */
export async function isTranscriptsAppModuleClosed(client: PoolClient): Promise<boolean> {
  const { rows } = await client.query<{ closed: boolean }>(
    `SELECT ${appModuleClosedSql("d", "")} AS closed FROM databases d WHERE d.owner_module_id = $1 AND d.system`,
    [TRANSCRIPTS_MODULE_ID],
  );
  return rows[0]?.closed ?? true;
}

/**
 * For a request that asks for a transcription to be made: while the `transcripts` app module is off it is refused with
 * 403 `app_module_disabled`, as every requested write to a closed database is, before it reads or writes anything. The
 * switch rows are taken as `openTranscriptsDatabase` takes them. A tenant without the database answers 404.
 */
export async function assertTranscriptsAppModuleOpen(client: PoolClient): Promise<void> {
  const database = await getDatabaseByModuleId(client, TRANSCRIPTS_MODULE_ID);
  if (!database) throw new NotFoundError(`Database for module '${TRANSCRIPTS_MODULE_ID}' not found`);
  await assertDatabaseAppModuleOpen(client, database.id);
}

/**
 * The pipeline's checkpoints on the Files item of a recording: the transcript it made, the prepared audio, the speaker
 * turns, the raw result of speech recognition (the text), the candidates of the speakers and the reason of an Event
 * recommendation.
 */
const TRANSCRIPTION_CHECKPOINT_KEYS: readonly string[] = [
  TRANSCRIPTION_CREATE_COMPUTED_KEY,
  TRANSCRIPTION_PREPARE_COMPUTED_KEY,
  TRANSCRIPTION_DIARIZE_COMPUTED_KEY,
  TRANSCRIPTION_ASR_COMPUTED_KEY,
  TRANSCRIPTION_SUGGEST_SPEAKERS_COMPUTED_KEY,
  TRANSCRIPTION_EVENT_RECOMMENDATION_COMPUTED_KEY,
];

/**
 * The Files item of a recording is an item of an open database that no relation edge ties to the transcript, so it
 * stays visible while the `transcripts` app module is off. Its checkpoints hold what the app module hides, so they are
 * left out of what a reader is served, whoever it is, and the stored value is untouched, so switching the app module on
 * gives them back. The switch is read without a lock, as the listings read it.
 */
export const transcriptionCheckpointsHider: ClosedComputedValueHider = {
  carries: (computed) => TRANSCRIPTION_CHECKPOINT_KEYS.some((key) => Object.hasOwn(computed, key)),

  async hide(client, computedValues) {
    if (!(await isTranscriptsAppModuleClosed(client))) return [...computedValues];
    return computedValues.map((computed) =>
      Object.fromEntries(Object.entries(computed).filter(([key]) => !TRANSCRIPTION_CHECKPOINT_KEYS.includes(key))),
    );
  },
};
