import { AsyncResource } from "node:async_hooks";
import type { Pool } from "pg";
import * as Y from "yjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAsSystem } from "@alldots/shared";
import { withTransaction } from "../../db/pool.js";
import { loadDoc } from "../../docs/docPersistence.js";
import { createDocStore } from "../../docs/docStore.js";
import { searchItems } from "../../mail/search.js";
import { handleItemSearchPageTextTask } from "../../search/pageTextJob.js";
import { writePageTextBlocks } from "../../testSupport/pageFixtures.js";
import { afterEachStatement } from "../../testSupport/lostConnection.js";
import { countBackendsWaitingForLock } from "../../testSupport/lockWaits.js";
import {
  asEditor,
  endShare,
  returnedPagesOf,
  spaceWorld,
  type SharedProject,
} from "../../testSupport/projectReturnFixtures.js";
import {
  clearQueue,
  newShareOwner,
  queuedJobs,
  runTransferStrictly,
} from "../../testSupport/projectTransferFixtures.js";
import {
  copyIn,
  drainSyncJobs,
  endA,
  findStrings,
  memberWorksInA,
  OWNED,
  PLANTED,
  runSyncJob,
  shareA,
  shareB,
  twoProjects,
  type TwoProjects,
} from "../../testSupport/returnedContentFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { bringIntoSharedProject } from "../syncSharedCopy.js";

let adminPool: Pool;
let pool: Pool;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

const SECRETS = Object.values(PLANTED);
/** What member a left on the returned pages: everything the owner has of A but the filled fields and the company. */
const ON_RETURNED_PAGES = [
  PLANTED.phone,
  PLANTED.email,
  PLANTED.note,
  PLANTED.subpageText,
  PLANTED.web,
  PLANTED.companyNote,
  PLANTED.companySubpageText,
];

async function properties(tenantId: string, itemId: string): Promise<Record<string, unknown>> {
  const { rows } = await adminPool.query<{ properties: Record<string, unknown> }>(
    "SELECT properties FROM items WHERE tenant_id = $1 AND id = $2",
    [tenantId, itemId],
  );
  const item = rows[0];
  if (!item) throw new Error("There is no item");
  return item.properties;
}

async function trashAndRestore(world: TwoProjects, moduleId: string, itemId: string): Promise<void> {
  const { owner } = world;
  const databaseId = moduleId === "pages" ? await pagesDatabaseOf(owner.tenantId) : owner.world.databaseId(moduleId);
  await owner.world.run(() => owner.world.cp.softDeleteItem(databaseId, itemId));
  await owner.world.run(() => owner.world.cp.restoreItem(databaseId, itemId));
}

