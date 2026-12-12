import type { PoolClient } from "pg";
import { assertDatabaseAppModuleOpen, isDatabaseAppModuleClosed } from "../chokePoint/databaseGuards.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { NotFoundError } from "../errors.js";
import { TRANSCRIPTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { DatabaseRow } from "../types.js";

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
 * For a request that asks for a transcription to be made: while the `transcripts` app module is off it is refused with
 * 403 `app_module_disabled`, as every requested write to a closed database is, before it reads or writes anything. The
 * switch rows are taken as `openTranscriptsDatabase` takes them. A tenant without the database answers 404.
 */
export async function assertTranscriptsAppModuleOpen(client: PoolClient): Promise<void> {
  const database = await getDatabaseByModuleId(client, TRANSCRIPTS_MODULE_ID);
  if (!database) throw new NotFoundError(`Database for module '${TRANSCRIPTS_MODULE_ID}' not found`);
  await assertDatabaseAppModuleOpen(client, database.id);
}
