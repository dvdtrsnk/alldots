import type { Pool } from "pg";
import { deleteBlocks, getBlocksMap, readPageBlocks } from "@alldots/block-model";
import * as Y from "yjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runInSpace, runInTenant, runMemberlessContentWork } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { loadDocWithClient, mutateDoc } from "../docs/docPersistence.js";
import { getDocByItemId } from "../docs/docsStore.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { purgeTrashedSubtreeWithClient } from "../chokePoint/itemTrash.js";
import { recomputePersonLastContact } from "../people/lastContact.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { PEOPLE_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  handleSyncSharedCopiesOfMemberTask,
  handleSyncSharedCopyTask,
  bringIntoSharedProject,
} from "../projectTransfer/syncSharedCopy.js";
import { setSelfPersonId } from "../selfPerson.js";
import { PAGES_MODULE_ID } from "../seed/pagesModuleKey.js";
import { personalPlace } from "../projectTransfer/locateMovedItem.js";
import { readRequestTranslation } from "../projectTransfer/translateRequest.js";
import { createFullProject, PRIVATE_TEXTS, type FullProject } from "../testSupport/projectMoveFixtures.js";
import {
  asEditor,
  endShare,
  returnedPagesOf,
  shareWithEditor,
  spaceWorld,
  type SharedProject,
  type SpaceWorld,
} from "../testSupport/projectReturnFixtures.js";
import {
  clearQueue,
  newShareOwner,
  queuedJobs,
  runTransferStrictly,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { activateMembership, endMembership, setMembershipRole } from "../tenancy/membershipsStore.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;
let project: FullProject;
let shared: SharedProject;
let space: SpaceWorld;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  owner = await newShareOwner(adminPool, pool);
  project = await createFullProject(pool, owner.world);
  shared = await shareWithEditor(adminPool, pool, owner, project.projects.root);
  space = await spaceWorld(pool, shared);
  await clearQueue(adminPool);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

/** Runs the queued jobs that follow originals, as the worker does, until none is left. */
async function drain(): Promise<number> {
  let ran = 0;
  for (;;) {
    const jobs = (await queuedJobs(adminPool)).filter(
      (job) =>
        job.task === CORE_TASK_NAMES.SYNC_SHARED_COPY || job.task === CORE_TASK_NAMES.SYNC_SHARED_COPIES_OF_MEMBER,
    );
    await clearQueue(adminPool);
    if (jobs.length === 0) return ran;
    for (const job of jobs) {
      ran++;
      await runJob(job);
    }
  }
}

async function runJob(job: { task: string; tenantId: string | null; payload: unknown }): Promise<void> {
  const tenantId = job.tenantId;
  if (tenantId === null) throw new Error("A copy is followed without a tenant");
  const handler =
    job.task === CORE_TASK_NAMES.SYNC_SHARED_COPY ? handleSyncSharedCopyTask : handleSyncSharedCopiesOfMemberTask;
  await runMemberlessContentWork(() => runInTenant(tenantId, () => handler(pool, job.payload)));
}

async function copyOf(tenantId: string, originalId: string): Promise<string> {
  const { rows } = await adminPool.query<{ copy_id: string }>(
    "SELECT copy_id FROM project_transfer_copies WHERE tenant_id = $1 AND space_tenant_id = $2 AND original_id = $3",
    [tenantId, shared.spaceId, originalId],
  );
  const copy = rows[0]?.copy_id;
  if (copy === undefined) throw new Error("There is no copy");
  return copy;
}

async function properties(tenantId: string, itemId: string): Promise<Record<string, unknown>> {
  const { rows } = await adminPool.query<{ properties: Record<string, unknown> }>(
    "SELECT properties FROM items WHERE tenant_id = $1 AND id = $2",
    [tenantId, itemId],
  );
  const item = rows[0];
  if (!item) throw new Error("There is no item");
  return item.properties;
}

async function update(who: ShareOwner, itemId: string, moduleId: string, patch: Record<string, unknown>) {
  await who.world.run(() =>
    who.world.cp.updateItem({ databaseId: who.world.databaseId(moduleId), itemId, propertiesPatch: patch }),
  );
}

async function updateCopy(itemId: string, moduleId: string, patch: Record<string, unknown>) {
  await asEditor(shared, () =>
    space.cp.updateItem({ databaseId: space.databaseId(moduleId), itemId, propertiesPatch: patch }),
  );
}

async function relate(who: ShareOwner, databaseId: string, key: string, from: string, to: string) {
  await who.world.run(async () => {
    const property = await who.world.cp.getPropertyByKey(databaseId, key);
    if (!property) throw new Error(`There is no property ${key}`);
    await who.world.cp.createRelation({ relationPropertyId: property.id, callerItemId: from, targetItemId: to });
  });
}

/** The text blocks of the page of an item, read from whichever tenant holds it. */
async function pageTexts(tenantId: string, itemId: string): Promise<string[]> {
  return runInTenant(tenantId, async () => {
    const doc = await withTransaction(pool, (client) => getDocByItemId(client, itemId));
    if (!doc) return [];
    const state = await adminPool.query<{ bytes: Buffer }>(
      `SELECT state AS bytes FROM doc_snapshots WHERE doc_id = $1
       UNION ALL SELECT update FROM doc_updates WHERE doc_id = $1`,
      [doc.id],
    );
    const ydoc = new Y.Doc();
    for (const row of state.rows) Y.applyUpdate(ydoc, row.bytes);
    return readPageBlocks(ydoc).map((block) => block.text.map((run) => run.insert).join(""));
  });
}

/** The pages the blocks of an item's page name. */
async function namedPages(tenantId: string, itemId: string): Promise<string[]> {
  return runInTenant(tenantId, () =>
    withTransaction(pool, async (client) => {
      const doc = await getDocByItemId(client, itemId);
      if (!doc) return [];
      const ydoc = await loadDocWithClient(client, doc.id);
      return readPageBlocks(ydoc).flatMap((block) => (block.pageId === null ? [] : [block.pageId]));
    }),
  );
}

/** Whether any row of the space holds the string, documents and their history included. */
async function spaceHolds(text: string): Promise<boolean> {
  const { rows } = await adminPool.query<{ found: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM items WHERE tenant_id = $1 AND properties::text LIKE '%' || $2 || '%')
         OR EXISTS (SELECT 1 FROM doc_snapshots WHERE tenant_id = $1 AND position(convert_to($2, 'utf8') in state) > 0)
         OR EXISTS (SELECT 1 FROM doc_updates WHERE tenant_id = $1 AND position(convert_to($2, 'utf8') in update) > 0)
         OR EXISTS (SELECT 1 FROM doc_history_updates WHERE tenant_id = $1 AND position(convert_to($2, 'utf8') in update) > 0)
         OR EXISTS (SELECT 1 FROM doc_snapshot_history WHERE tenant_id = $1 AND position(convert_to($2, 'utf8') in state) > 0)
         OR EXISTS (SELECT 1 FROM item_search_index WHERE tenant_id = $1 AND to_jsonb(item_search_index)::text LIKE '%' || $2 || '%')
       AS found`,
    [shared.spaceId, text],
  );
  return rows[0]?.found ?? false;
}

/** Replaces the text of the block of the original's page that reads `from`. */
async function retype(itemId: string, from: string, text: string): Promise<void> {
  await owner.world.run(async () => {
    const doc = await withTransaction(pool, (client) => getDocByItemId(client, itemId));
    if (!doc) throw new Error("There is no page");
    await mutateDoc(pool, doc.id, "user", (ydoc) => {
      const block = readPageBlocks(ydoc).find((entry) => entry.text.map((run) => run.insert).join("") === from);
      const content = block?.id ? getBlocksMap(ydoc).get(block.id)?.get("text") : undefined;
      if (!(content instanceof Y.Text)) throw new Error("There is no block");
      content.delete(0, content.length);
      content.insert(0, text);
    });
  });
}

const person = () => project.contacts.person;

type Transaction = "offer" | "write" | "confirm";

/** Runs `work` with the named transaction of a run refused, so the run stops at the commit before it. */
async function stoppedAt(transaction: Transaction, spaceId: string, work: () => Promise<unknown>): Promise<void> {
  // `spaceId` is the UUID the database gave the space the test created: DDL takes no parameter.
  const triggers: Record<Transaction, string> = {
    offer: "TRIGGER stop_run BEFORE INSERT OR UPDATE ON project_transfer_copies FOR EACH ROW",
    write: `CONSTRAINT TRIGGER stop_run AFTER INSERT OR UPDATE ON items DEFERRABLE INITIALLY DEFERRED
              FOR EACH ROW WHEN (NEW.tenant_id = '${spaceId}')`,
    confirm: `TRIGGER stop_run BEFORE UPDATE ON project_transfer_copies FOR EACH ROW
                WHEN (OLD.offer IS NOT NULL AND NEW.offer IS NULL)`,
  };
  const table = transaction === "write" ? "items" : "project_transfer_copies";
  await adminPool.query(`CREATE FUNCTION stop_run() RETURNS trigger LANGUAGE plpgsql AS
    'BEGIN RAISE EXCEPTION ''stopped''; END'`);
  await adminPool.query(`CREATE ${triggers[transaction]} EXECUTE FUNCTION stop_run()`);
  try {
    await expect(work()).rejects.toThrow("stopped");
  } finally {
    await adminPool.query(`DROP TRIGGER stop_run ON ${table}`);
    await adminPool.query("DROP FUNCTION stop_run()");
  }
}

async function newPerson(who: ShareOwner, values: Record<string, unknown>): Promise<string> {
  const databaseId = who.world.databaseId("people");
  const item = await who.world.run(() => who.world.cp.createItem({ databaseId, properties: values }));
  return item.id;
}

async function ownerBrings(projectId: string, itemId: string): Promise<string> {
  const result = await bringIntoSharedProject(pool, owner.tenantId, {
    userId: owner.userId,
    projectId,
    itemId,
    dryRun: false,
  });
  if (!("copy" in result)) throw new Error("Nothing was copied");
  return result.copy.itemId;
}

async function count(sql: string, values: readonly unknown[]): Promise<number> {
  const { rows } = await adminPool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, [...values]);
  return rows[0]?.n ?? 0;
}

function syncJob(tenantId: string, spaceId: string, originalId: string) {
  return { task: CORE_TASK_NAMES.SYNC_SHARED_COPY, tenantId, payload: { spaceId, originalId } };
}

async function firmOf(tenantId: string): Promise<{ original: string }> {
  const { rows } = await adminPool.query<{ original_id: string }>(
    "SELECT original_id FROM project_transfer_copies WHERE tenant_id = $1 AND kind = 'company'",
    [tenantId],
  );
  const original = rows[0]?.original_id;
  if (original === undefined) throw new Error("There is no company");
  return { original };
}

describe("a copy of a person or company follows its original", () => {
  let copy: string;
  beforeAll(async () => {
    copy = await copyOf(owner.tenantId, person());
  });

  it("takes each value the copy has not changed, and leaves what a member changed", async () => {
    await update(owner, person(), "people", { phones: "111", birthday: "1980-02-03" });
    await drain();
    expect(await properties(shared.spaceId, copy)).toMatchObject({ phones: "111", birthday: "1980-02-03" });

    await updateCopy(copy, "people", { phones: "222" });
    // A write of the copy queues nothing and reaches no original.
    expect(await drain()).toBe(0);
    expect(await properties(owner.tenantId, person())).toMatchObject({ phones: "111" });

    await update(owner, person(), "people", { phones: "333", birthday: "1981-02-03" });
    await drain();
    expect(await properties(shared.spaceId, copy)).toMatchObject({ phones: "222", birthday: "1981-02-03" });
    expect(await properties(owner.tenantId, person())).toMatchObject({ phones: "333" });

    // Once a member puts back what the original has, it follows again, with no run in between.
    await updateCopy(copy, "people", { phones: "333" });
    await update(owner, person(), "people", { phones: "444" });
    await drain();
    expect(await properties(shared.spaceId, copy)).toMatchObject({ phones: "444" });

    // After a run saw the two differ, only what the original has now gives the field back, not an older value.
    await updateCopy(copy, "people", { phones: "555" });
    await update(owner, person(), "people", { phones: "666" });
    await drain();
    await updateCopy(copy, "people", { phones: "444" });
    await update(owner, person(), "people", { phones: "777" });
    await drain();
    expect(await properties(shared.spaceId, copy)).toMatchObject({ phones: "444" });
    await updateCopy(copy, "people", { phones: "777" });
  });

  it("writes nothing into the notes of a copy when a run finds them unchanged", async () => {
    const updates = async () => {
      const { rows } = await adminPool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM doc_updates u JOIN docs d ON d.id = u.doc_id
          WHERE d.tenant_id = $1 AND d.item_id = $2`,
        [shared.spaceId, copy],
      );
      return rows[0]?.n;
    };
    await update(owner, person(), "people", { contact: "phone" });
    await drain();
    const before = await updates();
    await update(owner, person(), "people", { contact: "signal" });
    await drain();
    expect(await updates()).toBe(before);
  });

  it("removes the link to a company that came with the share once the original unlinks it", async () => {
    const { rows } = await adminPool.query<{ edge: string; company: string }>(
      `SELECT base -> 'companyEdges' ->> key AS edge, key AS company
         FROM project_transfer_copies, jsonb_object_keys(base -> 'companyEdges') key
        WHERE tenant_id = $1 AND space_tenant_id = $2 AND original_id = $3`,
      [owner.tenantId, shared.spaceId, person()],
    );
    const came = rows[0];
    if (!came) throw new Error("No company came with the share");
    const there = async () =>
      (await adminPool.query("SELECT 1 FROM item_relations WHERE id = $1", [came.edge])).rowCount;
    expect(await there()).toBe(1);
    await owner.world.run(async () => {
      const property = await owner.world.cp.getPropertyByKey(owner.world.databaseId("people"), "companies");
      if (!property) throw new Error("There is no companies property");
      await owner.world.cp.deleteRelation({
        relationPropertyId: property.id,
        callerItemId: person(),
        targetItemId: came.company,
      });
    });
    await drain();
    expect(await there()).toBe(0);
  });

  it("brings a linked company that was in the trash as the person was linked, once it is restored", async () => {
    const companies = owner.world.databaseId("companies");
    const late = await owner.world.run(() =>
      owner.world.cp.createItem({ databaseId: companies, properties: { name: "Restored later" } }),
    );
    await relate(owner, owner.world.databaseId("people"), "companies", person(), late.id);
    await owner.world.run(() => owner.world.cp.softDeleteItem(companies, late.id));
    await drain();
    expect(await spaceHolds("Restored later")).toBe(false);
    await owner.world.run(() => owner.world.cp.restoreItem(companies, late.id));
    await drain();
    expect(await spaceHolds("Restored later")).toBe(true);
  });

  it("adds an option the space does not have", async () => {
    const key = await owner.world.run(async () => {
      const relationship = await owner.world.cp.getPropertyByKey(owner.world.databaseId("people"), "relationship");
      if (!relationship) throw new Error("There is no relationship");
      return (await owner.world.cp.addPropertyOption(relationship.id, { label: "Neighbour" })).key;
    });
    await update(owner, person(), "people", { relationship: key });
    await drain();
    expect((await properties(shared.spaceId, copy)).relationship).toEqual(key);
    const { rows } = await adminPool.query<{ labelled: boolean }>(
      `SELECT config -> 'options' @> jsonb_build_array(jsonb_build_object('key', $2::text)) AS labelled
         FROM properties WHERE tenant_id = $1 AND key = 'relationship'`,
      [shared.spaceId, key],
    );
    expect(rows[0]?.labelled).toBe(true);
  });

  it("leaves no text that was deleted from the notes, and keeps what members wrote", async () => {
    await owner.world.run(() => writePageTextBlocks(pool, person(), ["SECRET-before-run"]));
    await retype(person(), "SECRET-before-run", "kept sentence");
    await drain();
    expect(await spaceHolds("SECRET-before-run")).toBe(false);
    expect(await pageTexts(shared.spaceId, copy)).toContain("kept sentence");

    await asEditor(shared, () => writePageTextBlocks(pool, copy, ["written by a member"]));
    await retype(person(), "kept sentence", "SECRET-between-runs");
    await retype(person(), "SECRET-between-runs", "second version");
    await drain();
    expect(await spaceHolds("SECRET-between-runs")).toBe(false);
    expect(await pageTexts(shared.spaceId, copy)).toEqual(
      expect.arrayContaining(["second version", "written by a member"]),
    );
    expect(await pageTexts(owner.tenantId, person())).not.toContain("written by a member");
  });

  it("copies a new subpage with its text", async () => {
    const { pages } = await owner.world.run(() =>
      withTransaction(pool, (client) =>
        createSubpageWithClient(client, { parent: { itemId: person() }, title: "Under Petra" }, "user"),
      ),
    );
    const subpage = pages[0]?.pageItemId;
    if (!subpage) throw new Error("No subpage was made");
    await owner.world.run(() => writePageTextBlocks(pool, subpage, ["inside the subpage"]));
    await drain();
    const subpageCopy = await copyOf(owner.tenantId, subpage);
    expect(await properties(shared.spaceId, subpageCopy)).toMatchObject({ parentItemId: copy });
    expect(await pageTexts(shared.spaceId, subpageCopy)).toContain("inside the subpage");
  });

  it("links a new company of the person and unlinks one the original unlinked", async () => {
    const added = await owner.world.run(() =>
      owner.world.cp.createItem({
        databaseId: owner.world.databaseId("companies"),
        properties: { name: "Added later" },
      }),
    );
    await relate(owner, owner.world.databaseId("people"), "companies", person(), added.id);
    await drain();
    const companyCopy = await copyOf(owner.tenantId, added.id);
    const linked = async () => {
      const { rows } = await adminPool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM item_relations
          WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)`,
        [shared.spaceId, copy, companyCopy],
      );
      return rows[0]?.n;
    };
    expect(await linked()).toBe(1);
    expect(await properties(shared.spaceId, companyCopy)).toMatchObject({ name: "Added later" });

    await update(owner, added.id, "companies", { name: "Renamed" });
    await drain();
    expect(await properties(shared.spaceId, companyCopy)).toMatchObject({ name: "Renamed" });

    await owner.world.run(async () => {
      const property = await owner.world.cp.getPropertyByKey(owner.world.databaseId("people"), "companies");
      if (!property) throw new Error("There is no property");
      await owner.world.cp.deleteRelation({
        relationPropertyId: property.id,
        callerItemId: person(),
        targetItemId: added.id,
      });
    });
    await drain();
    expect(await linked()).toBe(0);
  });

  it("stays as it is while the original is in the trash, and follows a restored one", async () => {
    const databaseId = owner.world.databaseId("people");
    await update(owner, person(), "people", { phones: "555" });
    await owner.world.run(() => owner.world.cp.softDeleteItem(databaseId, person()));
    await drain();
    expect(await properties(shared.spaceId, copy)).not.toMatchObject({ phones: "555" });
    await owner.world.run(() => owner.world.cp.restoreItem(databaseId, person()));
    await drain();
    expect(await properties(shared.spaceId, copy)).toMatchObject({ phones: "555" });
  });

  it("leaves a copy in the trash alone", async () => {
    const databaseId = space.databaseId("people");
    await asEditor(shared, () => space.cp.softDeleteItem(databaseId, copy));
    await update(owner, person(), "people", { phones: "666" });
    await drain();
    expect(await properties(shared.spaceId, copy)).toMatchObject({ phones: "555" });
    await asEditor(shared, () => space.cp.restoreItem(databaseId, copy));
    await update(owner, person(), "people", { phones: "777" });
    await drain();
    expect(await properties(shared.spaceId, copy)).toMatchObject({ phones: "777" });
  });

  it("never takes the last contact back, and writes nothing into the original", async () => {
    const before = (await properties(owner.tenantId, person())).lastContact;
    const taken = (await properties(shared.spaceId, copy)).lastContact;
    expect(taken).toEqual(before);
    await asEditor(shared, () => recomputePersonLastContact(pool, copy));
    expect((await properties(shared.spaceId, copy)).lastContact).toEqual(before);
    expect((await properties(owner.tenantId, person())).lastContact).toEqual(before);
  });

  it("takes a later last contact of the original and keeps it over an earlier one", async () => {
    const lastContact = (date: string) =>
      owner.world.run(() =>
        withTransaction(pool, (client) =>
          updateItemWithClient(
            client,
            { databaseId: owner.world.databaseId("people"), itemId: person(), propertiesPatch: { lastContact: date } },
            { allowedSystemKeys: ["lastContact"], systemOwnerProcess: PEOPLE_MODULE_ID },
          ),
        ),
      );
    await lastContact("2030-05-06");
    await drain();
    expect((await properties(shared.spaceId, copy)).lastContact).toBe("2030-05-06");
    await asEditor(shared, () => recomputePersonLastContact(pool, copy));
    expect((await properties(shared.spaceId, copy)).lastContact).toBe("2030-05-06");

    await lastContact("2029-01-01");
    await drain();
    await asEditor(shared, () => recomputePersonLastContact(pool, copy));
    expect((await properties(shared.spaceId, copy)).lastContact).toBe("2030-05-06");
  });

  it("copies nothing else of the original", async () => {
    for (const secret of Object.values(PRIVATE_TEXTS)) {
      expect({ secret, inSpace: await spaceHolds(secret) }).toEqual({ secret, inSpace: false });
    }
  });
});

// Which id a request is read with, by the state of the original and of its copy:
//   original × copy        | original named to the space | copy named to the owner's tenant
//   live × live            | the copy                    | the original
//   any other of the nine  | unchanged                   | unchanged
// An unchanged id is then handled as that item is: a trashed one as a trashed one, a purged one as unknown.
describe("a request names a copy or its original", () => {
  type State = "live" | "trashed" | "purged";
  const states: readonly State[] = ["live", "trashed", "purged"];
  const cases = states.flatMap((original) => states.map((copy) => ({ original, copy })));

  const olderThanNow = () => new Date(Date.now() + 60_000);

  async function leave(who: "original" | "copy", itemId: string, state: State): Promise<void> {
    if (state === "live") return;
    if (who === "copy") {
      await asEditor(shared, () => space.cp.softDeleteItem(space.databaseId("people"), itemId));
      if (state === "purged") {
        await space.transaction((client) => purgeTrashedSubtreeWithClient(client, itemId, olderThanNow()));
      }
      return;
    }
    await owner.world.run(() => owner.world.cp.softDeleteItem(owner.world.databaseId("people"), itemId));
    if (state === "purged") {
      await owner.world.run(() =>
        withTransaction(pool, (client) => purgeTrashedSubtreeWithClient(client, itemId, olderThanNow())),
      );
    }
  }

  it.each(cases)("original $original, copy $copy", async ({ original, copy }) => {
    const originalId = await newPerson(owner, { name: `${original} ${copy}` });
    const copyId = await ownerBrings(project.projects.root, originalId);
    await leave("original", originalId, original);
    await leave("copy", copyId, copy);

    const user = { userId: owner.userId, personalTenantId: owner.tenantId };
    const ownTenant = personalPlace(user);
    const inSpace = { tenantId: shared.spaceId, member: { userId: owner.userId, role: "owner" as const } };
    const toSpace = await readRequestTranslation(pool, user, { place: ownTenant }, inSpace);
    const toOwner = await readRequestTranslation(pool, user, { place: inSpace }, ownTenant);
    const both = original === "live" && copy === "live";
    expect(toSpace.ids.get(originalId)).toBe(both ? copyId : undefined);
    expect(toOwner.ids.get(copyId)).toBe(both ? originalId : undefined);
  });
});

describe("what a copy does not take, and what is not brought", () => {
  const companies = () => owner.world.databaseId("companies");
  const spaceCompanies = () => space.databaseId("companies");

  async function companiesProperty(who: { world: ShareOwner["world"] }) {
    const property = await who.world.run(() =>
      who.world.cp.getPropertyByKey(who.world.databaseId("people"), "companies"),
    );
    if (!property) throw new Error("There is no companies property");
    return property.id;
  }

  async function personWithFirm(name: string) {
    const original = await newPerson(owner, { name });
    const firm = await owner.world.run(() =>
      owner.world.cp.createItem({ databaseId: companies(), properties: { name: `${name} firm` } }),
    );
    await relate(owner, owner.world.databaseId("people"), "companies", original, firm.id);
    const copy = await ownerBrings(project.projects.root, original);
    const firmCopy = await copyOf(owner.tenantId, firm.id);
    await clearQueue(adminPool);
    return { original, firm: firm.id, copy, firmCopy };
  }

  async function unlinkInOriginal(original: string, firm: string) {
    const relationPropertyId = await companiesProperty(owner);
    await owner.world.run(() =>
      owner.world.cp.deleteRelation({ relationPropertyId, callerItemId: original, targetItemId: firm }),
    );
    await drain();
  }

  async function asMember(copy: string, firmCopy: string, link: boolean) {
    await asEditor(shared, async () => {
      const property = await space.cp.getPropertyByKey(space.databaseId("people"), "companies");
      if (!property) throw new Error("There is no companies property");
      const edge = { relationPropertyId: property.id, callerItemId: copy, targetItemId: firmCopy };
      await (link ? space.cp.createRelation(edge) : space.cp.deleteRelation(edge));
    });
  }

  const linked = (copy: string, firmCopy: string) =>
    count("item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)", [
      shared.spaceId,
      copy,
      firmCopy,
    ]);

  it("keeps a link a member made, also once the original unlinks the company", async () => {
    const { original, firm, copy, firmCopy } = await personWithFirm("Member links");
    await unlinkInOriginal(original, firm);
    expect(await linked(copy, firmCopy)).toBe(0);
    await asMember(copy, firmCopy, true);
    await relate(owner, owner.world.databaseId("people"), "companies", original, firm);
    await drain();
    await unlinkInOriginal(original, firm);
    expect(await linked(copy, firmCopy)).toBe(1);
  });

  it("does not link again what a member unlinked", async () => {
    const { original, copy, firmCopy } = await personWithFirm("Member unlinks");
    await asMember(copy, firmCopy, false);
    await update(owner, original, "people", { phones: "1" });
    await drain();
    expect(await linked(copy, firmCopy)).toBe(0);
  });

  it("puts no company and no note of the original under a copy in the trash", async () => {
    const { original, copy } = await personWithFirm("Trashed copy");
    await asEditor(shared, () => space.cp.softDeleteItem(space.databaseId("people"), copy));
    const added = await owner.world.run(() =>
      owner.world.cp.createItem({ databaseId: companies(), properties: { name: "SECRET-firm-of-trashed" } }),
    );
    await relate(owner, owner.world.databaseId("people"), "companies", original, added.id);
    await owner.world.run(() => writePageTextBlocks(pool, original, ["SECRET-note-of-trashed"]));
    await drain();
    expect(await spaceHolds("SECRET-firm-of-trashed")).toBe(false);
    expect(await spaceHolds("SECRET-note-of-trashed")).toBe(false);
  });

  it("makes a purged company copy anew once the original links the company again", async () => {
    const { original, firm, copy, firmCopy } = await personWithFirm("Relinked");
    await unlinkInOriginal(original, firm);
    await asEditor(shared, () => space.cp.softDeleteItem(spaceCompanies(), firmCopy));
    await space.transaction((client) => purgeTrashedSubtreeWithClient(client, firmCopy, new Date(Date.now() + 60_000)));
    await relate(owner, owner.world.databaseId("people"), "companies", original, firm);
    await drain();
    const anew = await copyOf(owner.tenantId, firm);
    expect(anew).not.toBe(firmCopy);
    expect(await linked(copy, anew)).toBe(1);
  });

  it("follows an edit of a subpage alone, and leaves a subpage copy in the trash", async () => {
    const original = await newPerson(owner, { name: "With subpage" });
    const { pages } = await owner.world.run(() =>
      withTransaction(pool, (client) =>
        createSubpageWithClient(client, { parent: { itemId: original }, title: "Deeper" }, "user"),
      ),
    );
    const subpage = pages[0]?.pageItemId ?? "";
    await owner.world.run(() => writePageTextBlocks(pool, subpage, ["first words"]));
    const copy = await ownerBrings(project.projects.root, original);
    const subpageCopy = await copyOf(owner.tenantId, subpage);
    // The page of the copy names the copied subpage, not the original's.
    expect(await namedPages(shared.spaceId, copy)).toEqual([subpageCopy]);
    await clearQueue(adminPool);

    await owner.world.run(() => writePageTextBlocks(pool, subpage, ["second words"]));
    await drain();
    expect(await pageTexts(shared.spaceId, subpageCopy)).toContain("second words");

    await asEditor(shared, () => space.cp.softDeleteItem(space.databaseId("people"), copy));
    await asEditor(shared, () => space.cp.restoreItem(space.databaseId("people"), copy));
    const pagesOfSpace = await asEditor(shared, () => space.cp.listDatabases());
    const holder = pagesOfSpace.find((database) => database.ownerModuleId === PAGES_MODULE_ID);
    if (!holder) throw new Error("The space has no database of pages");
    await asEditor(shared, () => space.cp.softDeleteItem(holder.id, subpageCopy));
    await owner.world.run(() => writePageTextBlocks(pool, subpage, ["SECRET-under-trash"]));
    await drain();
    expect(await spaceHolds("SECRET-under-trash")).toBe(false);
  });

  const bringInto = (projectId: string, itemId: string) =>
    bringIntoSharedProject(pool, owner.tenantId, { userId: owner.userId, projectId, itemId, dryRun: false });

  it("refuses a project of a space that is no shared project", async () => {
    const spaceId = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "Team" });
    const member = { userId: owner.userId, role: "owner" as const };
    const projectId = await runInSpace(spaceId, member, async () => {
      const databases = await space.cp.listDatabases();
      const projects = databases.find((database) => database.ownerModuleId === PROJECTS_MODULE_ID);
      if (!projects) throw new Error("The space has no Projects");
      return (await space.cp.createItem({ databaseId: projects.id, properties: { name: "Team work" } })).id;
    });
    await expect(bringInto(projectId, person())).rejects.toThrow("Project not found");
  });

  it.each([
    {
      name: "a project in the trash",
      project: async () => {
        const databaseId = space.databaseId(PROJECTS_MODULE_ID);
        const item = await asEditor(shared, () => space.cp.createItem({ databaseId, properties: { name: "Old" } }));
        await asEditor(shared, () => space.cp.softDeleteItem(databaseId, item.id));
        return item.id;
      },
      item: async () => person(),
      error: "Project not found",
    },
    {
      name: "an item that is neither a person nor a company",
      project: async () => project.projects.root,
      item: async () =>
        (
          await owner.world.run(() =>
            owner.world.cp.createItem({ databaseId: owner.world.projectsDatabaseId, properties: { name: "Mine" } }),
          )
        ).id,
      error: "Item not found",
    },
  ])("refuses $name", async ({ project: into, item, error }) => {
    await expect(bringInto(await into(), await item())).rejects.toThrow(error);
  });
});

describe("a person an editor brings into the project", () => {
  let editor: ShareOwner;
  let mine: string;
  const bring = (userId: string, tenantId: string, itemId: string, dryRun = false) =>
    bringIntoSharedProject(pool, tenantId, { userId, projectId: project.projects.root, itemId, dryRun });

  beforeAll(async () => {
    editor = shared.editor;
    const people = editor.world.databaseId("people");
    const companies = editor.world.databaseId("companies");
    mine = (
      await editor.world.run(() =>
        editor.world.cp.createItem({ databaseId: people, properties: { name: "Eda", phones: "9" } }),
      )
    ).id;
    const firm = await editor.world.run(() =>
      editor.world.cp.createItem({ databaseId: companies, properties: { name: "Eda's firm" } }),
    );
    await relate(editor, people, "companies", mine, firm.id);
    await editor.world.run(() => writePageTextBlocks(pool, mine, ["how Eda likes coffee"]));
    await clearQueue(adminPool);
  });

  it("says what it would copy without copying", async () => {
    await expect(bring(editor.userId, editor.tenantId, mine, true)).resolves.toEqual({
      preview: { hasNotes: true, companies: 1 },
    });
    expect(await spaceHolds("Eda")).toBe(false);
  });

  it("copies the person with notes and company once, which the owner reads", async () => {
    const [first, second] = await Promise.all([
      bring(editor.userId, editor.tenantId, mine),
      bring(editor.userId, editor.tenantId, mine),
    ]);
    expect(second).toEqual(first);
    if (!("copy" in first)) throw new Error("Nothing was copied");
    const id = first.copy.itemId;
    expect(await properties(shared.spaceId, id)).toMatchObject({ name: "Eda", phones: "9" });
    expect(await pageTexts(shared.spaceId, id)).toContain("how Eda likes coffee");
    expect(await spaceHolds("Eda's firm")).toBe(true);
  });

  it.each([
    { name: "somebody else's item", itemId: () => person(), error: "Item not found" },
    { name: "an item that is nobody's", itemId: () => "00000000-0000-4000-8000-000000000000", error: "Item not found" },
  ])("refuses $name", async ({ itemId, error }) => {
    await expect(bring(editor.userId, editor.tenantId, itemId())).rejects.toThrow(error);
  });

  it("refuses, not answers the copy, when the role is lost while the copy is being looked up", async () => {
    await bring(editor.userId, editor.tenantId, mine);
    const changeRole = (role: "editor" | "viewer") =>
      runInTenant(shared.spaceId, () =>
        withTransaction(pool, (client) => setMembershipRole(client, shared.spaceId, editor.userId, role)),
      );
    // Holds the lock of the personal tenant's copy rows, so the request waits past its first role check.
    const holder = await adminPool.connect();
    let asked: Promise<unknown>;
    try {
      await holder.query("SELECT pg_advisory_lock(hashtextextended('sharedCopyRows:' || $1::text, 0))", [
        editor.tenantId,
      ]);
      asked = expect(bring(editor.userId, editor.tenantId, mine)).rejects.toMatchObject({ code: "space_read_only" });
      await expect.poll(() => count("pg_locks WHERE locktype = 'advisory' AND NOT granted", [])).toBeGreaterThan(0);
      await changeRole("viewer");
    } finally {
      await holder.query("SELECT pg_advisory_unlock_all()");
      holder.release();
    }
    await asked;
    await changeRole("editor");
    await drain();
  });

  it("brings the person anew with their company and subpage after the copies were purged", async () => {
    const { pages } = await editor.world.run(() =>
      withTransaction(pool, (client) =>
        createSubpageWithClient(client, { parent: { itemId: mine }, title: "Under Eda" }, "user"),
      ),
    );
    await drain();
    const first = await copyOf(editor.tenantId, mine);
    const firm = (await firmOf(editor.tenantId)).original;
    const firmCopy = await copyOf(editor.tenantId, firm);
    for (const [databaseKey, itemId] of [
      ["people", first],
      ["companies", firmCopy],
    ] as const) {
      await asEditor(shared, () => space.cp.softDeleteItem(space.databaseId(databaseKey), itemId));
      await space.transaction((client) => purgeTrashedSubtreeWithClient(client, itemId, new Date(Date.now() + 60_000)));
    }

    // A late request that names the original is not sent to a copy that is no longer there.
    const user = { userId: editor.userId, personalTenantId: editor.tenantId };
    const inSpace = { tenantId: shared.spaceId, member: { userId: editor.userId, role: "editor" as const } };
    const { ids } = await readRequestTranslation(pool, user, { place: personalPlace(user) }, inSpace);
    expect(ids.has(mine)).toBe(false);

    const again = await bring(editor.userId, editor.tenantId, mine);
    if (!("copy" in again)) throw new Error("Nothing was copied");
    expect(again.copy.itemId).not.toBe(first);
    const subpage = await copyOf(editor.tenantId, pages[0]?.pageItemId ?? "");
    expect(await properties(shared.spaceId, subpage)).toMatchObject({ parentItemId: again.copy.itemId });
    expect(await copyOf(editor.tenantId, firm)).not.toBe(firmCopy);
  });

  it("copies and follows their own person by name alone", async () => {
    const people = editor.world.databaseId("people");
    const self = await newPerson(editor, { name: "Me", phones: "555-self" });
    const firm = await editor.world.run(() =>
      editor.world.cp.createItem({ databaseId: editor.world.databaseId("companies"), properties: { name: "My firm" } }),
    );
    await relate(editor, people, "companies", self, firm.id);
    await editor.world.run(() => writePageTextBlocks(pool, self, ["a note about me"]));
    await editor.world.run(() => withTransaction(pool, (client) => setSelfPersonId(client, self)));
    await clearQueue(adminPool);

    const brought = await bring(editor.userId, editor.tenantId, self);
    if (!("copy" in brought)) throw new Error("Nothing was copied");
    await update(editor, self, "people", { name: "Myself", phones: "556-self" });
    await drain();

    const taken = await properties(shared.spaceId, brought.copy.itemId);
    expect(taken.name).toBe("Myself");
    expect(taken.phones).toBeUndefined();
    expect(await pageTexts(shared.spaceId, brought.copy.itemId)).not.toContain("a note about me");
    expect(await spaceHolds("My firm")).toBe(false);
  });

  it("answers a copy in the trash and makes no second one", async () => {
    const copy = await copyOf(editor.tenantId, mine);
    await asEditor(shared, () => space.cp.softDeleteItem(space.databaseId("people"), copy));
    await expect(bring(editor.userId, editor.tenantId, mine)).resolves.toEqual({
      copy: { spaceId: shared.spaceId, itemId: copy },
    });
    expect(await copyOf(editor.tenantId, mine)).toBe(copy);
    await asEditor(shared, () => space.cp.restoreItem(space.databaseId("people"), copy));
  });

  it("refuses a viewer, and follows the person once they may write again", async () => {
    const changeRole = (role: "editor" | "viewer") =>
      runInTenant(shared.spaceId, () =>
        withTransaction(pool, (client) => setMembershipRole(client, shared.spaceId, editor.userId, role)),
      );
    const copy = await copyOf(editor.tenantId, mine);
    await changeRole("viewer");
    await expect(bring(editor.userId, editor.tenantId, mine)).rejects.toMatchObject({ code: "space_read_only" });
    // Refused before anything is looked at or recorded, also for a person that has no copy.
    const uncopied = await newPerson(editor, { name: "Not yet" });
    for (const dryRun of [true, false]) {
      await expect(bring(editor.userId, editor.tenantId, uncopied, dryRun)).rejects.toMatchObject({
        code: "space_read_only",
      });
    }
    expect(await count("project_transfer_copies WHERE original_id = $1", [uncopied])).toBe(0);
    await update(editor, mine, "people", { phones: "10" });
    await drain();
    expect(await properties(shared.spaceId, copy)).toMatchObject({ phones: "9" });

    await changeRole("editor");
    await drain();
    expect(await properties(shared.spaceId, copy)).toMatchObject({ phones: "10" });

    await runInTenant(shared.spaceId, () =>
      withTransaction(pool, (client) => endMembership(client, shared.spaceId, editor.userId, "removed")),
    );
    await update(editor, mine, "people", { phones: "11" });
    await drain();
    expect(await properties(shared.spaceId, copy)).toMatchObject({ phones: "10" });

    await runInTenant(shared.spaceId, () =>
      withTransaction(pool, (client) => activateMembership(client, shared.spaceId, editor.userId, "editor")),
    );
    await drain();
    expect(await properties(shared.spaceId, copy)).toMatchObject({ phones: "11" });
  });

  it("leaves the project's owner the person once and the editor the original, a member's change not overwritten", async () => {
    const mineCopy = await copyOf(editor.tenantId, mine);
    const petraCopy = await copyOf(owner.tenantId, person());
    const shed = await owner.world.run(() =>
      owner.world.cp.createItem({ databaseId: owner.world.projectsDatabaseId, properties: { name: "Shed" } }),
    );
    const paint = await owner.world.newLinkedItem("tasks", "project", shed.id, { name: "Paint" });
    await owner.world.link("tasks", "people", paint, person());
    const second = await shareWithEditor(adminPool, pool, owner, shed.id);
    const { rows: shedCopies } = await adminPool.query<{ copy_id: string }>(
      "SELECT copy_id FROM project_transfer_copies WHERE space_tenant_id = $1 AND original_id = $2",
      [second.spaceId, person()],
    );
    await update(owner, person(), "people", { emails: null });
    await drain();
    await updateCopy(petraCopy, "people", { phones: "member's number", emails: "member@example.test" });
    await update(owner, person(), "people", { phones: "999" });
    await drain();
    const transfer = await endShare(pool, owner, project.projects.root);
    await runTransferStrictly(pool, transfer.id);

    expect(await properties(owner.tenantId, person())).toMatchObject({ phones: "999" });
    // What the return filled in does not reach the other project's copy.
    await drain();
    expect((await properties(second.spaceId, shedCopies[0]?.copy_id ?? "")).emails).not.toBe("member@example.test");
    const [returned] = await returnedPagesOf(adminPool, owner.tenantId, person());
    expect(await pageTexts(owner.tenantId, returned ?? "")).toEqual(
      expect.arrayContaining(["written by a member", expect.stringContaining("member's number")]),
    );
    expect(await pageTexts(owner.tenantId, person())).not.toContain("written by a member");
    expect(await properties(owner.tenantId, mineCopy)).toMatchObject({ name: "Eda" });
    expect(await properties(editor.tenantId, mine)).toMatchObject({ name: "Eda", phones: "11" });
  });
});

describe("a run of the copy that stops", () => {
  let projectId: string;
  let stopped: SharedProject;
  beforeAll(async () => {
    projectId = (
      await owner.world.run(() =>
        owner.world.cp.createItem({ databaseId: owner.world.projectsDatabaseId, properties: { name: "Stops" } }),
      )
    ).id;
    stopped = await shareWithEditor(adminPool, pool, owner, projectId);
    await clearQueue(adminPool);
  });
  const job = (originalId: string) => syncJob(owner.tenantId, stopped.spaceId, originalId);

  it.each<Transaction>(["offer", "write", "confirm"])(
    "makes one person, company, subpage and edge when the %s is refused and two runs follow at once",
    async (transaction) => {
      const name = `Stopped at ${transaction}`;
      const original = await newPerson(owner, { name });
      const firm = await owner.world.run(() =>
        owner.world.cp.createItem({
          databaseId: owner.world.databaseId("companies"),
          properties: { name: `${name} firm` },
        }),
      );
      await relate(owner, owner.world.databaseId("people"), "companies", original, firm.id);
      await owner.world.run(() =>
        withTransaction(pool, (client) =>
          createSubpageWithClient(client, { parent: { itemId: original }, title: `${name} under` }, "user"),
        ),
      );
      await clearQueue(adminPool);
      const bring = () => ownerBrings(projectId, original);

      await stoppedAt(transaction, stopped.spaceId, bring);
      const [copy] = await Promise.all([bring(), runJob(job(original))]);
      await runJob(job(original));
      await drain();

      const named = "items WHERE tenant_id = $1 AND (properties ->> 'name' = $2 OR properties ->> 'title' = $2)";
      for (const title of [name, `${name} firm`, `${name} under`]) {
        expect({ title, n: await count(named, [stopped.spaceId, title]) }).toEqual({ title, n: 1 });
      }
      expect(
        await count("item_relations WHERE tenant_id = $1 AND (item_a = $2 OR item_b = $2)", [stopped.spaceId, copy]),
      ).toBe(1);
      expect(await count("project_transfer_copies WHERE tenant_id = $1 AND offer IS NOT NULL", [owner.tenantId])).toBe(
        0,
      );
    },
  );

  it.each([
    { name: "brings the next value of the original", members: null, expected: "3" },
    { name: "keeps what a member changed in between", members: "99", expected: "99" },
  ])("$name after a run that stopped before its confirmation", async ({ members, expected }) => {
    const original = await newPerson(owner, { name: `After a stop ${expected}`, phones: "1" });
    const copy = await ownerBrings(projectId, original);
    await clearQueue(adminPool);
    await update(owner, original, "people", { phones: "2" });
    await clearQueue(adminPool);
    await stoppedAt("confirm", stopped.spaceId, () => runJob(job(original)));
    expect(await properties(stopped.spaceId, copy)).toMatchObject({ phones: "2" });
    if (members !== null) {
      const world = await spaceWorld(pool, stopped);
      await asEditor(stopped, () =>
        world.cp.updateItem({
          databaseId: world.databaseId("people"),
          itemId: copy,
          propertiesPatch: { phones: members },
        }),
      );
    }

    await update(owner, original, "people", { phones: "3" });
    await drain();
    expect(await properties(stopped.spaceId, copy)).toMatchObject({ phones: expected });
  });

  it("makes a purged copy anew also while an offer for it is unconfirmed", async () => {
    const original = await newPerson(owner, { name: "Purged while offered", phones: "1" });
    const copy = await ownerBrings(projectId, original);
    await update(owner, original, "people", { phones: "2" });
    await clearQueue(adminPool);
    await stoppedAt("confirm", stopped.spaceId, () => runJob(job(original)));
    const world = await spaceWorld(pool, stopped);
    await asEditor(stopped, () => world.cp.softDeleteItem(world.databaseId("people"), copy));
    await world.transaction((client) => purgeTrashedSubtreeWithClient(client, copy, new Date(Date.now() + 60_000)));

    const again = await ownerBrings(projectId, original);
    expect(again).not.toBe(copy);
    expect(await properties(stopped.spaceId, again)).toMatchObject({ phones: "2" });
  });

  it.each<{ transaction: Transaction; after: string }>([
    { transaction: "write", after: "offer" },
    { transaction: "confirm", after: "write" },
  ])("leaves the owner the person once and no member's change when the sharing ends after the $after", async (stop) => {
    const project = await owner.world.run(() =>
      owner.world.cp.createItem({
        databaseId: owner.world.projectsDatabaseId,
        properties: { name: `Ends after the ${stop.after}` },
      }),
    );
    const second = await shareWithEditor(adminPool, pool, owner, project.id);
    const followed = await newPerson(owner, { name: `Followed ${stop.after}`, phones: "1" });
    await ownerBrings(project.id, followed);
    await update(owner, followed, "people", { phones: "2" });
    const brought = await newPerson(owner, { name: `Brought ${stop.after}`, phones: "7" });
    await clearQueue(adminPool);
    await stoppedAt(stop.transaction, second.spaceId, () => runJob(syncJob(owner.tenantId, second.spaceId, followed)));
    await stoppedAt(stop.transaction, second.spaceId, () => ownerBrings(project.id, brought));

    const transfer = await endShare(pool, owner, project.id);
    await runTransferStrictly(pool, transfer.id);
    await drain();

    for (const [original, name, phones] of [
      [followed, `Followed ${stop.after}`, "2"],
      [brought, `Brought ${stop.after}`, "7"],
    ] as const) {
      expect(await count("items WHERE tenant_id = $1 AND properties ->> 'name' = $2", [owner.tenantId, name])).toBe(1);
      expect(await properties(owner.tenantId, original)).toMatchObject({ phones });
      // A member's differing value would be noted on the person's page.
      expect((await pageTexts(owner.tenantId, original)).join("")).toBe("");
    }
  });

  it("puts what a member wrote into a block the original deletes into a block of its own, once", async () => {
    const original = await newPerson(owner, { name: "Blocks" });
    await owner.world.run(() => writePageTextBlocks(pool, original, ["kept by the owner", "removed by the owner"]));
    const copy = await ownerBrings(projectId, original);
    await drain();

    await asEditor(stopped, async () => {
      const doc = await withTransaction(pool, (client) => getDocByItemId(client, copy));
      if (!doc) throw new Error("There is no page");
      await mutateDoc(pool, doc.id, "user", (ydoc) => {
        const block = readPageBlocks(ydoc)[1];
        const content = block?.id ? getBlocksMap(ydoc).get(block.id)?.get("text") : undefined;
        if (!(content instanceof Y.Text)) throw new Error("There is no block");
        content.insert(content.length, " and a member");
      });
    });
    await owner.world.run(async () => {
      const doc = await withTransaction(pool, (client) => getDocByItemId(client, original));
      if (!doc) throw new Error("There is no page");
      await mutateDoc(pool, doc.id, "user", (ydoc) => {
        const block = readPageBlocks(ydoc)[1];
        if (!block?.id) throw new Error("There is no block");
        deleteBlocks(ydoc, [block.id]);
      });
    });

    await drain();
    expect(await pageTexts(stopped.spaceId, copy)).toEqual(["kept by the owner", " and a member"]);
    await runJob(job(original));
    expect(await pageTexts(stopped.spaceId, copy)).toEqual(["kept by the owner", " and a member"]);
  });
});
