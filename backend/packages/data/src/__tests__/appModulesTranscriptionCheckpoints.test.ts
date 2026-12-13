import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { runInTenant } from "@alldots/shared";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { PERSON_READER, type DatabaseReader } from "../agentGrants/agentDatabaseAccess.js";
import { createBlob } from "../blobs/blobsStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError } from "../errors.js";
import { seedSystem } from "../seed/seedSystem.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { createTestProjectItem } from "../testSupport/projectFixtures.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../testSupport/testDb.js";
import {
  TRANSCRIPTION_ASR_TEXT,
  TRANSCRIPTION_CHECKPOINT_COMPUTED_KEYS,
  UNRELATED_COMPUTED_KEY,
  UNRELATED_COMPUTED_VALUE,
  transcriptionCheckpointKeysOf,
  writeTranscriptionCheckpoints,
} from "../testSupport/transcriptionCheckpointFixtures.js";
import type { ItemRow } from "../types.js";

// The pipeline keeps its checkpoints in `computed` of the Files item of a recording: the raw result of speech
// recognition, the speaker turns, the candidates of the speakers and the reason of an Event recommendation. Files is
// an open database and a recording that was transcribed has no relation edge to its transcript, so the Files item stays
// visible while the `transcripts` app module is off, and its checkpoints are left out of what every reader is served.
// The stored value is not changed and the pipeline reads it without a reader.

const SEEDING_TIMEOUT_MS = 180_000;

const computedSchema = z.record(z.string(), z.unknown());
const conflictDetailsSchema = z.object({ current: z.object({ computed: computedSchema }) });

let admin: Pool;
let runtime: Pool;
let tenantId: string;
let cp: ChokePoint;
let filesDatabaseId: string;
let projectId: string;
let curatedViewId: string;
let transcribedId: string;
let plainId: string;

const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(tenantId, fn);

const setModules = (modules: { transcripts?: boolean; books?: boolean; movies?: boolean; recipes?: boolean }) =>
  setAppModulesForTest(runtime, tenantId, modules);

/** A standalone audio Files item, which has no relation edge, so no app module hides it as a satellite. */
async function createRecording(withCheckpoints: boolean): Promise<string> {
  return inTenant(() =>
    withTransaction(runtime, async (client) => {
      const blob = await createBlob(client, {
        mimeType: "audio/mpeg",
        byteSize: 1024,
        storageKey: `blobs/${randomUUID()}`,
      });
      const file = await createItemWithClient(client, {
        databaseId: filesDatabaseId,
        properties: { name: "recording", file: { blobId: blob.id } },
      });
      if (withCheckpoints) await writeTranscriptionCheckpoints(client, filesDatabaseId, file.id);
      return file.id;
    }),
  );
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  runtime = await createRuntimeRolePool(admin, "alldots_data");
  tenantId = await createTestTenant(admin);
  await runInTenant(tenantId, () => seedSystem(runtime, createViewTypeRegistry()));
  cp = createChokePoint(runtime);
  const files = await inTenant(() => withTransaction(runtime, (client) => getDatabaseByModuleId(client, "files")));
  if (!files) throw new Error("The Files database was not seeded");
  filesDatabaseId = files.id;
  projectId = await inTenant(() => createTestProjectItem(runtime));
  transcribedId = await createRecording(true);
  plainId = await createRecording(false);
  const curated = await inTenant(() =>
    cp.createView({ type: "list", name: "Recordings", config: { membership: "manual" } }),
  );
  curatedViewId = curated.id;
  for (const itemId of [transcribedId, plainId]) {
    await inTenant(() => cp.addViewItem({ viewId: curatedViewId, itemId, actor: { type: "user" } }));
  }
}, SEEDING_TIMEOUT_MS);

afterAll(async () => {
  await runtime?.end();
  await admin?.end();
});

/** The reader and the writer of one kind of caller; the agent's project exists only once the world is seeded. */
interface ReaderCase {
  name: string;
  reader: () => DatabaseReader;
  writer: () => WriterIdentity;
  isPerson?: true;
}

const READERS: ReaderCase[] = [
  { name: "the person", reader: () => PERSON_READER, writer: () => ({ writerKind: "user" }), isPerson: true },
  {
    name: "an external client",
    reader: () => ({ externalClient: true }),
    writer: () => ({ writerKind: "agent", externalClient: true }),
  },
  {
    name: "an agent's project",
    reader: () => projectId,
    writer: () => ({ writerKind: "agent", agentProjectItemId: projectId }),
  },
];

/** What a read of the Files items answers: the `computed` of the item `id` as `caller` is served it. */
type Read = (caller: ReaderCase, id: string) => Promise<ItemRow["computed"] | null>;

const computedOf = (items: readonly ItemRow[], id: string): ItemRow["computed"] | null =>
  items.find((item) => item.id === id)?.computed ?? null;

