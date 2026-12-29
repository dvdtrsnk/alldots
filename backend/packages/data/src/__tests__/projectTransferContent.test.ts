import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool } from "pg";
import * as Y from "yjs";
import { deleteBlocks, readPageBlocks, writeBlock, type PageBlock } from "@alldots/block-model";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { sweepUnreferencedBlobs } from "../blobs/unreferencedBlobSweep.js";
import { companiesLinkedTo, linkCompanyByHand, propagateValueLinks } from "../testSupport/companyLinkFixtures.js";
import { withTransaction } from "../db/pool.js";
import { loadDocWithClient, mutateDoc } from "../docs/docPersistence.js";
import { openDocVersionAt, rebaselineDocHistory } from "../docs/docHistory.js";
import { getDocById, getOrCreateDoc } from "../docs/docsStore.js";
import { docEtag } from "../docs/pageMarkdown.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { ensurePagesDatabase } from "../docs/pagesDatabase.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { handleItemSearchPageTextTask } from "../search/pageTextJob.js";
import { TRANSFER_STEPS, type TransferStep, type TransferSteps } from "../projectTransfer/transferSteps.js";
import { transferSpaceOwnership } from "../tenancy/spaceMembers.js";
import { afterEachStatement, readingAnswersAfter } from "../testSupport/lostConnection.js";
import { appendPageText, writePageTextBlocks } from "../testSupport/pageFixtures.js";
import {
  asEditor,
  endShare,
  returnedPagesOf,
  shareWithEditor,
  spaceWorld,
  type SharedProject,
} from "../testSupport/projectReturnFixtures.js";
import {
  letLeaseRunOut,
  MOVE_MARK,
  newShareOwner,
  runTransfer,
  runTransferStrictly,
  startShare,
  STEPS_WITH_WAITING_MOVE,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

const DELETED_FROM_PAGE = "erased-sentence-of-the-page";
const DELETED_FROM_SUBPAGE = "erased-sentence-of-the-trashed-subpage";

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;
let storageRoot: string;
let files: LocalFsBlobStorageWriter;
let mail: LocalFsBlobStorageWriter;

beforeAll(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "alldots-transfer-content-"));
  process.env.FILES_STORAGE_DIR = join(storageRoot, "files");
  process.env.MAIL_ATTACHMENTS_DIR = join(storageRoot, "mail");
  files = new LocalFsBlobStorageWriter(process.env.FILES_STORAGE_DIR);
  mail = new LocalFsBlobStorageWriter(process.env.MAIL_ATTACHMENTS_DIR);
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  owner = await newShareOwner(adminPool, pool);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
  await rm(storageRoot, { recursive: true, force: true });
});

const own = <T>(work: () => Promise<T>): Promise<T> => owner.world.run(work);

async function newBlob(text: string, { mimeType = "text/plain", root = files } = {}): Promise<string> {
  return own(() =>
    withTransaction(pool, async (client) => {
      const storageKey = await tenantBlobStorageKey(client, `files/${randomUUID()}-note`);
      const written = await root.writeStream(storageKey, Readable.from([Buffer.from(text)]));
      const blob = await createBlob(client, { mimeType, storageKey, ...written });
      return blob.id;
    }),
  );
}

/** The bytes the file value of an item names, as its tenant reads them. */
async function fileText(itemId: string): Promise<{ tenantId: string; storageKey: string; text: string }> {
  const { rows } = await adminPool.query<{ tenant_id: string; storage_key: string }>(
    `SELECT b.tenant_id, b.storage_key FROM items i
       JOIN blobs b ON b.tenant_id = i.tenant_id AND b.id::text = i.properties -> 'file' ->> 'blobId'
      WHERE i.id = $1`,
    [itemId],
  );
  const row = rows[0];
  if (!row) throw new Error(`Item ${itemId} names no blob of its tenant`);
  const text = (await buffer(files.readStream(row.storage_key))).toString();
  return { tenantId: row.tenant_id, storageKey: row.storage_key, text };
}

function plain(block: PageBlock): string {
  return block.text.map((run) => run.insert).join("");
}

async function pageTexts(itemId: string): Promise<string[]> {
  const doc = await storedPage(itemId);
  return readPageBlocks(doc).map((block) => (block.type === "page" ? `page:${block.pageId}` : plain(block)));
}

/** The subpages the page records as trashed out of it. */
async function trashedEntries(itemId: string): Promise<string[]> {
  return [...(await storedPage(itemId)).getMap("trashedPages").keys()].sort();
}

async function storedPage(itemId: string): Promise<Y.Doc> {
  const { rows } = await adminPool.query<{ state: Buffer }>(
    `SELECT s.state FROM docs d JOIN doc_snapshots s ON s.doc_id = d.id WHERE d.item_id = $1
     UNION ALL
     SELECT u.update FROM docs d JOIN doc_updates u ON u.doc_id = d.id WHERE d.item_id = $1`,
    [itemId],
  );
  const doc = new Y.Doc();
  for (const row of rows) Y.applyUpdate(doc, row.state);
  return doc;
}