async function pagesDatabaseOf(tenantId: string): Promise<string> {
  const { rows } = await adminPool.query<{ id: string }>(
    "SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'pages'",
    [tenantId],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error("There is no Pages database");
  return id;
}

/** What member b can see of the person and the company: by reads, by search and by the sync of every document. */
async function seenByB(b: SharedProject): Promise<string> {
  const space = await spaceWorld(pool, b);
  const seen: unknown[] = [];
  for (const moduleId of ["people", "companies", "pages"]) {
    const databases = await asEditor(b, () => space.cp.listDatabases());
    const database = databases.find((candidate) => candidate.ownerModuleId === moduleId);
    if (!database) continue;
    const { rows } = await adminPool.query<{ id: string }>(
      "SELECT id FROM items WHERE tenant_id = $1 AND database_id = $2",
      [b.spaceId, database.id],
    );
    for (const { id } of rows) {
      seen.push(await asEditor(b, () => space.cp.getItem(database.id, id)));
      seen.push(await asEditor(b, () => space.cp.listItemRelations(id)));
    }
    for (const secret of SECRETS) {
      const hits = await space.transaction((client) =>
        searchItems(client, { databaseId: database.id, query: `"${secret}"` }),
      );
      expect({ secret, hits }).toEqual({ secret, hits: [] });
    }
    seen.push(database);
    seen.push(await asEditor(b, () => space.cp.listProperties(database.id)));
  }
  const { rows: docs } = await adminPool.query<{ id: string }>("SELECT id FROM docs WHERE tenant_id = $1", [b.spaceId]);
  for (const { id } of docs) {
    // What a socket with an empty state vector is sent.
    const doc = await asEditor(b, () => loadDoc(pool, id));
    seen.push(Buffer.from(Y.encodeStateAsUpdate(doc)).toString("utf8"));
  }
  return JSON.stringify(seen).toLowerCase();
}

async function expectNothingOfAInB(b: SharedProject): Promise<void> {
  expect(await findStrings(adminPool, b.spaceId, SECRETS)).toEqual([]);
  const seen = await seenByB(b);
  expect(SECRETS.filter((secret) => seen.includes(secret.toLowerCase()))).toEqual([]);
}

/** Changes the owner makes to the original after A ended, which B has to get. */
const AFTER_THE_END = { name: "Petra Ownrenamed", note: "Ownlatersentence" };

type Order = "B was shared all the time" | "B is shared only afterwards" | "the person is brought into B";

async function returnedAndSharedWithB(order: Order) {
  const owner = await newShareOwner(adminPool, pool);
  const world = await twoProjects(adminPool, pool, owner, { personInB: order !== "the person is brought into B" });
  const a = await shareA(adminPool, pool, world);
  let b: SharedProject | undefined;
  if (order === "B was shared all the time") b = await shareB(adminPool, pool, world);
  await memberWorksInA(pool, a);
  await clearQueue(adminPool);
  await endA(pool, world);
  await drainSyncJobs(adminPool, pool);
  b ??= await shareB(adminPool, pool, world);
  if (order === "the person is brought into B") {
    await bringIntoSharedProject(pool, owner.tenantId, {
      userId: owner.userId,
      projectId: world.projectB,
      itemId: world.person,
      dryRun: false,
    });
  }
  await owner.world.run(() =>
    owner.world.cp.updateItem({
      databaseId: owner.world.databaseId("people"),
      itemId: world.person,
      propertiesPatch: { name: AFTER_THE_END.name },
    }),
  );
  await owner.world.run(() => writePageTextBlocks(pool, world.person, [AFTER_THE_END.note]));
  await drainSyncJobs(adminPool, pool);
  return { owner, world, b };
}

describe("what a returned project left at a person, seen from project B", () => {
  it.each<Order>(["B was shared all the time", "B is shared only afterwards", "the person is brought into B"])(
    "holds nothing of project A when %s",
    { timeout: 120_000 },
    async (order) => {
      const { owner, world, b } = await returnedAndSharedWithB(order);
      const people = await copyIn(adminPool, b, world.person);

      await expectNothingOfAInB(b);

      // The owner's own values are in B, and what they changed after A ended.
      expect(await properties(b.spaceId, people)).toMatchObject({
        name: AFTER_THE_END.name,
        phones: OWNED.phone,
        emails: OWNED.email,
      });
      const inB = await seenByB(b);
      for (const own of [OWNED.note, AFTER_THE_END.note, OWNED.company]) expect(inB).toContain(own.toLowerCase());

      // The owner reads all of it: the filled birthday and the company at the person, the rest on the returned page.
      expect(await properties(owner.tenantId, world.person)).toMatchObject({ birthday: PLANTED.birthday });
      const mine = await findStrings(adminPool, owner.tenantId, SECRETS);
      expect(new Set(mine.map((hit) => hit.text))).toEqual(new Set(SECRETS));
      const [page, ...more] = await returnedPagesOf(adminPool, owner.tenantId, world.person);
      expect(more).toEqual([]);
      if (page === undefined) throw new Error("There is no returned page");
      const pages = await pagesDatabaseOf(owner.tenantId);
      await owner.world.run(() => handleItemSearchPageTextTask(pool, { itemId: page }));
      const hits = await owner.world.run(() =>
        withTransaction(pool, (client) => searchItems(client, { databaseId: pages, query: PLANTED.note })),
      );
      expect(hits.map((hit) => hit.itemId)).toContain(page);

      await trashAndRestore(world, "people", world.person);
      await trashAndRestore(world, "pages", page);
      // A repeat with the same key answers the first copy, which has no block.
      const duplicate = () =>
        owner.world.run(() =>
          createDocStore(pool).duplicatePage(page, { origin: "user", locale: "en" }, undefined, {
            key: "returned-page",
            userId: owner.userId,
          }),
        );
      const first = await duplicate();
      expect(first.blockId).toBeNull();
      expect(await duplicate()).toEqual(first);
      await drainSyncJobs(adminPool, pool);

      expect(await returnedPagesOf(adminPool, owner.tenantId, world.person)).toHaveLength(2);
      await expectNothingOfAInB(b);
    },
  );

  it("is on the returned page of the person and of the company, and nowhere in the original's own document", async () => {
    const { owner, world } = await returnedAndSharedWithB("B was shared all the time");
    const pages = [
      ...(await returnedPagesOf(adminPool, owner.tenantId, world.person)),
      ...(await returnedPagesOf(adminPool, owner.tenantId, world.company)),
    ];
    expect(pages).toHaveLength(2);
    const texts = await Promise.all(
      pages.map(async (page) => JSON.stringify(await pageAndSubpages(owner.tenantId, page))),
    );
    for (const secret of ON_RETURNED_PAGES) expect(texts.join("\n")).toContain(secret);
    const original = await pageAndSubpages(owner.tenantId, world.person);
    expect(JSON.stringify(original)).not.toContain(PLANTED.note);
  });

  it("gives A's members the birthday and the company again, and nothing twice", { timeout: 120_000 }, async () => {
    const { owner, world } = await returnedAndSharedWithB("B was shared all the time");
    const before = await returnedPagesOf(adminPool, owner.tenantId, world.person);

    const again = await shareA(adminPool, pool, world);
    expect(await properties(again.shared.spaceId, again.person)).toMatchObject({ birthday: PLANTED.birthday });
    const spaceHits = await findStrings(adminPool, again.shared.spaceId, [PLANTED.newCompany, PLANTED.relationship]);
    expect(new Set(spaceHits.map((hit) => hit.text))).toEqual(new Set([PLANTED.newCompany, PLANTED.relationship]));
    expect(await findStrings(adminPool, again.shared.spaceId, ON_RETURNED_PAGES)).toEqual([]);
    // The copy that follows the original for the same project keeps what that project's return filled.
    await owner.world.run(() =>
      owner.world.cp.updateItem({
        databaseId: owner.world.databaseId("people"),
        itemId: world.person,
        propertiesPatch: { name: "Petra Followed" },
      }),
    );
    await drainSyncJobs(adminPool, pool);
    expect(await properties(again.shared.spaceId, again.person)).toMatchObject({
      name: "Petra Followed",
      birthday: PLANTED.birthday,
    });

    const end = await endShare(pool, owner, world.projectA);
    await runTransferStrictly(pool, end.id);
    expect(await returnedPagesOf(adminPool, owner.tenantId, world.person)).toEqual(before);
    const { rows } = await adminPool.query<{ n: number; distinct: number }>(
      `SELECT count(*)::int AS n, count(DISTINCT (item_id, property_id, value))::int AS distinct
         FROM project_returned_values WHERE tenant_id = $1`,
      [owner.tenantId],
    );
    expect(rows[0]?.n).toBe(rows[0]?.distinct);
  });

  it(
    "lets the owner's replaced and typed-again birthday, and an own address added beside a filled one, cross",
    { timeout: 120_000 },
    async () => {
      const { owner, world, b } = await returnedAndSharedWithB("B was shared all the time");
      const copy = await copyIn(adminPool, b, world.person);
      const set = async (patch: Record<string, unknown>) => {
        await owner.world.run(() =>
          owner.world.cp.updateItem({
            databaseId: owner.world.databaseId("people"),
            itemId: world.person,
            propertiesPatch: patch,
          }),
        );
        await drainSyncJobs(adminPool, pool);
      };

      // The owner sends the flag the return had set too; it is theirs with the new date.
      await set({ birthday: "1980-01-02", birthdayYearKnown: true });
      expect(await properties(b.spaceId, copy)).toMatchObject({ birthday: "1980-01-02", birthdayYearKnown: true });
      await set({ birthday: PLANTED.birthday });
      expect(await properties(b.spaceId, copy)).toMatchObject({ birthday: PLANTED.birthday });
      await set({ emails: `${OWNED.email}, own.second@green.example` });
      expect(await properties(b.spaceId, copy)).toMatchObject({ emails: `${OWNED.email}, own.second@green.example` });
    },
  );

  it.each([
    {
      field: "emails",
      returned: `${OWNED.email}, ${PLANTED.email}`,
      own: ["own.second@green.example", "own.third@green.example"],
    },
    { field: "phones", returned: PLANTED.phone, own: ["+420 222 333 444", "+420 333 444 555"] },
  ])(
    "leaves only the returned entries of $field out of another project",
    { timeout: 120_000 },
    async ({ field, returned, own }) => {
      const owner = await newShareOwner(adminPool, pool);
      const world = await twoProjects(adminPool, pool, owner);
      const set = (value: string) =>
        owner.world.run(() =>
          owner.world.cp.updateItem({
            databaseId: owner.world.databaseId("people"),
            itemId: world.person,
            propertiesPatch: { [field]: value },
          }),
        );
      // With nothing of the owner's in the field, the return fills it with what the member wrote.
      await set("");
      const a = await shareA(adminPool, pool, world);
      await memberWorksInA(pool, a);
      await clearQueue(adminPool);
      await endA(pool, world);
      expect(await properties(owner.tenantId, world.person)).toMatchObject({ [field]: returned });

      const b = await shareB(adminPool, pool, world);
      const inB = await copyIn(adminPool, b, world.person);
      expect(await properties(b.spaceId, inB)).not.toHaveProperty(field);

      const all = [returned, ...own].join("\n");
      await set(all);
      await drainSyncJobs(adminPool, pool);
      expect(await properties(b.spaceId, inB)).toMatchObject({ [field]: own.join("\n") });

      const again = await shareA(adminPool, pool, world);
      expect(await properties(again.shared.spaceId, again.person)).toMatchObject({ [field]: all });
    },
  );

  it(
    "keeps a returned company off the person while another link brings it to B, and records only what a copy filled",
    { timeout: 120_000 },
    async () => {
      const owner = await newShareOwner(adminPool, pool);
      const world = await twoProjects(adminPool, pool, owner);
      const a = await shareA(adminPool, pool, world);
      await memberWorksInA(pool, a);
      const added = await asEditor(a.shared, async () => {
        const people = a.space.databaseId("people");
        const link = await a.space.cp.getPropertyByKey(people, "companies");
        if (!link) throw new Error("There is no companies property");
        const person = await a.space.cp.createItem({ databaseId: people, properties: { name: "Added Member" } });
        await a.space.cp.createRelation({
          relationPropertyId: link.id,
          callerItemId: person.id,
          targetItemId: a.company,
        });
        return person.id;
      });
      // No writer of the space sets a last contact by hand.
      await adminPool.query(
        `UPDATE items SET properties = properties || '{"lastContact":"2027-01-01"}' WHERE tenant_id = $1 AND id = $2`,
        [a.shared.spaceId, a.person],
      );
      await endA(pool, world);

      expect(await properties(owner.tenantId, world.person)).toMatchObject({ lastContact: "2027-01-01" });
      const recorded = await adminPool.query(
        `SELECT 1 FROM project_returned_values v
           JOIN properties p ON p.tenant_id = v.tenant_id AND p.id = v.property_id
          WHERE v.tenant_id = $1 AND (p.key = 'lastContact' OR v.item_id = $2)`,
        [owner.tenantId, added],
      );
      expect(recorded.rows).toEqual([]);

      const { rows } = await adminPool.query<{ id: string }>(
        "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'name' = $2",
        [owner.tenantId, PLANTED.newCompany],
      );
      const company = rows[0]?.id;
      if (company === undefined) throw new Error("The company did not come back");
      const other = await owner.world.run(() =>
        owner.world.cp.createItem({ databaseId: owner.world.databaseId("people"), properties: { name: "Quinn" } }),
      );
      await owner.world.link("people", "companies", other.id, company);
      await owner.world.link("projects", "people", world.projectB, other.id);
      await clearQueue(adminPool);
      const b = await shareB(adminPool, pool, world);

      const companyInB = await copyIn(adminPool, b, company);
      const linked = await adminPool.query<{ other: string }>(
        `SELECT CASE WHEN item_a = $2 THEN item_b ELSE item_a END AS other FROM item_relations
          WHERE tenant_id = $1 AND $2 IN (item_a, item_b)`,
        [b.spaceId, companyInB],
      );
      expect(linked.rows).toEqual([{ other: await copyIn(adminPool, b, other.id) }]);
    },
  );

  it.each(["linking", "unlinking"] as const)(
    "makes %s a company wait for whoever reads the person for a copy",
    { timeout: 120_000 },
    async (change) => {
      const owner = await newShareOwner(adminPool, pool);
      const world = await twoProjects(adminPool, pool, owner);
      // Only a tenant whose originals are followed locks them.
      await shareA(adminPool, pool, world);
      const relation = await owner.world.run(() =>
        owner.world.cp.getPropertyByKey(owner.world.databaseId("people"), "companies"),
      );
      if (!relation) throw new Error("There is no companies property");
      const ref = { relationPropertyId: relation.id, callerItemId: world.person, targetItemId: world.company };
      if (change === "linking") await owner.world.run(() => owner.world.cp.deleteRelation(ref));

      const reader = await adminPool.connect();
      let writing: Promise<unknown> = Promise.resolve();
      let settled = false;
      try {
        await reader.query("BEGIN");
        // The lock a copy's reader takes, held as long as the test needs.
        await reader.query("SELECT 1 FROM items WHERE tenant_id = $1 AND id = $2 FOR NO KEY UPDATE", [
          owner.tenantId,
          world.person,
        ]);
        writing = owner.world
          .run(async () => {
            if (change === "linking") await owner.world.cp.createRelation(ref);
            else await owner.world.cp.deleteRelation(ref);
          })
          .finally(() => {
            settled = true;
          });
        while (!settled && (await countBackendsWaitingForLock(adminPool)) === 0) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(settled).toBe(false);
      } finally {
        await reader.query("ROLLBACK");
        reader.release();
        await writing;
      }
    },
  );

  it("lets a company the owner unlinks and links again cross", { timeout: 120_000 }, async () => {
    const { owner, world, b } = await returnedAndSharedWithB("B was shared all the time");
    const { rows } = await adminPool.query<{ id: string }>(
      "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'name' = $2",
      [owner.tenantId, PLANTED.newCompany],
    );
    const company = rows[0]?.id;
    if (company === undefined) throw new Error("The company did not come back");
    const relation = await owner.world.run(() =>
      owner.world.cp.getPropertyByKey(owner.world.databaseId("people"), "companies"),
    );
    if (!relation) throw new Error("There is no companies property");

    await owner.world.run(() =>
      owner.world.cp.deleteRelation({
        relationPropertyId: relation.id,
        callerItemId: world.person,
        targetItemId: company,
      }),
    );
    await owner.world.link("people", "companies", world.person, company);
    await drainSyncJobs(adminPool, pool);

    const kept = await adminPool.query(
      "SELECT 1 FROM project_returned_values WHERE tenant_id = $1 AND value = to_jsonb($2::text)",
      [owner.tenantId, company],
    );
    expect(kept.rows).toEqual([]);
    expect(await findStrings(adminPool, b.spaceId, [PLANTED.newCompany])).not.toEqual([]);
  });
});

/** The documents of the item and of what is under it, the pages a sharing left left out unless the item is one. */
async function pageAndSubpages(tenantId: string, itemId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ id: string }>(
    `WITH RECURSIVE tree AS (
       SELECT id FROM items WHERE tenant_id = $1 AND id = $2
       UNION ALL
       SELECT i.id FROM items i JOIN tree ON i.tenant_id = $1 AND i.properties ->> 'parentItemId' = tree.id::text
        WHERE NOT EXISTS (SELECT 1 FROM project_returned_pages r WHERE r.tenant_id = $1 AND r.page_id = i.id))
     SELECT id FROM tree`,
    [tenantId, itemId],
  );
  const texts: string[] = [];
  for (const { id } of rows) {
    const docs = await runAsSystem("test", async () => {
      const { rows: found } = await adminPool.query<{ bytes: Buffer }>(
        `SELECT s.state AS bytes FROM doc_snapshots s JOIN docs d ON d.id = s.doc_id WHERE d.item_id = $1
         UNION ALL SELECT u.update FROM doc_updates u JOIN docs d ON d.id = u.doc_id WHERE d.item_id = $1`,
        [id],
      );
      return found;
    });
    const doc = new Y.Doc();
    for (const row of docs) Y.applyUpdate(doc, row.bytes);
    texts.push(Buffer.from(Y.encodeStateAsUpdate(doc)).toString("utf8"));
  }
  return texts;
}

