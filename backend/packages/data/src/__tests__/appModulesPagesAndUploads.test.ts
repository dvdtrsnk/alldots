import "../domainWriteHooks.js";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { PERSON_READER } from "../agentGrants/agentDatabaseAccess.js";
import { APP_MODULES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { ingestUploadedFile, type IngestUploadedFileResult } from "../blobs/fileUploadStore.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { listProposalOptions, type ProposalOption, type ProposalOptionField } from "../inbox/proposalOptions.js";
import type { BlobStorageWriter } from "../mail/blobStorage.js";
import { PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import {
  seedAppModuleLeakData,
  seedAppModuleLeakWorld,
  type AppModuleLeakData,
  type AppModuleLeakWorld,
} from "../testSupport/appModuleLeakFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase, setAppModulesForTest } from "../testSupport/testDb.js";

// Two reads that answer the person and name what a disabled app module hides, although neither is a plain read of
// its database: the choices the proposal picker offers for a page, and the lookup that decides whether an upload of
// bytes already held by a Files item is a new file. What hangs under the item is read and written through the leak
// matrix (`appModulesLeakMatrix.test.ts`).

const SEEDING_TEST_TIMEOUT_MS = 300_000;
const CASE_TEST_TIMEOUT_MS = 60_000;
const ALL_ON: Partial<Record<AppModuleKey, boolean>> = Object.fromEntries(APP_MODULES.map(({ key }) => [key, true]));

let adminPool: Pool;
let dataPool: Pool;
let world: AppModuleLeakWorld;
const fixtures = new Map<AppModuleKey, AppModuleLeakData>();

const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(world.tenantId, fn);
const setModules = (modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> =>
  setAppModulesForTest(dataPool, world.tenantId, modules);

beforeAll(async () => {
  adminPool = getTestPool();
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  await resetDatabase(adminPool);
  world = await seedAppModuleLeakWorld(adminPool, dataPool);
  for (const { key } of APP_MODULES) fixtures.set(key, await seedAppModuleLeakData(world, key));
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await setModules(ALL_ON);
});

afterAll(async () => {
  await dataPool?.end();
});

function leakOf(key: AppModuleKey): AppModuleLeakData {
  const found = fixtures.get(key);
  if (!found) throw new Error(`${key} was not seeded`);
  return found;
}

describe.each(APP_MODULES)("the app module $key", ({ key }) => {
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
        const hiddenPages = [f.subpage.id, f.satelliteSubpageId];
        const open = await optionsOf(cardOf(f), "page");
        expect(idsOf(open), "the pages of the app module are offered while it is on").toEqual(
          expect.arrayContaining(hiddenPages),
        );

        await setModules({ [key]: false });
        const closed = await optionsOf(cardOf(f), "page");
        expect(idsOf(closed).filter((id) => hiddenPages.includes(id))).toEqual([]);
        expect(JSON.stringify(closed)).not.toContain(f.subpageTitle);
        expect(JSON.stringify(closed)).not.toContain(f.satelliteSubpageTitle);
        // Everything else is offered exactly as before, in the same order.
        expect(closed).toEqual(open.filter(({ id }) => id === null || !hiddenPages.includes(id)));

        await setModules({ [key]: true });
        expect(await optionsOf(cardOf(f), "page")).toEqual(open);
      },
      CASE_TEST_TIMEOUT_MS,
    );

    it(
      "offers no system project of the app module's database to the MCP projects picker",
      async () => {
        const f = leakOf(key);
        const open = await optionsOf(f.openCard.cardId, "mcpProjects");
        expect(idsOf(open), "the system project is offered while the app module is on").toContain(f.systemProject.id);

        await setModules({ [key]: false });
        const closed = await optionsOf(f.openCard.cardId, "mcpProjects");
        expect(idsOf(closed)).not.toContain(f.systemProject.id);
        expect(closed).toEqual(open.filter(({ id }) => id !== f.systemProject.id));

        await setModules({ [key]: true });
        expect(await optionsOf(f.openCard.cardId, "mcpProjects")).toEqual(open);
      },
      CASE_TEST_TIMEOUT_MS,
    );
  });

  describe("an upload of bytes that only a hidden Files item holds", () => {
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

    it(
      "creates a Files item the person can see while the app module is off, and dedups as before while it is on",
      async () => {
        const f = leakOf(key);
        const storage = new MemoryStorage();
        // The bytes are told apart per app module, so no other test's Files item holds them.
        const bytes = Buffer.from(`Leak upload of ${key} ${f.title}`);
        const upload = (): Promise<IngestUploadedFileResult> =>
          inTenant(() =>
            ingestUploadedFile(dataPool, {
              filesDatabaseId: world.files.id,
              filename: "scan.txt",
              contentType: "text/plain",
              source: Readable.from([bytes]),
              storageKeyPrefix: "files",
              maxBytes: 1024,
              storage,
            }),
          );
        const personReadsFilesItem = async (itemId: string) =>
          (await inTenant(() => world.chokePoint.findItem(itemId, undefined, PERSON_READER)))?.id ?? null;

        // The first upload is a Files item whose only link leads to the app module's item, the way a file attached to
        // an item of the app module is.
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
  });
});