async function docIdOf(itemId: string): Promise<string> {
  const { rows } = await adminPool.query<{ id: string }>("SELECT id FROM docs WHERE item_id = $1", [itemId]);
  if (!rows[0]) throw new Error(`Item ${itemId} has no page`);
  return rows[0].id;
}

async function pageVersion(itemId: string): Promise<string> {
  const docId = await docIdOf(itemId);
  const { rows } = await adminPool.query<{ state: Buffer }>(
    `SELECT state FROM doc_snapshots WHERE doc_id = $1
     UNION ALL SELECT update FROM doc_updates WHERE doc_id = $1`,
    [docId],
  );
  const doc = new Y.Doc();
  for (const row of rows) Y.applyUpdate(doc, row.state);
  return docEtag(doc);
}

/** The items whose page text waits to be indexed. */
async function queuedPageTexts(itemIds: readonly string[]): Promise<string[]> {
  const { rows } = await adminPool.query<{ key: string }>(
    "SELECT key FROM graphile_worker.jobs WHERE task_identifier = 'itemSearchPageText' AND key = ANY($1::text[]) ORDER BY key",
    [itemIds],
  );
  return rows.map((row) => row.key);
}

async function newSubpage(parentId: string, title: string, text: string): Promise<string> {
  return own(async () => {
    const { pages } = await withTransaction(pool, (client) =>
      createSubpageWithClient(client, { parent: { itemId: parentId }, title }, "user"),
    );
    const id = pages[0]!.pageItemId;
    await writePageTextBlocks(pool, id, [text]);
    return id;
  });
}

/** Writes a sentence and removes it again, so it is left in the stored state and in the history alone. */
async function writeAndErase(itemId: string, sentence: string): Promise<void> {
  await own(async () => {
    await writePageTextBlocks(pool, itemId, [sentence]);
    const doc = await withTransaction(pool, (client) => getOrCreateDoc(client, itemId, "page"));
    await mutateDoc(pool, doc.id, "user", (ydoc) => {
      const erased = readPageBlocks(ydoc).filter((block) => plain(block) === sentence);
      deleteBlocks(
        ydoc,
        erased.flatMap((block) => (block.id === null ? [] : [block.id])),
      );
    });
  });
}

/** Every row of every table of the tenant, as one string with binary columns read as text. */
async function everythingOf(tenantId: string): Promise<string> {
  // `name` is a table of the catalog, quoted by Postgres.
  const { rows: tables } = await adminPool.query<{ name: string }>(
    `SELECT format('%I', table_name) AS name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenant_id'`,
  );
  const found: string[] = [];
  for (const { name } of tables) {
    const { rows } = await adminPool.query<Record<string, unknown>>(
      `SELECT * FROM public.${name} WHERE tenant_id = $1`,
      [tenantId],
    );
    for (const row of rows) {
      for (const value of Object.values(row)) {
        found.push(Buffer.isBuffer(value) ? value.toString("utf8") : JSON.stringify(value));
      }
    }
  }
  return found.join("\n");
}

/** What the sync socket sends a reader that has nothing: the state of the page as it is stored. */
async function syncedState(shared: SharedProject, itemId: string): Promise<string> {
  const docId = await docIdOf(itemId);
  return asEditor(shared, () =>
    withTransaction(pool, async (client) => {
      const doc = await loadDocWithClient(client, docId);
      return Buffer.from(Y.encodeStateAsUpdate(doc)).toString("utf8");
    }),
  );
}

