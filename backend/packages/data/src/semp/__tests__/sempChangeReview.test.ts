import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { deleteBlocks, insertBlocks, readPageBlocks, writeBlock } from "@alldots/block-model";
import { runInTenant, type GenericOperationName, type SempRecordedChange } from "@alldots/shared";
import { createUser } from "../../auth/usersStore.js";
import { createChokePoint } from "../../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { listPropertiesByDatabase } from "../../chokePoint/propertiesStore.js";
import { createViewTypeRegistry } from "../../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../../db/pool.js";
import { loadDocWithClient, mutateDocWithClient } from "../../docs/docPersistence.js";
import { getOrCreateDoc } from "../../docs/docsStore.js";
import { recordPageEdits } from "../../docs/pageEditRecorder.js";
import { createSubpageWithClient } from "../../docs/pageOperations.js";
import { NotFoundError } from "../../errors.js";
import { getOrCreateJournalItem } from "../../journal/journalStore.js";
import { listSempThreadMessages } from "../../sempThreads/sempThreadsStore.js";
import { seedSystem } from "../../seed/seedSystem.js";
import { setAppModulesForTest } from "../../testSupport/appModuleFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { readSempChangeReview, revertSempReply } from "../sempChangeReview.js";
import { buildRecordedItemChanges, recordedOperationChanges } from "../sempRecordedChanges.js";
import {
  createFixtureItem,
  finishPlayedTurn,
  playTurn,
  toolResultEvent,
  toolUseEvent,
  turnEndEvent,
  turnStartEvent,
  userMessageEvent,
  type PlayedTurn,
  type TurnSetup,
} from "./sempReplyTestSupport.js";

// Seeding the tenants' system databases takes a while.
const SEEDING_TEST_TIMEOUT_MS = 120_000;

let setup: TurnSetup;
let userId: string;
let foreignTenant: string;
let foreignUserId: string;
let cp: ReturnType<typeof createChokePoint>;

interface Fixture {
  id: string;
  databaseId: string;
}

interface Recorded {
  operation: GenericOperationName;
  changes: SempRecordedChange[];
}

/** One agent write, recorded the way the operation tool records it. */
function agentWrite(operation: GenericOperationName, args: unknown, write: () => Promise<unknown>): Promise<Recorded> {
  return runInTenant(setup.tenant, async () => {
    const { result, pages, relationSets } = await recordPageEdits(write);
    const items = await withTransaction(setup.runtime, (client) =>
      buildRecordedItemChanges(client, operation, args, result),
    );
    return { operation, changes: recordedOperationChanges(operation, items, pages, relationSets) };
  });
}

function patch(item: Fixture, properties: Record<string, unknown>): Promise<Recorded> {
  return agentWrite("item.patch", { itemId: item.id, properties }, () =>
    cp.updateItem({ databaseId: item.databaseId, itemId: item.id, propertiesPatch: properties }),
  );
}

function editPage(itemId: string, edit: (doc: Y.Doc) => void, operation: GenericOperationName = "page.insert") {
  return agentWrite(operation, { pageItemId: itemId }, () =>
    withTransaction(setup.runtime, async (client) => {
      const doc = await getOrCreateDoc(client, itemId, "page");
      await mutateDocWithClient(client, doc.id, "user", edit);
      return {};
    }),
  );
}

async function reply(writes: readonly Recorded[]): Promise<PlayedTurn> {
  const events = writes.flatMap(({ operation, changes }, index) => {
    const call = { toolCallId: `c-${index}`, name: operation.replace(".", "_"), operation };
    return [
      toolUseEvent(call, 5 + index * 10),
      toolResultEvent(call, 9 + index * 10, { details: { error: false, edits: changes } }),
    ];
  });
  const turn = await playTurn(setup, [
    userMessageEvent(),
    turnStartEvent(1),
    ...events,
    turnEndEvent(20 + writes.length * 10),
  ]);
  await finishPlayedTurn(setup, turn, "done");
  return turn;
}

const review = (turn: PlayedTurn, itemId: string) =>
  runInTenant(setup.tenant, () => readSempChangeReview(setup.runtime, userId, turn.messageId, itemId));

const revert = (turn: PlayedTurn) =>
  runInTenant(setup.tenant, () => revertSempReply(setup.runtime, userId, turn.messageId));

