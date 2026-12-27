import "../domainWriteHooks.js";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { PERSON_READER } from "../agentGrants/agentDatabaseAccess.js";
import { APP_MODULES_WITH_DATABASES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { setAppModules } from "../appModules/appModulesStore.js";
import { isAppModuleSatellite } from "../appModules/closedAppModuleDatabases.js";
import {
  ingestUploadedFile,
  ingestUploadedFileWithTransaction,
  type IngestUploadedFileInput,
  type IngestUploadedFileResult,
} from "../blobs/fileUploadStore.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { insertInboxAttachments } from "../inbox/inboxAttachmentsStore.js";
import { createInboxItemWithClient } from "../inbox/inboxStore.js";
import { moveAttachmentIntoFiles } from "../inbox/proposalSteps.js";
import { listProposalOptions, type ProposalOption, type ProposalOptionField } from "../inbox/proposalOptions.js";
import type { BlobStorageWriter } from "../mail/blobStorage.js";
import { INBOX_MODULE_ID, PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import {
  APP_MODULES_WITHOUT_SYSTEM_PROJECT,
  seedAppModuleLeakData,
  seedAppModuleLeakWorld,
  systemOf,
  type AppModuleLeakData,
  type AppModuleLeakWorld,
} from "../testSupport/appModuleLeakFixtures.js";
import { actWhileHeld } from "../testSupport/lockWaitFixtures.js";
import {
  allAppModules,
  createRuntimeRolePool,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../testSupport/testDb.js";
import {
  TRANSCRIPTION_ASR_TEXT,
  TRANSCRIPTION_CHECKPOINT_COMPUTED_KEYS,
  transcriptionCheckpointKeysOf,
  writeTranscriptionCheckpoints,
} from "../testSupport/transcriptionCheckpointFixtures.js";

// Reads that answer the person and name what a disabled app module hides, although none is a plain read of its
// database: the choices the proposal picker offers for a page, and the lookup that decides whether bytes already held
// by a Files item are a new file, for an upload and for an Inbox attachment that is moved into Files. What hangs under
// the item is read and written through the leak matrix (`appModulesLeakMatrixHarness.ts`).

const SEEDING_TEST_TIMEOUT_MS = 300_000;
const CASE_TEST_TIMEOUT_MS = 60_000;
const ALL_ON = allAppModules(true);

let adminPool: Pool;
let dataPool: Pool;
let world: AppModuleLeakWorld;
const fixtures = new Map<AppModuleKey, AppModuleLeakData>();

const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(world.tenantId, fn);

class RolledBack<T> extends Error {
  constructor(readonly value: T) {
    super("The transaction is only observed");
  }
}

const inTransaction = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  inTenant(() => withTransaction(dataPool, fn));

/** What `fn` answers in a transaction that is rolled back, so the tenant keeps nothing of what it wrote. */
async function observed<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  try {
    await inTransaction(async (client) => {
      throw new RolledBack(await fn(client));
    });
  } catch (error) {
    if (error instanceof RolledBack) return error.value as T;
    throw error;
  }
  throw new Error("The transaction ended without the rollback");
}
const setModules = (modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> =>
  setAppModulesForTest(dataPool, world.tenantId, modules);

beforeAll(async () => {
  adminPool = getTestPool();
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  await resetDatabase(adminPool);
  world = await seedAppModuleLeakWorld(adminPool, dataPool);
  for (const { key } of APP_MODULES_WITH_DATABASES) fixtures.set(key, await seedAppModuleLeakData(world, key));
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await setModules(ALL_ON);
});

afterAll(async () => {
  await dataPool?.end();
});

/** Keeps what was streamed in memory, so the upload reads the head of the file back as it does from disk. */
class MemoryStorage implements BlobStorageWriter {
  readonly bytesByKey = new Map<string, Buffer>();

  async writeStream(storageKey: string, source: Readable): Promise<{ byteSize: number; contentHash: string }> {
    const chunks: Buffer[] = [];
    for await (const chunk of source) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    this.bytesByKey.set(storageKey, bytes);
    return { byteSize: bytes.length, contentHash: createHash("sha256").update(bytes).digest("hex") };
  }

  async delete(storageKey: string): Promise<void> {
    this.bytesByKey.delete(storageKey);
  }

  readStream(storageKey: string, range?: { start: number; end: number }): Readable {
    const bytes = this.bytesByKey.get(storageKey);
    if (!bytes) throw new Error(`no bytes stored for ${storageKey}`);
    return Readable.from([range ? bytes.subarray(range.start, range.end + 1) : bytes]);
  }
}

function leakOf(key: AppModuleKey): AppModuleLeakData {
  const found = fixtures.get(key);
  if (!found) throw new Error(`${key} was not seeded`);
  return found;
}

describe.each(APP_MODULES_WITH_DATABASES)("the app module $key", ({ key }) => {
  describe("the options of the page picker", () => {
    const optionsOf = (cardId: string, field: ProposalOptionField): Promise<ProposalOption[]> =>
      inTenant(() =>
        withTransaction(dataPool, async (client: PoolClient) => {
          const proposals = await getDatabaseByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
          if (!proposals) throw new Error("The proposals database was not seeded");
          return listProposalOptions(
            client,
            { processingProposalsDatabaseId: proposals.id },
            cardId,
            field,
            "en",
            false,
            [],
          );
        }),
      );
    const idsOf = (options: readonly ProposalOption[]): string[] =>
      options.flatMap(({ id }) => (id === null ? [] : [id]));

    it.each([
      ["a card that names no page", (f: AppModuleLeakData) => f.openCard.cardId],
      ["a card that adds to the page of the item's subpage", (f: AppModuleLeakData) => f.pageCard.cardId],
    ])(
      "offers no page of what the app module hides for %s, and every other page as before",
      async (_name, cardOf) => {
        const f = leakOf(key);
        // The subpages of the item and of the satellite, and the pages two steps below the item.
        const hiddenPages = [f.subpage.id, f.satelliteSubpageId, ...f.deepPages.map(({ page }) => page.id)];
        const open = await optionsOf(cardOf(f), "page");
        expect(idsOf(open), "the pages of the app module are offered while it is on").toEqual(
          expect.arrayContaining(hiddenPages),
        );

        await setModules({ [key]: false });
        const closed = await optionsOf(cardOf(f), "page");
        expect(idsOf(closed).filter((id) => hiddenPages.includes(id))).toEqual([]);
        expect(JSON.stringify(closed)).not.toContain(f.subpageTitle);
        expect(JSON.stringify(closed)).not.toContain(f.satelliteSubpageTitle);
        for (const { title } of f.deepPages) expect(JSON.stringify(closed)).not.toContain(title);
        // Everything else is offered exactly as before, in the same order.
        expect(closed).toEqual(open.filter(({ id }) => id === null || !hiddenPages.includes(id)));

        await setModules({ [key]: true });
        expect(await optionsOf(cardOf(f), "page")).toEqual(open);
      },
      CASE_TEST_TIMEOUT_MS,
    );

    it.skipIf(APP_MODULES_WITHOUT_SYSTEM_PROJECT.includes(key))(
      "offers no system project of the app module's database to the MCP projects picker",
      async () => {
        const f = leakOf(key);
        const { project } = systemOf(f);
        const open = await optionsOf(f.openCard.cardId, "mcpProjects");
        expect(idsOf(open), "the system project is offered while the app module is on").toContain(project.id);

        await setModules({ [key]: false });
        const closed = await optionsOf(f.openCard.cardId, "mcpProjects");
        expect(idsOf(closed)).not.toContain(project.id);
        expect(closed).toEqual(open.filter(({ id }) => id !== project.id));

        await setModules({ [key]: true });
        expect(await optionsOf(f.openCard.cardId, "mcpProjects")).toEqual(open);
      },
      CASE_TEST_TIMEOUT_MS,
    );
  });

  describe("an upload of bytes that only a hidden Files item holds", () => {
    /**
     * Uploads of bytes that no other test holds, and the first of them as a Files item whose only link leads to the
     * app module's item, the way a file attached to an item of the app module is.
     */
    async function uploadsOfAHeldFile(name: string) {
      const f = leakOf(key);
      const storage = new MemoryStorage();
      const bytes = Buffer.from(`Leak upload of ${key} ${f.title} ${name}`);
      const input = (): IngestUploadedFileInput => ({
        filesDatabaseId: world.files.id,
        filename: "scan.txt",
        contentType: "text/plain",
        source: Readable.from([bytes]),
        storageKeyPrefix: "files",
        maxBytes: 1024,
        storage,
      });
      const upload = (): Promise<IngestUploadedFileResult> => inTenant(() => ingestUploadedFile(dataPool, input()));
      const personReadsFilesItem = async (itemId: string) =>
        (await inTenant(() => world.chokePoint.findItem(itemId, undefined, PERSON_READER)))?.id ?? null;

      const first = await upload();
      expect(first.created).toBe(true);
      const filesRelation = await inTenant(() =>
        world.chokePoint.getPropertyByKey(world.files.id, f.relationProperty.key),
      );
      if (!filesRelation) throw new Error("Files has no relation to the app module's database");
      await inTenant(() =>
        world.chokePoint.createRelation({
          relationPropertyId: filesRelation.id,
          callerItemId: first.item.id,
          targetItemId: f.item.id,
        }),
      );
      expect(await personReadsFilesItem(first.item.id)).toBe(first.item.id);
      return { input, upload, personReadsFilesItem, first };
    }

    it(
      "creates a Files item the person can see while the app module is off, and dedups as before while it is on",
      async () => {
        const { upload, personReadsFilesItem, first } = await uploadsOfAHeldFile("dedup");

        // While it is on, the same bytes are the same file.
        const reused = await upload();
        expect({ created: reused.created, itemId: reused.item.id, blobId: reused.blob.id }).toEqual({
          created: false,
          itemId: first.item.id,
          blobId: first.blob.id,
        });

        // While it is off the Files item is no item for the person, and uploading what it holds is a new file that
        // the person reads: it neither answers with the hidden item nor is refused for it.
        await setModules({ [key]: false });
        expect(await personReadsFilesItem(first.item.id)).toBeNull();
        const second = await upload();
        expect(second.created).toBe(true);
        expect(second.item.id).not.toBe(first.item.id);
        expect(second.blob.id).toBe(first.blob.id);
        expect(await personReadsFilesItem(second.item.id)).toBe(second.item.id);
        // The item the upload created is the one that further uploads reuse while the app module stays off.
        const third = await upload();
        expect({ created: third.created, itemId: third.item.id }).toEqual({ created: false, itemId: second.item.id });
        expect(await personReadsFilesItem(first.item.id)).toBeNull();

        // Switching it on gives back the first Files item, and the lowest id of the two is the file that is reused.
        await setModules({ [key]: true });
        expect(await personReadsFilesItem(first.item.id)).toBe(first.item.id);
        const [lowest] = [first.item.id, second.item.id].sort();
        const afterwards = await upload();
        expect({ created: afterwards.created, itemId: afterwards.item.id }).toEqual({
          created: false,
          itemId: lowest,
        });
      },
      CASE_TEST_TIMEOUT_MS,
    );

    // The two row locks conflict whichever side holds them: an upload that has to wait for the PATCH takes the lock a
    // PATCH would wait for, and the lookup then reads the switch the PATCH committed, not the one it replaced.
    it(
      "waits for a PATCH that disables the app module, then creates a Files item of its own",
      async () => {
        const { upload, personReadsFilesItem, first } = await uploadsOfAHeldFile("waits");

        const { waited, outcome } = await actWhileHeld(
          adminPool,
          inTransaction,
          (client) => setAppModules(client, { [key]: false }),
          upload,
        );

        expect(waited).toBe(true);
        if (outcome.status !== "fulfilled") throw outcome.reason;
        expect(outcome.value.created).toBe(true);
        expect(outcome.value.item.id).not.toBe(first.item.id);
        expect(await personReadsFilesItem(outcome.value.item.id)).toBe(outcome.value.item.id);
        expect(await personReadsFilesItem(first.item.id)).toBeNull();
      },
      CASE_TEST_TIMEOUT_MS,
    );

    it(
      "makes a PATCH that disables the app module wait for an upload that reused the Files item, which the person read",
      async () => {
        const { input, personReadsFilesItem, first } = await uploadsOfAHeldFile("holds");
        let held: IngestUploadedFileResult | undefined;
        // The upload is the held transaction: its own, still open once it looked the Files item up.
        const holdingUpload = <R>(fn: (client: PoolClient) => Promise<R>): Promise<R> =>
          inTenant(() =>
            ingestUploadedFileWithTransaction(dataPool, input(), async (client, result) => {
              held = result;
              return fn(client);
            }),
          ).then(({ value }) => value);

        const { waited, outcome } = await actWhileHeld(
          adminPool,
          holdingUpload,
          async () => {},
          () => setModules({ [key]: false }),
        );

        expect(waited).toBe(true);
        expect(outcome.status).toBe("fulfilled");
        expect({ created: held?.created, itemId: held?.item.id }).toEqual({ created: false, itemId: first.item.id });
        expect(await personReadsFilesItem(first.item.id)).toBeNull();
      },
      CASE_TEST_TIMEOUT_MS,
    );
  });

  describe("an Inbox attachment of bytes that only a hidden Files item holds", () => {
    // The attachment holds the blob of the Files item that is linked to the app module's item only. Each move is
    // rolled back, so the attachment is there again for the next one.
    const moved = () => {
      const f = leakOf(key);
      return observed(async (client) => {
        const inbox = await getDatabaseByModuleId(client, INBOX_MODULE_ID);
        if (!inbox) throw new Error("The Inbox database was not seeded");
        const source = await createInboxItemWithClient(client, {
          inboxDatabaseId: inbox.id,
          date: "2026-10-29",
          time: "09:00",
          text: `Leak ${key} attachment`,
        });
        const [attachmentId] = await insertInboxAttachments(client, source.id, [
          { blobId: f.filesBlobId, source: "camera" },
        ]);
        if (attachmentId === undefined) throw new Error("The attachment was not inserted");
        const result = await moveAttachmentIntoFiles(
          client,
          { attachmentId, name: `Leak ${key} moved scan` },
          { writer: { writerKind: "user" }, sourceInboxItemId: source.id },
        );
        return { ...result, hidden: await isAppModuleSatellite(client, result.fileItemId) };
      });
    };

    it(
      "is moved into a Files item the person can see while the app module is off, and into the held one while it is on",
      async () => {
        const f = leakOf(key);
        // While it is on, the same bytes are the same file.
        expect(await moved()).toEqual({ fileItemId: f.filesItem.id, created: false, hidden: false });

        // While it is off the Files item is no item for the person: the step does not name it, and the bytes get a
        // Files item of their own that the person reads.
        await setModules({ [key]: false });
        const closed = await moved();
        expect(closed.created).toBe(true);
        expect(closed.fileItemId).not.toBe(f.filesItem.id);
        expect(closed.hidden).toBe(false);

        await setModules({ [key]: true });
        expect(await moved()).toEqual({ fileItemId: f.filesItem.id, created: false, hidden: false });
      },
      CASE_TEST_TIMEOUT_MS,
    );

    // The step holds the switch rows as an upload does, so it reads the switch a PATCH committed, not the one it replaced.
    it(
      "waits for a PATCH that disables the app module, then moves into a Files item of its own",
      async () => {
        const f = leakOf(key);

        const { waited, outcome } = await actWhileHeld(
          adminPool,
          inTransaction,
          (client) => setAppModules(client, { [key]: false }),
          moved,
        );

        expect(waited).toBe(true);
        if (outcome.status !== "fulfilled") throw outcome.reason;
        expect(outcome.value.created).toBe(true);
        expect(outcome.value.fileItemId).not.toBe(f.filesItem.id);
        expect(outcome.value.hidden).toBe(false);
      },
      CASE_TEST_TIMEOUT_MS,
    );
  });
});

describe("an upload of bytes that a transcribed Files item holds", () => {
  // The Files item of a recording keeps the pipeline's checkpoints in `computed` and has no relation edge to its
  // transcript, so it is no satellite and the upload reuses it while Transcripts is off. The person is answered the
  // item without the checkpoints, which hold the text of the transcript.
  it(
    "answers the reused item without its checkpoints while transcripts is off, and with them while it is on",
    async () => {
      const storage = new MemoryStorage();
      const bytes = Buffer.from("A transcribed recording");
      const input = (): IngestUploadedFileInput => ({
        filesDatabaseId: world.files.id,
        filename: "standup.mp3",
        contentType: "audio/mpeg",
        source: Readable.from([bytes]),
        storageKeyPrefix: "files",
        maxBytes: 1024,
        storage,
      });
      const upload = (): Promise<IngestUploadedFileResult> => inTenant(() => ingestUploadedFile(dataPool, input()));
      const first = await upload();
      expect(first.created).toBe(true);
      await inTransaction((client) => writeTranscriptionCheckpoints(client, world.files.id, first.item.id));

      await setModules({ transcripts: true });
      const opened = await upload();
      expect({ created: opened.created, itemId: opened.item.id }).toEqual({ created: false, itemId: first.item.id });
      expect(transcriptionCheckpointKeysOf(opened.item.computed)).toEqual(TRANSCRIPTION_CHECKPOINT_COMPUTED_KEYS);
      expect(JSON.stringify(opened.item)).toContain(TRANSCRIPTION_ASR_TEXT);

      await setModules({ transcripts: false });
      const seenByAfterFile: string[] = [];
      const closed = await inTenant(() =>
        ingestUploadedFileWithTransaction(dataPool, input(), async (_client, result) => {
          seenByAfterFile.push(result.item.id);
        }),
      );
      // The item is no match to hide: it is visible, so it is the file that is reused, and its checkpoints are left out.
      expect({ created: closed.result.created, itemId: closed.result.item.id }).toEqual({
        created: false,
        itemId: first.item.id,
      });
      expect(transcriptionCheckpointKeysOf(closed.result.item.computed)).toEqual([]);
      expect(JSON.stringify(closed.result.item)).not.toContain(TRANSCRIPTION_ASR_TEXT);
      expect(seenByAfterFile).toEqual([first.item.id]);

      await setModules({ transcripts: true });
      const reopened = await upload();
      expect(reopened.item.computed).toEqual(opened.item.computed);
    },
    CASE_TEST_TIMEOUT_MS,
  );
});