describe("a project with files, pages and subpages that is shared and ended", () => {
  let root: string;
  let person: string;
  let file: string;
  let usedElsewhere: string;
  let changedCopy: string;
  let subpage: string;
  let trashedSubpage: string;
  let personSubpage: string;
  let shared: SharedProject;
  let oldKeys: string[];
  let rootDocId: string;
  let beforeShare: Date;
  let inSpace: Date;
  let oldClient: Y.Doc;
  let spaceSaid: Record<string, string>;
  let versionBefore: string;

  beforeAll(async () => {
    root = await owner.world.newProject({ name: "Garden" });
    await owner.world.newLinkedItem("tasks", "project", root, { name: "Dig" });
    const other = await owner.world.newProject({ name: "Kitchen" });
    file = await owner.world.newLinkedItem("files", "projects", root, {
      name: "plan.txt",
      file: { blobId: await newBlob("the plan of the beds") },
    });
    usedElsewhere = await owner.world.newLinkedItem("files", "projects", root, {
      name: "shared.txt",
      file: { blobId: await newBlob("a file of two projects", { root: mail }) },
    });
    await owner.world.link("files", "projects", usedElsewhere, other);
    changedCopy = await owner.world.newLinkedItem("files", "projects", root, {
      name: "price.txt",
      file: { blobId: await newBlob("a price list", { mimeType: "image/png" }) },
    });
    await owner.world.link("files", "projects", changedCopy, other);
    person = await own(async () => {
      const people = owner.world.databaseId("people");
      return (await owner.world.cp.createItem({ databaseId: people, properties: { name: "Petra" } })).id;
    });
    await owner.world.link("projects", "people", root, person);
    await own(() => writePageTextBlocks(pool, person, ["Notes on Petra"]));
    personSubpage = await newSubpage(person, "Allergies", "pollen");

    await own(() => writePageTextBlocks(pool, root, ["Sow zucchini in May"]));
    subpage = await newSubpage(root, "Beds", "raspberries by the fence");
    trashedSubpage = await newSubpage(root, "Old", DELETED_FROM_SUBPAGE);
    await writeAndErase(root, DELETED_FROM_PAGE);
    await own(async () => {
      const pages = await withTransaction(pool, ensurePagesDatabase);
      await owner.world.cp.softDeleteItem(pages.id, trashedSubpage);
    });
    rootDocId = await docIdOf(root);
    oldClient = new Y.Doc();
    const { rows } = await adminPool.query<{ state: Buffer }>(
      `SELECT state FROM doc_snapshots WHERE doc_id = $1
       UNION ALL SELECT update FROM doc_updates WHERE doc_id = $1`,
      [rootDocId],
    );
    for (const row of rows) Y.applyUpdate(oldClient, row.state);
    oldKeys = (
      await adminPool.query<{ storage_key: string }>("SELECT storage_key FROM blobs WHERE tenant_id = $1", [
        owner.tenantId,
      ])
    ).rows.map((row) => row.storage_key);
    beforeShare = await moment();
    versionBefore = await pageVersion(subpage);

    shared = await shareWithEditor(adminPool, pool, owner, root);
  });

  it("has the files with readable bytes of its own and the pages under the same ids", async () => {
    for (const [itemId, text] of [[file, "the plan of the beds"]] as const) {
      expect(await fileText(itemId)).toMatchObject({ tenantId: shared.spaceId, text });
    }
    expect(await pageTexts(root)).toEqual(["Sow zucchini in May", `page:${subpage}`]);
    expect(await pageTexts(subpage)).toEqual(["raspberries by the fence"]);
  });

  it("gives a moved page a new version", async () => {
    expect(await pageVersion(subpage)).not.toBe(versionBefore);
  });

  it("finds a word of a page and of a subpage in the space", async () => {
    expect(await queuedPageTexts([root, subpage])).toEqual([root, subpage].sort());
    for (const itemId of [root, subpage]) {
      await asEditor(shared, () => handleItemSearchPageTextTask(pool, { itemId }));
    }
    const { rows } = await adminPool.query<{ item_id: string }>(
      `SELECT item_id FROM item_search_index WHERE tenant_id = $1
        AND (page_text LIKE '%zucchini%' OR page_text LIKE '%raspberries%') ORDER BY item_id`,
      [shared.spaceId],
    );
    expect(rows.map((row) => row.item_id)).toEqual([root, subpage].sort());
  });

  it("holds no deleted text in any row or in what a reader is sent", async () => {
    const space = await everythingOf(shared.spaceId);
    expect(space).not.toContain(DELETED_FROM_PAGE);
    expect(space).not.toContain(DELETED_FROM_SUBPAGE);
    const sent = await syncedState(shared, root);
    expect(sent).toContain("zucchini");
    expect(sent).not.toContain(DELETED_FROM_PAGE);
  });

  it("leaves the originals detached with the owner, who alone has them", async () => {
    const { rows } = await adminPool.query<{ tenant_id: string; detached_item_id: string }>(
      "SELECT tenant_id, detached_item_id FROM docs WHERE detached_item_id IS NOT NULL AND id = $1",
      [rootDocId],
    );
    expect(rows).toEqual([{ tenant_id: owner.tenantId, detached_item_id: root }]);
    await expect(own(() => getDocById(pool, rootDocId))).resolves.toBeNull();
    await expect(
      own(() => mutateDoc(pool, rootDocId, "user", (doc) => writeBlock(doc, textBlock("too late")))),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await everythingOf(owner.tenantId)).toContain(DELETED_FROM_PAGE);
  });

  it("leaves a file that is used elsewhere where it was, readable from the mail directory", async () => {
    const { rows } = await adminPool.query<{ storage_key: string }>(
      `SELECT b.storage_key FROM items i JOIN blobs b ON b.tenant_id = i.tenant_id
          AND b.id::text = i.properties -> 'file' ->> 'blobId' WHERE i.id = $1`,
      [usedElsewhere],
    );
    expect((await buffer(mail.readStream(rows[0]!.storage_key))).toString()).toBe("a file of two projects");
  });

  it("has no file of the project in the old directory, and the daily sweep deletes nothing", async () => {
    const inTwoDays = new Date(Date.now() + 48 * 60 * 60 * 1000);
    const deleted = await runInTenant(shared.spaceId, () => sweepUnreferencedBlobs(pool, files, inTwoDays));
    expect(deleted).toBe(0);
    const left = await Promise.all(oldKeys.map(async (key) => (await files.size(key)) ?? (await mail.size(key))));
    // The two files another project uses too stay with the owner; the moved one is gone.
    expect(left.filter((size) => size !== null)).toHaveLength(2);
  });

  it("neither restores nor purges a trashed subpage meanwhile", async () => {
    await expect(
      own(async () => {
        const pages = await withTransaction(pool, ensurePagesDatabase);
        await owner.world.cp.restoreItem(pages.id, trashedSubpage);
      }),
    ).rejects.toMatchObject({ code: "project_shared" });
    await expect(
      own(() => owner.world.cp.purgeExpiredTrashSubtree(trashedSubpage, new Date(Date.now() + 1000))),
    ).rejects.toMatchObject({ code: "project_shared" });
  });

  it("lets the invited person read the notes of the linked person and their subpage", async () => {
    const copy = await personInSpace();
    expect(await syncedState(shared, copy)).toContain("Notes on Petra");
    const pageBlock = (await pageTexts(copy)).find((text) => text.startsWith("page:"))!;
    expect(await syncedState(shared, pageBlock.slice("page:".length))).toContain("pollen");
  });

  async function personInSpace(): Promise<string> {
    const { rows } = await adminPool.query<{ id: string }>(
      "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'name' = 'Petra'",
      [shared.spaceId],
    );
    return rows[0]!.id;
  }

  describe("after the return", () => {
    let copyInSpace: string;
    let addedSubpage: string;

    beforeAll(async () => {
      // The invited person adds a sentence and a subpage to the notes of the person.
      const personCopy = await personInSpace();
      await asEditor(shared, () =>
        withTransaction(pool, (client) => appendPageText(client, personCopy, "likes tulips")),
      );
      const added = await asEditor(shared, () =>
        withTransaction(pool, (client) =>
          createSubpageWithClient(client, { parent: { itemId: personCopy }, title: "Vet" }, "user"),
        ),
      );
      addedSubpage = added.pages[0]!.pageItemId;
      // The person writes in the space; an old client sends what it wrote before the move.
      await asEditor(shared, () =>
        withTransaction(pool, (client) => appendPageText(client, root, "harvest in August")),
      );
      inSpace = await moment();
      const seen = Y.encodeStateVector(oldClient);
      writeBlock(oldClient, textBlock("written on a train"));
      const late = Y.encodeStateAsUpdate(oldClient, seen);
      const spaceDoc = await docIdOf(root);
      await asEditor(shared, () => mutateDoc(pool, spaceDoc, "user", (doc) => Y.applyUpdate(doc, late)));
      const { rows } = await adminPool.query<{ id: string }>(
        "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'name' = 'price.txt'",
        [shared.spaceId],
      );
      copyInSpace = rows[0]!.id;
      await adminPool.query(`UPDATE items SET properties = properties || '{"name": "prices.txt"}' WHERE id = $1`, [
        copyInSpace,
      ]);
      spaceSaid = { root: JSON.stringify(await pageTexts(root)) };
      await adminPool.query("DELETE FROM graphile_worker._private_jobs");
      const back = await endShare(pool, owner, root);
      await runTransferStrictly(pool, back.id);
    });

    it("queues the text of the returned pages to be found again", async () => {
      expect(await queuedPageTexts([root, subpage])).toEqual([root, subpage].sort());
    });

    it("has the content of the space in the original page", async () => {
      expect(await docIdOf(root)).toBe(rootDocId);
      expect(JSON.stringify(await pageTexts(root))).toBe(spaceSaid.root);
      // The order of two blocks written at one place without knowing of each other is the document's to decide.
      expect((await pageTexts(root)).sort()).toEqual(
        ["Sow zucchini in May", `page:${subpage}`, "harvest in August", "written on a train"].sort(),
      );
    });

    it("shows the versions from before, during and after", async () => {
      const textsAt = async (at: Date) =>
        readPageBlocks(await own(() => openDocVersionAt(pool, rootDocId, at))).map(plain);
      expect(await textsAt(beforeShare)).not.toContain("harvest in August");
      expect(await textsAt(beforeShare)).toContain("Sow zucchini in May");
      expect(await textsAt(inSpace)).toContain("harvest in August");
      expect(await textsAt(inSpace)).not.toContain("written on a train");
      expect(await textsAt(new Date())).toContain("written on a train");
    });

    it("has one file for an unchanged copy and two for a changed one", async () => {
      const { rows } = await adminPool.query<{ name: string }>(
        `SELECT properties ->> 'name' AS name FROM items WHERE tenant_id = $1
          AND properties ->> 'name' IN ('plan.txt', 'shared.txt', 'price.txt', 'prices.txt') ORDER BY 1`,
        [owner.tenantId],
      );
      expect(rows.map((row) => row.name)).toEqual(["plan.txt", "price.txt", "prices.txt", "shared.txt"]);
      expect((await fileText(file)).tenantId).toBe(owner.tenantId);
      expect((await fileText(copyInSpace)).text).toBe("a price list");
    });

    it("restores the trashed subpage where it stood", async () => {
      await own(async () => {
        const pages = await withTransaction(pool, ensurePagesDatabase);
        await owner.world.cp.restoreItem(pages.id, trashedSubpage);
      });
      expect(await pageTexts(root)).toContain(`page:${trashedSubpage}`);
    });

    it("leaves the person's own notes as they were and keeps what was added on a returned page", async () => {
      expect([...(await pageTexts(person))].sort()).toEqual(["Notes on Petra", `page:${personSubpage}`].sort());
      const personDocId = await docIdOf(person);
      const before = readPageBlocks(await own(() => openDocVersionAt(pool, personDocId, beforeShare))).map(plain);
      expect(before).toContain("Notes on Petra");
      const [returned, ...others] = await returnedPagesOf(adminPool, owner.tenantId, person);
      expect(others).toEqual([]);
      const texts = await pageTexts(returned ?? "");
      expect(texts).toEqual(expect.arrayContaining(["Notes on Petra", "likes tulips", `page:${addedSubpage}`]));
    });

    it("has nothing twice after a second round trip with nothing written", async () => {
      const notes = async () => ({ page: await pageTexts(person), subpage: await pageTexts(personSubpage) });
      const expected = await notes();
      expect(expected.subpage).toEqual(["pollen"]);
      const returned = await returnedPagesOf(adminPool, owner.tenantId, person);
      const again = await shareWithEditor(adminPool, pool, owner, root, shared.editor);
      const back = await endShare(pool, owner, root);
      await runTransferStrictly(pool, back.id);
      expect(again.spaceId).not.toBe(shared.spaceId);
      expect(await notes()).toEqual(expected);
      expect(await returnedPagesOf(adminPool, owner.tenantId, person)).toEqual(returned);
      const { rows } = await adminPool.query<{ title: string; n: number }>(
        `SELECT properties ->> 'title' AS title, count(*)::int AS n FROM items
          WHERE tenant_id = $1 AND properties ->> 'title' IN ('Allergies', 'Vet') GROUP BY 1 ORDER BY 1`,
        [owner.tenantId],
      );
      // One of the person's own "Allergies" and the one that came back under the returned page.
      expect(rows).toEqual([
        { title: "Allergies", n: 2 },
        { title: "Vet", n: 1 },
      ]);
    });
  });
});