async function cards(turn: PlayedTurn) {
  const { rows } = await runInTenant(setup.tenant, () =>
    withTransaction(setup.runtime, (client) => listSempThreadMessages(client, turn.threadId, 100, null)),
  );
  return rows.find((row) => row.id === turn.messageId)?.changes ?? [];
}

const readItem = (item: Fixture) => runInTenant(setup.tenant, () => cp.getItem(item.databaseId, item.id));

async function pageTexts(itemId: string): Promise<string[]> {
  return runInTenant(setup.tenant, () =>
    withTransaction(setup.runtime, async (client) => {
      const doc = await getOrCreateDoc(client, itemId, "page");
      const loaded = await loadDocWithClient(client, doc.id);
      try {
        return readPageBlocks(loaded).map((block) => block.text.map((run) => run.insert).join(""));
      } finally {
        loaded.destroy();
      }
    }),
  );
}

/** The subpages the blocks of an item's page name. */
async function linkedPages(itemId: string): Promise<string[]> {
  return runInTenant(setup.tenant, () =>
    withTransaction(setup.runtime, async (client) => {
      const doc = await getOrCreateDoc(client, itemId, "page");
      const loaded = await loadDocWithClient(client, doc.id);
      try {
        return readPageBlocks(loaded).flatMap((block) => block.pageId ?? []);
      } finally {
        loaded.destroy();
      }
    }),
  );
}

/** An item's page holding one paragraph per text, written before the reply. */
async function page(texts: readonly string[]): Promise<{ item: Fixture; blockIds: string[] }> {
  const created = await createFixtureItem(setup, "tasks", { name: "Notes" });
  const blockIds = texts.map(() => randomUUID());
  await editPage(created.id, (doc) =>
    insertBlocks(
      doc,
      null,
      texts.map((text, index) => ({ id: blockIds[index]!, type: "text", indent: 0, text: [{ insert: text }] })),
    ),
  );
  return { item: created, blockIds };
}