describe("a sync of a copy for B beside a write that takes a row away", () => {
  /** Runs the sync of the original for B, and `write` right after the sync's read number `read`. */
  async function syncStoppedAfterRead(
    world: TwoProjects,
    spaceId: string,
    read: number,
    write: () => Promise<unknown>,
  ) {
    await clearQueue(adminPool);
    await world.owner.world.run(() =>
      world.owner.world.cp.updateItem({
        databaseId: world.owner.world.databaseId("people"),
        itemId: world.person,
        propertiesPatch: { name: `Petra ${read}` },
      }),
    );
    const jobs = await queuedJobs(adminPool);
    await clearQueue(adminPool);
    // An ended sharing queues too until its return has run.
    const job = jobs.find((queued) => JSON.stringify(queued.payload).includes(spaceId));
    if (!job) throw new Error("No sync was queued");
    // Bound here, so the write runs outside the sync's transaction, as another process would.
    const writeBeside = AsyncResource.bind(write);
    let reads = 0;
    let writing: Promise<unknown> | undefined;
    const stopping = afterEachStatement(pool, async (statement) => {
      if (writing !== undefined || !/^\s*(SELECT|WITH)/i.test(statement) || ++reads !== read) return;
      let settled = false;
      writing = writeBeside().finally(() => {
        settled = true;
      });
      // Either the write commits beside the sync, or it waits for the lock the sync holds.
      while (!settled && (await countBackendsWaitingForLock(adminPool)) === 0) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    await runSyncJob(stopping, job);
    await writing;
    return writing !== undefined;
  }

  it("leaves nothing of A in B beside the return of A", { timeout: 600_000 }, async () => {
    const owner = await newShareOwner(adminPool, pool);
    for (let read = 1; ; read++) {
      const world = await twoProjects(adminPool, pool, owner);
      const a = await shareA(adminPool, pool, world);
      const b = await shareB(adminPool, pool, world);
      await memberWorksInA(pool, a);
      await drainSyncJobs(adminPool, pool);
      const end = await endShare(pool, owner, world.projectA);
      const stopped = await syncStoppedAfterRead(world, b.spaceId, read, () => runTransferStrictly(pool, end.id));
      if (!stopped) {
        expect(read).toBeGreaterThan(1);
        return;
      }
      await drainSyncJobs(adminPool, pool);
      expect({ read, found: await findStrings(adminPool, b.spaceId, SECRETS) }).toEqual({ read, found: [] });
    }
  });

  it("leaves nothing of A in B beside the owner's replacing of a filled value", { timeout: 600_000 }, async () => {
    const owner = await newShareOwner(adminPool, pool);
    const { world, b } = await (async () => {
      const made = await twoProjects(adminPool, pool, owner);
      const a = await shareA(adminPool, pool, made);
      const shared = await shareB(adminPool, pool, made);
      await memberWorksInA(pool, a);
      await endA(pool, made);
      await drainSyncJobs(adminPool, pool);
      return { world: made, b: shared };
    })();
    const set = (birthday: string) =>
      owner.world.run(() =>
        owner.world.cp.updateItem({
          databaseId: owner.world.databaseId("people"),
          itemId: world.person,
          propertiesPatch: { birthday },
        }),
      );
    for (let read = 1; ; read++) {
      // The state the return leaves: the filled birthday with its row. Only a return makes one, so it is stored as is.
      await set(PLANTED.birthday);
      await adminPool.query(
        `INSERT INTO project_returned_values (tenant_id, item_id, property_id, value, project_id)
         SELECT i.tenant_id, i.id, p.id, to_jsonb($3::text), $4 FROM items i
           JOIN properties p ON p.tenant_id = i.tenant_id AND p.database_id = i.database_id AND p.key = 'birthday'
          WHERE i.tenant_id = $1 AND i.id = $2`,
        [owner.tenantId, world.person, PLANTED.birthday, world.projectA],
      );
      const stopped = await syncStoppedAfterRead(world, b.spaceId, read, () => set("1980-01-02"));
      if (!stopped) {
        expect(read).toBeGreaterThan(1);
        return;
      }
      await drainSyncJobs(adminPool, pool);
      expect({ read, found: await findStrings(adminPool, b.spaceId, [PLANTED.birthday]) }).toEqual({ read, found: [] });
    }
  });
});