describe("the company a file takes over from its project", () => {
  let root: string;
  let company: string;
  let outside: string;
  let taken: string;
  let alsoPersonal: string;
  let byHand: string;
  let shared: SharedProject;
  let person: ShareOwner;

  const newFile = (name: string): Promise<string> =>
    person.world.newLinkedItem("files", "projects", root, { name });
  const newCompany = (name: string): Promise<string> =>
    person.world.run(async () => {
      const databaseId = person.world.databaseId("companies");
      return (await person.world.cp.createItem({ databaseId, properties: { name } })).id;
    });
  const tenantsOf = async (itemId: string): Promise<string[]> =>
    (await adminPool.query<{ tenant_id: string }>("SELECT tenant_id FROM items WHERE id = $1", [itemId])).rows.map(
      (row) => row.tenant_id,
    );
  async function copyOf(originalId: string): Promise<string | undefined> {
    const { rows } = await adminPool.query<{ copy_id: string }>(
      "SELECT copy_id FROM project_transfer_copies WHERE space_tenant_id = $1 AND original_id = $2",
      [shared.spaceId, originalId],
    );
    return rows[0]?.copy_id;
  }

  beforeAll(async () => {
    person = await newShareOwner(adminPool, pool);
    root = await person.world.newProject({ name: "Garden" });
    company = await newCompany("Nursery");
    outside = await newCompany("Elsewhere");
    await person.world.link("projects", "company", root, company);
    taken = await newFile("taken.txt");
    alsoPersonal = await newFile("also-personal.txt");
    byHand = await newFile("by-hand.txt");
    const task = await person.world.run(async () => {
      const databaseId = person.world.databaseId("tasks");
      return (await person.world.cp.createItem({ databaseId, properties: { name: "Mine" } })).id;
    });
    await person.world.link("files", "tasks", alsoPersonal, task);
    await propagateValueLinks(adminPool, pool);
    await linkCompanyByHand(person.world, byHand, outside);
    await propagateValueLinks(adminPool, pool);
    shared = await shareWithEditor(adminPool, pool, person, root);
  });

  it("moves with the file, which keeps its id and leads to the copy of the company", async () => {
    expect(await tenantsOf(taken)).toEqual([shared.spaceId]);
    expect(await copyOf(taken)).toBeUndefined();
    expect(await companiesLinkedTo(adminPool, taken)).toEqual([await copyOf(company)]);
  });

  it("is on the copy of a file that a personal task uses too", async () => {
    expect(await tenantsOf(alsoPersonal)).toEqual([person.tenantId]);
    const copy = await copyOf(alsoPersonal);
    expect(await companiesLinkedTo(adminPool, copy!)).toEqual([await copyOf(company)]);
  });

  it("copies a file whose company was linked by hand, and brings no company for it", async () => {
    expect(await tenantsOf(byHand)).toEqual([person.tenantId]);
    expect(await copyOf(outside)).toBeUndefined();
    const copy = await copyOf(byHand);
    expect(await companiesLinkedTo(adminPool, copy!)).toEqual([await copyOf(company)]);
  });

  it("is one file with one link to the company after the sharing ends", async () => {
    const ended = await endShare(pool, person, root);
    await runTransferStrictly(pool, ended.id);
    for (const file of [taken, alsoPersonal]) {
      expect(await tenantsOf(file)).toEqual([person.tenantId]);
      expect(await companiesLinkedTo(adminPool, file)).toEqual([company]);
    }
    const { rows } = await adminPool.query(
      "SELECT 1 FROM items WHERE tenant_id = $1 AND properties ->> 'name' IN ('taken.txt', 'also-personal.txt')",
      [person.tenantId],
    );
    expect(rows).toHaveLength(2);
  });
});