describe("reviewing and reverting what a chat reply changed", () => {
  beforeAll(async () => {
    const admin = getTestPool();
    await resetDatabase(admin);
    const runtime = await createRuntimeRolePool(admin, "alldots_data");
    const tenant = await createTestTenant(admin);
    foreignTenant = await createTestTenant(admin);
    const users: string[] = [];
    for (const tenantId of [tenant, foreignTenant]) {
      const user = await createUser(admin, {
        tenantId,
        email: `${randomUUID()}@example.test`,
        passwordHash: "unused",
      });
      users.push(user.id);
      await runInTenant(tenantId, () => seedSystem(runtime, createViewTypeRegistry()));
    }
    [userId, foreignUserId] = users as [string, string];
    setup = { admin, runtime, tenant };
    cp = createChokePoint(runtime);
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await setup?.runtime.end();
    await setup?.admin.end();
  });

  it("marks the added, changed and removed blocks and puts the page and the values back once", async () => {
    const { item, blockIds } = await page(["Agenda for Monday", "Old decision", "Untouched line"]);
    const task = await createFixtureItem(setup, "tasks", { name: "Plan", date: "2027-11-02" });
    const turn = await reply([
      await patch(task, { date: "2027-11-05" }),
      await editPage(item.id, (doc) => {
        writeBlock(doc, { id: blockIds[0]!, type: "text", indent: 0, text: [{ insert: "Agenda for Tuesday" }] });
        deleteBlocks(doc, [blockIds[1]!]);
        insertBlocks(doc, blockIds[2]!, [
          { id: randomUUID(), type: "text", indent: 0, text: [{ insert: "Brand new" }] },
        ]);
      }),
    ]);

    const drawn = await review(turn, item.id);
    expect(drawn.segments.map((segment) => [segment.mark, segment.markdown.trim()])).toEqual([
      ["changed", "Agenda for Tuesday"],
      ["removed", "Old decision"],
      ["same", "Untouched line"],
      ["added", "Brand new"],
    ]);
    expect((await review(turn, task.id)).properties).toEqual([
      { key: "date", label: "Datum", before: "2. 11. 2027", after: "5. 11. 2027" },
    ]);
    expect((await cards(turn)).map((card) => [card.itemId, card.reviewable, card.revertible])).toEqual([
      [task.id, true, true],
      [item.id, true, true],
    ]);

    const first = await revert(turn);

    expect(first.conflicts).toEqual([]);
    expect([...first.reverted].sort()).toEqual([task.id, item.id].sort());
    expect(await pageTexts(item.id)).toEqual(["Agenda for Monday", "Old decision", "Untouched line"]);
    expect((await readItem(task))?.properties.date).toBe("2027-11-02");
    expect((await cards(turn)).map((card) => [card.revertible, card.revertedAt])).toEqual([
      [false, first.revertedAt],
      [false, first.revertedAt],
    ]);
    expect(await revert(turn)).toEqual(first);
  });

  it("leaves what the person changed since and reports it, undoing the rest", async () => {
    const { item, blockIds } = await page(["First line", "Second line"]);
    const task = await createFixtureItem(setup, "tasks", { name: "Plan", date: "2027-11-02" });
    const turn = await reply([
      await patch(task, { date: "2027-11-05" }),
      await editPage(item.id, (doc) =>
        writeBlock(doc, { id: blockIds[0]!, type: "text", indent: 0, text: [{ insert: "First line by AI" }] }),
      ),
    ]);
    await runInTenant(setup.tenant, () =>
      cp.updateItem({ databaseId: task.databaseId, itemId: task.id, propertiesPatch: { date: "2027-11-09" } }),
    );

    const result = await revert(turn);

    expect(result.reverted).toEqual([item.id]);
    expect(result.conflicts).toEqual([{ itemId: task.id, reason: "changedSince" }]);
    expect((await readItem(task))?.properties.date).toBe("2027-11-09");
    expect(await pageTexts(item.id)).toEqual(["First line", "Second line"]);
  });

  it.each([
    ["rewrote as a new block", ["First line", "Added by AI, edited"]],
    ["removed", ["First line"]],
  ])("keeps the page and reports a line the reply added and the person %s", async (_case, left) => {
    const { item } = await page(["First line"]);
    const added = randomUUID();
    const turn = await reply([
      await editPage(item.id, (doc) =>
        insertBlocks(doc, null, [{ id: added, type: "text", indent: 0, text: [{ insert: "Added by AI" }] }]),
      ),
    ]);
    const before = await pageTexts(item.id);
    await editPage(item.id, (doc) => {
      deleteBlocks(doc, [added]);
      if (left.length > 1) {
        insertBlocks(doc, null, [{ id: randomUUID(), type: "text", indent: 0, text: [{ insert: left[1]! }] }]);
      }
    });
    expect(before).toContain("Added by AI");

    expect((await revert(turn)).conflicts).toEqual([{ itemId: item.id, reason: "changedSince" }]);

    expect((await pageTexts(item.id)).sort()).toEqual([...left].sort());
  });

  it("trashes what the reply created and restores what it deleted", async () => {
    const gone = await createFixtureItem(setup, "tasks", { name: "Deleted by AI" });
    const made = await createFixtureItem(setup, "tasks", { name: "Created by AI" });
    await runInTenant(setup.tenant, () => cp.softDeleteItem(gone.databaseId, gone.id));
    const turn = await reply([
      await agentWrite("item.create", { databaseId: made.databaseId, properties: { name: "Created by AI" } }, () =>
        Promise.resolve(made),
      ),
      await agentWrite("item.delete", { itemId: gone.id }, () => Promise.resolve({ id: gone.id })),
    ]);

    expect((await revert(turn)).conflicts).toEqual([]);

    expect((await readItem(made))?.deletedAt ?? null).not.toBeNull();
    expect((await readItem(gone))?.properties.name).toBe("Deleted by AI");
  });

  it("keeps no content of a sensitive record, so it can be neither drawn nor reverted", async () => {
    const record = await createFixtureItem(setup, "healthRecords", { name: "Blood test" });
    const turn = await reply([await patch(record, { name: "PRIVATE-AFTER" })]);

    const stored = await setup.admin.query<{ changes: unknown }>("SELECT changes FROM semp_messages WHERE id = $1", [
      turn.messageId,
    ]);
    expect(JSON.stringify(stored.rows[0]?.changes)).not.toMatch(/Blood test|PRIVATE/u);
    await expect(review(turn, record.id)).rejects.toThrow(NotFoundError);
    expect(await revert(turn)).toMatchObject({
      reverted: [],
      conflicts: [{ itemId: record.id, reason: "notRevertible" }],
    });
    expect((await readItem(record))?.properties.name).toBe("PRIVATE-AFTER");
  });

  it("reports an operation with no inverse and leaves the page as it is", async () => {
    const { item, blockIds } = await page(["Heading"]);
    const turn = await reply([
      await editPage(
        item.id,
        (doc) => writeBlock(doc, { id: blockIds[0]!, type: "text", indent: 0, text: [{ insert: "Renamed" }] }),
        "page.rename",
      ),
    ]);

    expect((await cards(turn))[0]).toMatchObject({ reviewable: true, revertible: false });
    expect((await revert(turn)).conflicts).toEqual([{ itemId: item.id, reason: "notRevertible" }]);
    expect(await pageTexts(item.id)).toEqual(["Renamed"]);
  });

  it.each([
    ["was linked before the reply", true],
    ["linked first", false],
  ])("leaves the link as it was when the task %s and the reply put it", async (_case, linkedBefore) => {
    const task = await createFixtureItem(setup, "tasks", { name: "Plan" });
    const project = await createFixtureItem(setup, "projects", { name: "House" });
    const properties = await runInTenant(setup.tenant, () =>
      withTransaction(setup.runtime, (client) => listPropertiesByDatabase(client, task.databaseId)),
    );
    const relationPropertyId = properties.find((property) => property.key === "project")!.id;
    const edge = { relationPropertyId, callerItemId: task.id, targetItemId: project.id };
    if (linkedBefore) await runInTenant(setup.tenant, () => cp.createRelation(edge));
    const turn = await reply([await agentWrite("relation.put", edge, () => cp.createRelation(edge))]);

    if (linkedBefore) await expect(revert(turn)).rejects.toThrow(NotFoundError);
    else expect((await revert(turn)).reverted).toEqual([task.id]);

    const edges = await runInTenant(setup.tenant, () => cp.listItemRelations(task.id, relationPropertyId));
    expect(edges).toHaveLength(linkedBefore ? 1 : 0);
  });

  it.each([
    ["the second, then the third", [1, 2]],
    ["the third, then the second", [2, 1]],
  ])("puts blocks removed by separate calls back in their order: %s", async (_case, order) => {
    const texts = ["First", "Second", "Third", "Fourth"];
    const { item, blockIds } = await page(texts);
    const writes: Recorded[] = [];
    for (const index of order) {
      writes.push(await editPage(item.id, (doc) => deleteBlocks(doc, [blockIds[index]!])));
    }
    const turn = await reply(writes);

    expect((await revert(turn)).conflicts).toEqual([]);

    expect(await pageTexts(item.id)).toEqual(texts);
  });

  async function projectRelation(task: Fixture): Promise<string> {
    const properties = await runInTenant(setup.tenant, () =>
      withTransaction(setup.runtime, (client) => listPropertiesByDatabase(client, task.databaseId)),
    );
    return properties.find((property) => property.key === "project")!.id;
  }

  const targetsOf = async (task: Fixture, relationPropertyId: string) =>
    ((await runInTenant(setup.tenant, () => cp.listItemRelations(task.id, relationPropertyId))) ?? []).map(
      (entry) => entry.targetItemId,
    );

  it.each([
    ["moves the task to another project", true],
    ["clears the project of the task", false],
  ])("puts the old link back after a relation.set that %s", async (_case, moves) => {
    const task = await createFixtureItem(setup, "tasks", { name: "Plan" });
    const house = await createFixtureItem(setup, "projects", { name: "House" });
    const garden = await createFixtureItem(setup, "projects", { name: "Garden" });
    const relationPropertyId = await projectRelation(task);
    await runInTenant(setup.tenant, () =>
      cp.createRelation({ relationPropertyId, callerItemId: task.id, targetItemId: house.id }),
    );
    const input = { relationPropertyId, callerItemId: task.id, targetItemId: moves ? garden.id : null };
    const turn = await reply([await agentWrite("relation.set", input, () => cp.setRelation(input))]);

    expect((await review(turn, task.id)).properties.map((row) => [row.before, row.after])).toEqual(
      moves
        ? [
            ["House", null],
            [null, "Garden"],
          ]
        : [["House", null]],
    );
    expect((await revert(turn)).reverted).toEqual([task.id]);
    expect(await targetsOf(task, relationPropertyId)).toEqual([house.id]);
  });

  it("undoes the other values when the person has moved the link the reply moved", async () => {
    const task = await createFixtureItem(setup, "tasks", { name: "Plan", date: "2027-11-02" });
    const [house, garden, shed] = await Promise.all(
      ["House", "Garden", "Shed"].map((name) => createFixtureItem(setup, "projects", { name })),
    );
    const relationPropertyId = await projectRelation(task);
    await runInTenant(setup.tenant, () =>
      cp.createRelation({ relationPropertyId, callerItemId: task.id, targetItemId: house!.id }),
    );
    const input = { relationPropertyId, callerItemId: task.id, targetItemId: garden!.id };
    const turn = await reply([
      await patch(task, { date: "2027-11-05" }),
      await agentWrite("relation.set", input, () => cp.setRelation(input)),
    ]);
    await runInTenant(setup.tenant, () => cp.setRelation({ ...input, targetItemId: shed!.id }));

    expect((await revert(turn)).conflicts).toEqual([{ itemId: task.id, reason: "changedSince" }]);

    expect((await readItem(task))?.properties.date).toBe("2027-11-02");
    expect(await targetsOf(task, relationPropertyId)).toEqual([shed!.id]);
  });

  it("keeps a created item the person has linked since", async () => {
    const seed = await createFixtureItem(setup, "tasks", { name: "Seed" });
    const house = await createFixtureItem(setup, "projects", { name: "House" });
    const args = { databaseId: seed.databaseId, properties: { name: "Made by the reply" } };
    let made: Fixture | undefined;
    const create = await agentWrite("item.create", args, async () => {
      const item = await cp.createItem(args);
      made = { id: item.id, databaseId: item.databaseId };
      return item;
    });
    const task = made!;
    const relationPropertyId = await projectRelation(task);
    const turn = await reply([create]);
    await runInTenant(setup.tenant, () =>
      cp.createRelation({ relationPropertyId, callerItemId: task.id, targetItemId: house.id }),
    );

    expect((await revert(turn)).conflicts).toEqual([{ itemId: task.id, reason: "changedSince" }]);

    expect((await readItem(task))?.deletedAt ?? null).toBeNull();
  });

  it("trashes a created item the reply itself linked", async () => {
    const house = await createFixtureItem(setup, "projects", { name: "House" });
    const seed = await createFixtureItem(setup, "tasks", { name: "Seed" });
    const args = { databaseId: seed.databaseId, properties: { name: "Made and linked by the reply" } };
    let made: Fixture | undefined;
    const create = await agentWrite("item.create", args, async () => {
      const item = await cp.createItem(args);
      made = { id: item.id, databaseId: item.databaseId };
      return item;
    });
    const task = made!;
    const edge = { relationPropertyId: await projectRelation(task), callerItemId: task.id, targetItemId: house.id };
    const turn = await reply([create, await agentWrite("relation.put", edge, () => cp.createRelation(edge))]);

    expect((await revert(turn)).conflicts).toEqual([]);

    expect((await readItem(task))?.deletedAt ?? null).not.toBeNull();
  });

  it("keeps the marks of what it undid when a later entry fails", async () => {
    const first = await createFixtureItem(setup, "tasks", { name: "First", date: "2027-11-02" });
    const second = await createFixtureItem(setup, "tasks", { name: "Second", date: "2027-11-02" });
    const turn = await reply([await patch(first, { date: "2027-11-05" }), await patch(second, { date: "2027-11-05" })]);
    await getTestPool().query(`CREATE FUNCTION fail_first_revert() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'controlled failure'; END $$`);
    // DDL takes no bind parameters; `first.id` is a UUID the database generated, so it cannot carry SQL.
    await getTestPool().query(`CREATE TRIGGER fail_first_revert BEFORE UPDATE ON items
      FOR EACH ROW WHEN (OLD.id = '${first.id}') EXECUTE FUNCTION fail_first_revert()`);
    try {
      await expect(revert(turn)).rejects.toThrow("controlled failure");
    } finally {
      await getTestPool().query("DROP TRIGGER fail_first_revert ON items");
      await getTestPool().query("DROP FUNCTION fail_first_revert()");
    }

    const marks = (await cards(turn)).map((change) => [change.itemId, Boolean(change.revertedAt)]);
    expect(marks).toEqual(
      expect.arrayContaining([
        [first.id, false],
        [second.id, true],
      ]),
    );
    expect((await readItem(second))?.properties.date).toBe("2027-11-02");
  });

  it("does not mark a deletion undone while a new journal entry holds its day, and undoes it later", async () => {
    const journal = await runInTenant(setup.tenant, () =>
      withTransaction(setup.runtime, (client) => getDatabaseByModuleId(client, "journal")),
    );
    const databaseId = journal!.id;
    const today = () =>
      runInTenant(setup.tenant, () =>
        withTransaction(
          setup.runtime,
          async (client) =>
            (await getOrCreateJournalItem(client, databaseId, "day", new Date("2026-10-16T12:00:00Z"), "UTC")).id,
        ),
      );
    const deleted = await today();
    const turn = await reply([
      await agentWrite("item.delete", { itemId: deleted }, () =>
        cp.softDeleteItem(databaseId, deleted).then(() => ({ id: deleted })),
      ),
    ]);
    const newer = await today();

    expect(await revert(turn)).toMatchObject({ reverted: [], conflicts: [{ itemId: deleted, reason: "refused" }] });

    await runInTenant(setup.tenant, () => cp.softDeleteItem(databaseId, newer));
    expect(await revert(turn)).toMatchObject({ reverted: [deleted], conflicts: [] });
    expect((await readItem({ id: deleted, databaseId }))?.deletedAt).toBeNull();
  });

  it("does not say a change has no inverse when its old value is refused, and undoes it later", async () => {
    await setAppModulesForTest(setup.runtime, setup.tenant, { movies: true });
    const film = await createFixtureItem(setup, "movies", { name: "Heat", type: "series" });
    const turn = await reply([await patch(film, { type: "movie" })]);
    const setOptions = (config: string) =>
      getTestPool().query("UPDATE properties SET config = $2::jsonb WHERE database_id = $1 AND key = 'type'", [
        film.databaseId,
        config,
      ]);
    const { rows } = await getTestPool().query<{ config: { options: { key: string }[] } }>(
      "SELECT config FROM properties WHERE database_id = $1 AND key = 'type'",
      [film.databaseId],
    );
    const config = rows[0]!.config;

    await setOptions(JSON.stringify({ ...config, options: config.options.filter(({ key }) => key !== "series") }));
    expect(await revert(turn)).toMatchObject({ reverted: [], conflicts: [{ itemId: film.id, reason: "refused" }] });

    await setOptions(JSON.stringify(config));
    expect(await revert(turn)).toMatchObject({ reverted: [film.id], conflicts: [] });
    expect((await readItem(film))?.properties.type).toBe("series");
  });

  it("brings an item the reply updated and then deleted back with its old values", async () => {
    const task = await createFixtureItem(setup, "tasks", { name: "Plan", date: "2027-11-02" });
    const turn = await reply([
      await patch(task, { date: "2027-11-05" }),
      await agentWrite("item.delete", { itemId: task.id }, () =>
        cp.softDeleteItem(task.databaseId, task.id).then(() => ({ id: task.id })),
      ),
    ]);

    expect((await revert(turn)).conflicts).toEqual([]);

    const item = await readItem(task);
    expect(item?.deletedAt ?? null).toBeNull();
    expect(item?.properties.date).toBe("2027-11-02");
  });

  it("takes back the values of an item the reply restored and then changed, and trashes it again", async () => {
    const task = await createFixtureItem(setup, "tasks", { name: "Plan", date: "2027-11-02" });
    await runInTenant(setup.tenant, () => cp.softDeleteItem(task.databaseId, task.id));
    const turn = await reply([
      await agentWrite("item.restore", { itemId: task.id }, () =>
        cp.restoreItem(task.databaseId, task.id).then(() => ({ id: task.id })),
      ),
      await patch(task, { date: "2027-11-05" }),
    ]);

    expect((await revert(turn)).conflicts).toEqual([]);

    const item = await readItem(task);
    expect(item?.deletedAt ?? null).not.toBeNull();
    expect(item?.properties.date).toBe("2027-11-02");
  });

  it.each([
    ["created by the reply", true],
    ["there before it", false],
  ])("keeps a subpage somebody wrote in since, with its block, in an item %s", async (_case, hostIsNew) => {
    const args = { databaseId: (await createFixtureItem(setup, "tasks", { name: "Seed" })).databaseId };
    const properties = { name: "Host" };
    const host = async () => {
      const { id, databaseId } = await cp.createItem({ ...args, properties });
      return { id, databaseId };
    };
    let parent: Fixture | undefined;
    const createHost = await agentWrite("item.create", { ...args, properties }, async () => (parent = await host()));
    const pageItemId = parent!.id;
    let subpage: Fixture | undefined;
    const createSubpage = await agentWrite("page.createSubpage", { parent: { itemId: pageItemId } }, () =>
      withTransaction(setup.runtime, async (client) => {
        const output = await createSubpageWithClient(
          client,
          { parent: { itemId: pageItemId }, title: "Budget" },
          "user",
        );
        const { rows } = await client.query<Fixture>(
          'SELECT id, database_id AS "databaseId" FROM items WHERE id = $1',
          [output.pages[0]!.pageItemId],
        );
        subpage = rows[0];
        return output;
      }),
    );
    const turn = await reply(hostIsNew ? [createHost, createSubpage] : [createSubpage]);
    await editPage(subpage!.id, (doc) =>
      insertBlocks(doc, null, [{ id: randomUUID(), type: "text", indent: 0, text: [{ insert: "Written since" }] }]),
    );

    const { conflicts } = await revert(turn);

    expect(conflicts.map(({ itemId }) => itemId).sort()).toEqual([pageItemId, subpage!.id].sort());
    expect((await readItem(parent!))?.deletedAt).toBeNull();
    expect((await readItem(subpage!))?.deletedAt).toBeNull();
    expect(await pageTexts(subpage!.id)).toContain("Written since");
    expect(await linkedPages(pageItemId)).toEqual([subpage!.id]);
  });

  it("keeps an item it restored that somebody changed since, and takes its own values back", async () => {
    const task = await createFixtureItem(setup, "tasks", { name: "Plan", date: "2027-11-02" });
    await runInTenant(setup.tenant, () => cp.softDeleteItem(task.databaseId, task.id));
    const turn = await reply([
      await agentWrite("item.restore", { itemId: task.id }, () =>
        cp.restoreItem(task.databaseId, task.id).then(() => ({ id: task.id })),
      ),
      await patch(task, { date: "2027-11-05" }),
    ]);
    await runInTenant(setup.tenant, () =>
      cp.updateItem({ databaseId: task.databaseId, itemId: task.id, propertiesPatch: { name: "Plan for two" } }),
    );

    expect((await revert(turn)).conflicts).toEqual([{ itemId: task.id, reason: "changedSince" }]);

    const item = await readItem(task);
    expect(item?.deletedAt).toBeNull();
    expect(item?.properties).toMatchObject({ name: "Plan for two", date: "2027-11-02" });
  });

  it("refuses a change of an item that is not there any more and does not mark it undone", async () => {
    const gone = await createFixtureItem(setup, "tasks", { name: "Moved away", date: "2027-11-02" });
    const kept = await createFixtureItem(setup, "tasks", { name: "Still here", date: "2027-11-02" });
    const turn = await reply([await patch(gone, { date: "2027-11-05" }), await patch(kept, { date: "2027-11-05" })]);
    await setup.admin.query("DELETE FROM items WHERE id = $1", [gone.id]);

    for (let call = 0; call < 2; call++) {
      const result = await revert(turn);
      expect(result.reverted).toEqual([kept.id]);
      expect(result.conflicts).toEqual([{ itemId: gone.id, reason: "refused" }]);
    }
  });

  it("neither names a link into a switched-off app module nor rewrites a page it holds", async () => {
    await setAppModulesForTest(setup.runtime, setup.tenant, { books: true });
    const book = await createFixtureItem(setup, "books", { name: "Hidden title" });
    const task = await runInTenant(setup.tenant, async () => {
      const database = await cp.createDatabase({ name: "Reading list" });
      return cp.createItem({ databaseId: database.id, properties: {} });
    });
    const { property } = await runInTenant(setup.tenant, () =>
      cp.createRelationProperty({
        sourceDatabaseId: task.databaseId,
        key: "reading",
        name: "Reading",
        targetDatabaseId: book.databaseId,
      }),
    );
    const relationPropertyId = property.id;
    const edge = { relationPropertyId, callerItemId: task.id, targetItemId: book.id };
    const turn = await reply([
      await agentWrite("relation.put", edge, () => cp.createRelation(edge)),
      await editPage(book.id, (doc) =>
        insertBlocks(doc, null, [{ id: randomUUID(), type: "text", indent: 0, text: [{ insert: "Note" }] }]),
      ),
    ]);
    await setAppModulesForTest(setup.runtime, setup.tenant, { books: false });

    expect((await review(turn, task.id)).properties).toEqual([]);
    expect((await revert(turn)).conflicts).toContainEqual({ itemId: book.id, reason: "refused" });
    await setAppModulesForTest(setup.runtime, setup.tenant, { books: true });
    expect(await pageTexts(book.id)).toEqual(["Note"]);
  });

  it.each([
    ["nothing was touched since", async () => {}, true],
    [
      "the person filled in a value",
      (task: Fixture) =>
        cp.updateItem({ databaseId: task.databaseId, itemId: task.id, propertiesPatch: { date: "2027-11-09" } }),
      false,
    ],
    [
      "the person wrote on its page",
      (task: Fixture) =>
        editPage(task.id, (doc) =>
          insertBlocks(doc, null, [{ id: randomUUID(), type: "text", indent: 0, text: [{ insert: "My note" }] }]),
        ),
      false,
    ],
  ])("trashes a created item only while it holds what the reply left: %s", async (_case, change, trashed) => {
    const database = await createFixtureItem(setup, "tasks", { name: "Seed" });
    const args = { databaseId: database.databaseId, properties: { name: "Made by the reply" } };
    let made: Fixture | undefined;
    const create = await agentWrite("item.create", args, async () => {
      const item = await cp.createItem(args);
      made = { id: item.id, databaseId: item.databaseId };
      return item;
    });
    const task = made!;
    const turn = await reply([
      create,
      await patch(task, { date: "2027-11-05" }),
      await editPage(task.id, (doc) =>
        insertBlocks(doc, null, [{ id: randomUUID(), type: "text", indent: 0, text: [{ insert: "Written by AI" }] }]),
      ),
    ]);
    await runInTenant(setup.tenant, async () => {
      await change(task);
    });

    const result = await revert(turn);

    expect(result.conflicts).toEqual(trashed ? [] : [{ itemId: task.id, reason: "changedSince" }]);
    expect((await readItem(task))?.deletedAt !== null).toBe(trashed);
  });

  it("brings back the subpages a replaced page trashed", async () => {
    const host = await createFixtureItem(setup, "tasks", { name: "Host" });
    const subpage = await createFixtureItem(setup, "tasks", { name: "Subpage" });
    await runInTenant(setup.tenant, () => cp.softDeleteItem(subpage.databaseId, subpage.id));
    const turn = await reply([
      await agentWrite("page.replace", { itemId: host.id }, () =>
        Promise.resolve({ etag: "e", trashedPages: [{ pageItemId: subpage.id, title: "Subpage" }] }),
      ),
    ]);

    expect((await revert(turn)).reverted).toEqual([subpage.id]);

    expect((await readItem(subpage))?.deletedAt ?? null).toBeNull();
  });

  it("neither shows nor reverts a reply of another tenant", async () => {
    const task = await createFixtureItem(setup, "tasks", { name: "Plan", date: "2027-11-02" });
    const turn = await reply([await patch(task, { date: "2027-11-05" })]);
    const asForeigner = <T>(work: () => Promise<T>) => runInTenant(foreignTenant, work);

    await expect(
      asForeigner(() => readSempChangeReview(setup.runtime, foreignUserId, turn.messageId, task.id)),
    ).rejects.toThrow(NotFoundError);
    await expect(asForeigner(() => revertSempReply(setup.runtime, foreignUserId, turn.messageId))).rejects.toThrow(
      NotFoundError,
    );
    expect((await readItem(task))?.properties.date).toBe("2027-11-05");
  });
});