const READS: Array<{ name: string; read: Read; personOnly?: true }> = [
  {
    name: "findItem",
    read: async (caller, id) => (await inTenant(() => cp.findItem(id, undefined, caller.reader())))?.computed ?? null,
  },
  {
    name: "getItem",
    read: async (caller, id) =>
      (await inTenant(() => cp.getItem(filesDatabaseId, id, undefined, caller.reader())))?.computed ?? null,
  },
  {
    name: "getItemPath",
    personOnly: true,
    read: async (_caller, id) =>
      (await inTenant(() => cp.getItemPath(id, undefined, PERSON_READER))).at(-1)?.computed ?? null,
  },
  {
    name: "listItems",
    read: async (caller, id) =>
      computedOf((await inTenant(() => cp.listItems(filesDatabaseId, { reader: caller.reader() }))).items, id),
  },
  {
    name: "queryDatabaseItems",
    read: async (caller, id) =>
      computedOf(
        (await inTenant(() => cp.queryDatabaseItems(filesDatabaseId, {}, undefined, caller.reader()))).items,
        id,
      ),
  },
  {
    name: "queryViewItems of a curated view",
    read: async (caller, id) =>
      computedOf((await inTenant(() => cp.queryViewItems(curatedViewId, {}, undefined, caller.reader()))).items, id),
  },
  {
    name: "the response of an update",
    read: async (caller, id) =>
      (
        await inTenant(() =>
          cp.updateItem(
            { databaseId: filesDatabaseId, itemId: id, propertiesPatch: { name: "recording" } },
            undefined,
            undefined,
            caller.writer(),
          ),
        )
      ).computed,
  },
  {
    name: "the current item of a version conflict",
    read: async (caller, id) => {
      const failure = await inTenant(() =>
        cp.updateItem(
          { databaseId: filesDatabaseId, itemId: id, propertiesPatch: { name: "recording" }, ifVersion: "stale" },
          undefined,
          undefined,
          caller.writer(),
        ),
      ).then(
        () => null,
        (error: unknown) => error,
      );
      if (!(failure instanceof ConflictError)) throw new Error("The stale update was not refused as a conflict");
      return conflictDetailsSchema.parse(failure.details).current.computed;
    },
  },
];

/** What the pipeline reads: the stored row, with no reader. */
const storedComputed = (id: string) =>
  inTenant(() => withTransaction(runtime, (client) => getItemById(client, filesDatabaseId, id))).then((item) => {
    if (!item) throw new Error(`Files item ${id} is missing`);
    return item.computed;
  });

describe.each(READERS.map((caller) => [caller.name, caller] as const))(
  "the transcription checkpoints of a Files item as %s reads it",
  (_name, caller) => {
    const reads = READS.filter((read) => read.personOnly === undefined || caller.isPerson === true);

    it.each(reads.map((read) => [read.name, read] as const))(
      "%s: holds every checkpoint and the text while transcripts is on, none of them while it is off, and every one again once it is on",
      async (_readName, { read }) => {
        await setModules({ transcripts: true });
        const opened = await read(caller, transcribedId);
        await setModules({ transcripts: false });
        const closed = await read(caller, transcribedId);
        const closedPlain = await read(caller, plainId);
        const pipelineRead = await storedComputed(transcribedId);
        await setModules({ transcripts: true });
        const reopened = await read(caller, transcribedId);

        expect(transcriptionCheckpointKeysOf(opened)).toEqual(TRANSCRIPTION_CHECKPOINT_COMPUTED_KEYS);
        expect(JSON.stringify(opened)).toContain(TRANSCRIPTION_ASR_TEXT);
        // The item is still served, with what is not a checkpoint of the app module.
        expect(closed).not.toBeNull();
        expect(transcriptionCheckpointKeysOf(closed)).toEqual([]);
        expect(closed).toHaveProperty(UNRELATED_COMPUTED_KEY, UNRELATED_COMPUTED_VALUE);
        expect(JSON.stringify(closed)).not.toContain("SENTINEL");
        expect(closedPlain).toEqual({});
        // The pipeline reads the row itself, and switching the app module on again restores everything unrecomputed.
        expect(transcriptionCheckpointKeysOf(pipelineRead)).toEqual(TRANSCRIPTION_CHECKPOINT_COMPUTED_KEYS);
        expect(reopened).toEqual(opened);
      },
    );
  },
);

describe("the transcription checkpoints of a Files item", () => {
  it("are served while only Books, Movies and Recipes are off, and left out only for the person's Transcripts switch", async () => {
    await setModules({ transcripts: true, books: false, movies: false, recipes: false });

    const read = await inTenant(() => cp.findItem(transcribedId, undefined, PERSON_READER));

    expect(transcriptionCheckpointKeysOf(read?.computed ?? null)).toEqual(TRANSCRIPTION_CHECKPOINT_COMPUTED_KEYS);

    await setModules({ transcripts: false, books: true, movies: true, recipes: true });

    const closed = await inTenant(() => cp.findItem(transcribedId, undefined, PERSON_READER));

    expect(closed).not.toBeNull();
    expect(transcriptionCheckpointKeysOf(closed?.computed ?? null)).toEqual([]);
  });

  it("are read without a reader, as the pipeline reads them, while transcripts is off", async () => {
    await setModules({ transcripts: false });

    const system = await inTenant(() => cp.findItem(transcribedId));

    expect(transcriptionCheckpointKeysOf(system?.computed ?? null)).toEqual(TRANSCRIPTION_CHECKPOINT_COMPUTED_KEYS);
  });
});