describe("a file whose bytes the target holds already", () => {
  it("is shared with it and not refused on the way back", async () => {
    const root = await owner.world.newProject({ name: "Twins" });
    const moved = await owner.world.newLinkedItem("files", "projects", root, {
      name: "a",
      file: { blobId: await newBlob("same bytes") },
    });
    const share = await startShare(pool, owner, root);
    await runTransferStrictly(pool, share.id);

    const kept = await newBlob("same bytes");
    const back = await endShare(pool, owner, root);
    await runTransferStrictly(pool, back.id);
    const { rows } = await adminPool.query<{ id: string }>(
      "SELECT properties -> 'file' ->> 'blobId' AS id FROM items WHERE id = $1",
      [moved],
    );
    expect(rows).toEqual([{ id: kept }]);
  });

  it("is copied all the same, and stays without a hash, when its row has none", async () => {
    const root = await owner.world.newProject({ name: "Unhashed" });
    const blobId = await newBlob("bytes without a hash");
    const moved = await owner.world.newLinkedItem("files", "projects", root, { name: "a", file: { blobId } });
    await adminPool.query("UPDATE blobs SET content_hash = NULL WHERE id = $1", [blobId]);
    const share = await startShare(pool, owner, root);
    await runTransferStrictly(pool, share.id);

    const kept = await newBlob("bytes without a hash");
    const back = await endShare(pool, owner, root);
    await runTransferStrictly(pool, back.id);
    const { rows } = await adminPool.query<{ id: string; content_hash: string | null }>(
      `SELECT b.id, b.content_hash FROM items i JOIN blobs b ON b.tenant_id = i.tenant_id
          AND b.id::text = i.properties -> 'file' ->> 'blobId' WHERE i.id = $1`,
      [moved],
    );
    expect(rows[0]?.id).not.toBe(kept);
    expect(rows[0]?.content_hash).toBeNull();
    expect((await fileText(moved)).text).toBe("bytes without a hash");
  });
});

