import type { Pool } from "pg";
import { getBlocksMap, readPageBlocks } from "@alldots/block-model";
import * as Y from "yjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runInTenant, runMemberlessContentWork } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { mutateDoc } from "../docs/docPersistence.js";
import { getDocByItemId } from "../docs/docsStore.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { purgeTrashedSubtreeWithClient } from "../chokePoint/itemTrash.js";
import { recomputePersonLastContact } from "../people/lastContact.js";
import {
  handleSyncSharedCopiesOfMemberTask,
  handleSyncSharedCopyTask,
  bringIntoSharedProject,
} from "../projectTransfer/syncSharedCopy.js";
import { createFullProject, PRIVATE_TEXTS, type FullProject } from "../testSupport/projectMoveFixtures.js";
import {
  asEditor,
  endShare,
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

  it("gives the same copy after a run that stopped, two at once and a repeat", async () => {
    await update(owner, person(), "people", { phones: "888" });
    const jobs = (await queuedJobs(adminPool)).filter((job) => job.task === CORE_TASK_NAMES.SYNC_SHARED_COPY);
    await clearQueue(adminPool);
    const job = jobs[0];
    if (!job) throw new Error("No job was queued");

    // The last write of a run is the base: a run that fails there leaves nothing behind.
    await adminPool.query(`CREATE FUNCTION refuse_base() RETURNS trigger LANGUAGE plpgsql AS
      'BEGIN RAISE EXCEPTION ''refused''; END'`);
    await adminPool.query(
      "CREATE TRIGGER refuse_base BEFORE UPDATE ON project_transfer_copies FOR EACH ROW EXECUTE FUNCTION refuse_base()",
    );
    try {
      await expect(runJob(job)).rejects.toThrow("refused");
    } finally {
      await adminPool.query("DROP TRIGGER refuse_base ON project_transfer_copies");
      await adminPool.query("DROP FUNCTION refuse_base()");
    }
    expect(await properties(shared.spaceId, copy)).toMatchObject({ phones: "777" });

    await Promise.all([runJob(job), runJob(job)]);
    await runJob(job);
    expect(await properties(shared.spaceId, copy)).toMatchObject({ phones: "888" });
    const { rows } = await adminPool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND properties ->> 'name' = 'Added later'",
      [shared.spaceId],
    );
    expect(rows[0]?.n).toBeLessThanOrEqual(1);
  });

  it("never takes the last contact back, and writes nothing into the original", async () => {
    const before = (await properties(owner.tenantId, person())).lastContact;
    const taken = (await properties(shared.spaceId, copy)).lastContact;
    expect(taken).toEqual(before);
    await asEditor(shared, () => recomputePersonLastContact(pool, copy));
    expect((await properties(shared.spaceId, copy)).lastContact).toEqual(before);
    expect((await properties(owner.tenantId, person())).lastContact).toEqual(before);
  });

  it("copies nothing else of the original", async () => {
    for (const secret of Object.values(PRIVATE_TEXTS)) {
      expect({ secret, inSpace: await spaceHolds(secret) }).toEqual({ secret, inSpace: false });
    }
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

    const again = await bring(editor.userId, editor.tenantId, mine);
    if (!("copy" in again)) throw new Error("Nothing was copied");
    expect(again.copy.itemId).not.toBe(first);
    const subpage = await copyOf(editor.tenantId, pages[0]?.pageItemId ?? "");
    expect(await properties(shared.spaceId, subpage)).toMatchObject({ parentItemId: again.copy.itemId });
    expect(await copyOf(editor.tenantId, firm)).not.toBe(firmCopy);
  });

  it("refuses a viewer, and follows the person once they may write again", async () => {
    const changeRole = (role: "editor" | "viewer") =>
      runInTenant(shared.spaceId, () =>
        withTransaction(pool, (client) => setMembershipRole(client, shared.spaceId, editor.userId, role)),
      );
    const copy = await copyOf(editor.tenantId, mine);
    await changeRole("viewer");
    await expect(bring(editor.userId, editor.tenantId, mine)).rejects.toMatchObject({ code: "space_read_only" });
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
    // What the return filled in reaches the other project's copy.
    await drain();
    expect(await properties(second.spaceId, shedCopies[0]?.copy_id ?? "")).toMatchObject({
      emails: "member@example.test",
    });
    expect(await pageTexts(owner.tenantId, person())).toEqual(
      expect.arrayContaining(["written by a member", expect.stringContaining("member's number")]),
    );
    expect(await properties(owner.tenantId, mineCopy)).toMatchObject({ name: "Eda" });
    expect(await properties(editor.tenantId, mine)).toMatchObject({ name: "Eda", phones: "11" });
  });
});