/** A time of its own between two writes, which the history tells apart by the millisecond. */
async function moment(): Promise<Date> {
  await sleep(20);
  const at = new Date();
  await sleep(20);
  return at;
}

function textBlock(text: string) {
  return { id: randomUUID(), type: "text" as const, text };
}

/** Lets the history of the space's pages expire and folds it, as the daily sweep does. */
async function foldHistory(spaceId: string): Promise<void> {
  const expired = "SET expires_at = now() - interval '1 hour' WHERE tenant_id = $1";
  await adminPool.query("UPDATE doc_snapshot_history " + expired, [spaceId]);
  await adminPool.query("UPDATE doc_history_updates " + expired, [spaceId]);
  const { rows } = await adminPool.query<{ id: string }>("SELECT id FROM docs WHERE tenant_id = $1", [spaceId]);
  await runInTenant(spaceId, async () => {
    for (const { id } of rows) await rebaselineDocHistory(pool, id);
  });
}

describe("a project that comes back to a person who shared it before", () => {
  const handOver = (spaceId: string, from: ShareOwner, to: ShareOwner) =>
    runAsSystem("test", () =>
      transferSpaceOwnership(pool, { spaceId, actorUserId: from.userId, newOwnerUserId: to.userId }),
    );

  async function endFor(person: ShareOwner, root: string, steps?: TransferSteps): Promise<void> {
    const back = await endShare(pool, person, root);
    if (steps) await runTransfer(pool, back.id, steps);
    else await runTransferStrictly(pool, back.id);
  }

  /**
   * The owner shares a project, hands it to a second person, who keeps it at the end, shares it again and hands it back.
   * Stops before the owner ends that second share.
   */
  async function goAroundTwoSpaces() {
    const other = await newShareOwner(adminPool, pool);
    const root = await owner.world.newProject({ name: "Garden" });
    await own(() => writePageTextBlocks(pool, root, ["Owner before"]));
    const below = await newSubpage(root, "Beds", "Owner below");
    const purged = await newSubpage(root, "Purged", "purged");
    const trashed = await newSubpage(root, "Trashed", "trashed");
    const pages = await own(() => withTransaction(pool, ensurePagesDatabase));
    await own(async () => {
      await owner.world.cp.softDeleteItem(pages.id, purged);
      await owner.world.cp.purgeExpiredTrashSubtree(purged, new Date(Date.now() + 1000));
      await owner.world.cp.softDeleteItem(pages.id, trashed);
    });
    const beforeShare = await moment();

    const first = await shareWithEditor(adminPool, pool, owner, root, other);
    await asEditor(first, async () => {
      await writePageTextBlocks(pool, root, ["Other while shared"]);
      await writePageTextBlocks(pool, below, ["Other below"]);
    });
    await handOver(first.spaceId, owner, other);
    await endFor(other, root);
    await other.world.run(async () => {
      await writePageTextBlocks(pool, root, ["Other at home"]);
      await writePageTextBlocks(pool, below, ["Below at home"]);
    });

    const second = await shareWithEditor(adminPool, pool, other, root, owner);
    await handOver(second.spaceId, other, owner);
    return {
      root,
      below,
      trashed,
      beforeShare,
      spaceId: second.spaceId,
      asOwner: <T>(work: () => Promise<T>) => asEditor(second, work),
      asOther: <T>(work: () => Promise<T>) => asEditor({ spaceId: second.spaceId, editor: other }, work),
    };
  }

  const texts = (below: string, ...written: string[]) => [
    "Owner before",
    `page:${below}`,
    "Other while shared",
    "Other at home",
    ...written,
  ];
  const BELOW = ["Owner below", "Other below", "Below at home"];

  it.each([
    { writer: "nobody", folded: false },
    { writer: "the owner", folded: false },
    { writer: "the other", folded: false },
    { writer: "nobody", folded: true },
    { writer: "the owner", folded: true },
  ])("has every text once, written by $writer in the last space, folded: $folded", async ({ writer, folded }) => {
    const round = await goAroundTwoSpaces();
    const written = writer === "nobody" ? [] : [`${writer} again`];
    const as = writer === "the owner" ? round.asOwner : round.asOther;
    if (written.length > 0) await as(() => writePageTextBlocks(pool, round.root, written));
    if (folded) await foldHistory(round.spaceId);

    await endFor(owner, round.root);

    expect(await pageTexts(round.root)).toEqual(texts(round.below, ...written));
    expect(await pageTexts(round.below)).toEqual(BELOW);
    expect(await trashedEntries(round.root)).toEqual([round.trashed]);
    const docId = await docIdOf(round.root);
    const earlier = await own(() => openDocVersionAt(pool, docId, round.beforeShare));
    expect(readPageBlocks(earlier).map(plain)).toContain("Owner before");
    expect(readPageBlocks(earlier).map(plain)).not.toContain("Other while shared");
    const { rows } = await adminPool.query(
      "SELECT 1 FROM docs WHERE tenant_id = $1 AND detached_item_id = ANY($2::uuid[])",
      [owner.tenantId, [round.root, round.below]],
    );
    expect(rows).toEqual([]);
  });

  it("ends with the same page when it stops after the preparation", async () => {
    const round = await goAroundTwoSpaces();
    const back = await endShare(pool, owner, round.root);
    await runTransfer(pool, back.id, {
      ...STEPS_WITH_WAITING_MOVE,
      return: { ...STEPS_WITH_WAITING_MOVE.return, prepare: TRANSFER_STEPS.return.prepare, move: waitingMove },
    });
    await letLeaseRunOut(adminPool, back.id);
    await runTransferStrictly(pool, back.id);

    expect(await pageTexts(round.root)).toEqual(texts(round.below));
    expect(await pageTexts(round.below)).toEqual(BELOW);
    expect(await trashedEntries(round.root)).toEqual([round.trashed]);
  });

  it("has what changed between the preparation and the move, a restored subpage included", async () => {
    const round = await goAroundTwoSpaces();
    const spacePages = await round.asOwner(() => withTransaction(pool, ensurePagesDatabase));
    const space = await spaceWorld(pool, { spaceId: round.spaceId, editor: owner });
    await round.asOwner(() => space.cp.softDeleteItem(spacePages.id, round.below));
    const writeMore: TransferStep = {
      name: "writeMore",
      run: () =>
        round.asOwner(async () => {
          await space.cp.restoreItem(spacePages.id, round.below);
          await writePageTextBlocks(pool, round.root, ["written late"]);
        }),
    };

    await endFor(owner, round.root, {
      ...TRANSFER_STEPS,
      return: { ...TRANSFER_STEPS.return, prepare: [...TRANSFER_STEPS.return.prepare, writeMore] },
    });

    expect(await pageTexts(round.root)).toEqual(texts(round.below, "written late"));
    expect(await pageTexts(round.below)).toEqual(BELOW);
    expect(await trashedEntries(round.root)).toEqual([round.trashed]);
  });

  it.each(["shared and ended twice", "handed over and handed back before the end"])(
    "comes back as written when it was %s",
    async (way) => {
      const other = await newShareOwner(adminPool, pool);
      const root = await owner.world.newProject({ name: "Shed" });
      await own(() => writePageTextBlocks(pool, root, ["one"]));
      let shared = await shareWithEditor(adminPool, pool, owner, root, other);
      await asEditor(shared, () => writePageTextBlocks(pool, root, ["two"]));
      if (way === "shared and ended twice") {
        await endFor(owner, root);
        shared = await shareWithEditor(adminPool, pool, owner, root, other);
      } else {
        await handOver(shared.spaceId, owner, other);
        await handOver(shared.spaceId, other, owner);
      }
      await asEditor(shared, () => writePageTextBlocks(pool, root, ["three"]));

      await endFor(owner, root);

      expect(await pageTexts(root)).toEqual(["one", "two", "three"]);
    },
  );
});

const waitingMove = { name: "waitingMove", run: async () => {} };

describe("a return of a page whose original waits with its owner", () => {
  async function sharedGarden() {
    const root = await owner.world.newProject({ name: "Garden" });
    await own(() => writePageTextBlocks(pool, root, [`Sow in May ${randomUUID()}`]));
    const below = await newSubpage(root, "Beds", `Owner below ${randomUUID()}`);
    const shared = await shareWithEditor(adminPool, pool, owner, root);
    const written = `Written in the space ${randomUUID()}`;
    await asEditor(shared, () => withTransaction(pool, (client) => appendPageText(client, root, written)));
    return { root, below, shared, written };
  }

  const everyText = async (...itemIds: string[]) => (await Promise.all(itemIds.map(pageTexts))).flat();

  it("reads nothing of the page's document in the move", async () => {
    const { root, below, written: inSpace } = await sharedGarden();
    const texts = await everyText(root, below);
    const back = await endShare(pool, owner, root);

    let answers = 0;
    const carrying: string[] = [];
    const written = (
      await adminPool.query<{ text: string }>(
        `SELECT encode(s.state, 'hex') AS text FROM doc_snapshots s JOIN docs d ON d.id = s.doc_id
        WHERE d.item_id = ANY($1::uuid[])
       UNION ALL
       SELECT encode(u.update, 'hex') FROM doc_updates u JOIN docs d ON d.id = u.doc_id WHERE d.item_id = ANY($1::uuid[])`,
        [[root, below]],
      )
    ).rows.map((row) => row.text);
    const observed = readingAnswersAfter(pool, MOVE_MARK, (rows) => {
      answers += 1;
      const answer = JSON.stringify(rows, (_key, value: unknown) =>
        value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value,
      );
      if (written.some((content) => answer.includes(content))) carrying.push(answer.slice(0, 200));
    });
    await runTransferStrictly(observed, back.id);

    expect(texts).toEqual(expect.arrayContaining([inSpace]));
    expect(written.length).toBeGreaterThan(1);
    expect(answers).toBeGreaterThan(0);
    expect(carrying).toEqual([]);
    expect(await everyText(root, below)).toEqual(texts);
  });

  it.each([false, true])(
    "has what was written between the preparation and the move, history folded: %s",
    async (folded) => {
      const { root, below, shared } = await sharedGarden();
      const writeMore: TransferStep = {
        name: "writeMore",
        run: async () => {
          await asEditor(shared, () => withTransaction(pool, (client) => appendPageText(client, root, "written late")));
          if (folded) await foldHistory(shared.spaceId);
        },
      };
      const back = await endShare(pool, owner, root);
      await runTransfer(pool, back.id, {
        ...TRANSFER_STEPS,
        return: { ...TRANSFER_STEPS.return, prepare: [...TRANSFER_STEPS.return.prepare, writeMore] },
      });

      expect((await transfersOf(adminPool, root)).map((transfer) => transfer.state)).toContain("done");
      expect((await pageTexts(root)).slice(1)).toEqual([
        `page:${below}`,
        expect.stringContaining("Written in the space"),
        "written late",
      ]);
      expect(await pageTexts(below)).toEqual([expect.stringContaining("Owner below")]);
    },
  );

  it.each([
    {
      lost: "the original",
      sql: "DELETE FROM docs WHERE tenant_id = $1 AND detached_item_id = $2",
    },
    {
      lost: "what the preparation recorded",
      sql: "DELETE FROM project_transfer_pages WHERE tenant_id = $1 AND item_id = $2",
    },
  ])("is moved back again when $lost is gone once the move has begun", async ({ sql }) => {
    const { root, below } = await sharedGarden();
    const back = await endShare(pool, owner, root);
    const texts = [...(await pageTexts(root)), ...(await pageTexts(below))];
    let removed = false;
    const observed = afterEachStatement(pool, async (statement) => {
      if (removed || !statement.includes("detached_item_id IS NOT NULL")) return;
      removed = true;
      // After the reading of the waiting originals has committed.
      await adminPool.query(sql, [owner.tenantId, root]);
    });

    await runTransferStrictly(observed, back.id);
    const first = (await transfersOf(adminPool, root)).find((transfer) => transfer.id === back.id);
    await letLeaseRunOut(adminPool, back.id);
    await runTransferStrictly(pool, back.id);

    expect(removed).toBe(true);
    expect(first?.state).toBe("preparing");
    expect([...(await pageTexts(root)), ...(await pageTexts(below))]).toEqual(texts);
  });
});
