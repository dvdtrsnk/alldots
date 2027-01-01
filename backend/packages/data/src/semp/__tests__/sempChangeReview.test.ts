import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { deleteBlocks, insertBlocks, readPageBlocks, writeBlock } from "@alldots/block-model";
import {
  runAsSystem,
  runInSpace,
  runInTenant,
  type GenericOperationName,
  type SempRecordedChange,
} from "@alldots/shared";
import { createUser } from "../../auth/usersStore.js";
import { createChokePoint } from "../../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { listPropertiesByDatabase } from "../../chokePoint/propertiesStore.js";
import { createViewTypeRegistry } from "../../chokePoint/viewTypeRegistry.js";
import { isRepeatedRelationPut, readReplacedRelationMetadata } from "../../chokePoint/repeatedRelationPuts.js";
import { createRelationWithClient } from "../../chokePoint/relationOps.js";
import type { CreateRelationInput } from "../../chokePoint/relationOps.js";
import { withTransaction } from "../../db/pool.js";
import { loadDocWithClient, mutateDocWithClient } from "../../docs/docPersistence.js";
import { getOrCreateDoc } from "../../docs/docsStore.js";
import { recordPageEdits } from "../../docs/pageEditRecorder.js";
import { createSubpageWithClient } from "../../docs/pageOperations.js";
import { NotFoundError } from "../../errors.js";
import { getOrCreateJournalItem } from "../../journal/journalStore.js";
import { activateMembership } from "../../tenancy/membershipsStore.js";
import { listSempThreadMessages } from "../../sempThreads/sempThreadsStore.js";
import { seedSystem } from "../../seed/seedSystem.js";
import { setAppModulesForTest } from "../../testSupport/appModuleFixtures.js";
import { createSeededSpace, setSeededSpaceProfile } from "../../testSupport/spaceFixtures.js";
import { getSystemSettingsDatabaseId, getSystemSettingsItemId } from "../../systemSettings.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { readSempChangeReview, revertSempReply } from "../sempChangeReview.js";
import {
  buildRecordedItemChanges,
  mergeRecordedChanges,
  recordedOperationChanges,
  SEMP_EDIT_MAX_CHARS,
} from "../sempRecordedChanges.js";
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
    const { result, pages, relationSets, brought } = await recordPageEdits(write);
    const items = await withTransaction(setup.runtime, (client) =>
      buildRecordedItemChanges(client, operation, args, result, brought),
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

/** A subpage made by the reply, as `page.createSubpage` records it. */
async function recordedSubpage(
  parentItemId: string,
  input: { title?: string; fromBlockIds?: string[] },
): Promise<{ recorded: Recorded; subpage: Fixture }> {
  let subpage: Fixture | undefined;
  const args = { parent: { itemId: parentItemId }, ...input };
  const recorded = await agentWrite("page.createSubpage", args, () =>
    withTransaction(setup.runtime, async (client) => {
      const output = await createSubpageWithClient(client, args, "user");
      const { rows } = await client.query<Fixture>('SELECT id, database_id AS "databaseId" FROM items WHERE id = $1', [
        output.pages[0]!.pageItemId,
      ]);
      subpage = rows[0];
      return output;
    }),
  );
  if (!subpage) throw new Error("No subpage was made");
  return { recorded, subpage };
}

function addLine(itemId: string, id: string, text: string): Promise<Recorded> {
  return editPage(itemId, (doc) =>
    insertBlocks(doc, null, [{ id, type: "text", indent: 0, text: [{ insert: text }] }]),
  );
}

/** An item the reply made, with the call that made it. */
async function createdByReply(
  properties: Record<string, unknown>,
  relations: { propertyKey: string; targetItemIds: string[] }[] = [],
  database?: string,
): Promise<{ recorded: Recorded; item: Fixture }> {
  const databaseId = database ?? (await createFixtureItem(setup, "tasks", { name: "Seed" })).databaseId;
  const args = { databaseId, properties, relations };
  const definitions = await runInTenant(setup.tenant, () =>
    withTransaction(setup.runtime, (client) => listPropertiesByDatabase(client, databaseId)),
  );
  let item: Fixture | undefined;
  const recorded = await agentWrite("item.create", args, async () => {
    const made = await cp.createItemWithRelations(
      {
        databaseId,
        properties,
        relations: relations.map(({ propertyKey, targetItemIds }) => ({
          kind: "resolved" as const,
          relationPropertyId: definitions.find((property) => property.key === propertyKey)!.id,
          targetItemIds,
        })),
      },
      userId,
    );
    item = { id: made.id, databaseId };
    return made;
  });
  if (!item) throw new Error("No item was made");
  return { recorded, item };
}

async function propertyId(item: Fixture, key: string): Promise<string> {
  const definitions = await runInTenant(setup.tenant, () =>
    withTransaction(setup.runtime, (client) => listPropertiesByDatabase(client, item.databaseId)),
  );
  return definitions.find((property) => property.key === key)!.id;
}

async function setPersonZone(timezone: string): Promise<void> {
  await runInTenant(setup.tenant, async () => {
    const settings = await withTransaction(setup.runtime, async (client) => ({
      databaseId: await getSystemSettingsDatabaseId(client),
      itemId: await getSystemSettingsItemId(client),
    }));
    await cp.updateItem({ ...settings, propertiesPatch: { timezone } });
  });
}

/** A database with a date property that may hold a time, and one record with `value` in it. */
async function datedRecord(value: string): Promise<Fixture> {
  const database = await cp.createDatabase({ name: `Meetings ${randomUUID()}` });
  await cp.createProperty({
    databaseId: database.id,
    key: "startsAt",
    name: "Starts",
    type: "date",
    config: { includeTime: true },
  });
  const item = await cp.createItem({ databaseId: database.id, properties: { startsAt: value } });
  return { id: item.id, databaseId: database.id };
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
    await runInTenant(setup.tenant, () => cp.softDeleteItem(gone.databaseId, gone.id));
    const { recorded, item: made } = await createdByReply({ name: "Created by AI" });
    const turn = await reply([
      recorded,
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
    const { recorded: createSubpage, subpage } = await recordedSubpage(pageItemId, { title: "Budget" });
    const turn = await reply(hostIsNew ? [createHost, createSubpage] : [createSubpage]);
    await editPage(subpage.id, (doc) =>
      insertBlocks(doc, null, [{ id: randomUUID(), type: "text", indent: 0, text: [{ insert: "Written since" }] }]),
    );

    const { conflicts } = await revert(turn);

    expect(conflicts.map(({ itemId }) => itemId).sort()).toEqual([pageItemId, subpage.id].sort());
    expect((await readItem(parent!))?.deletedAt).toBeNull();
    expect((await readItem(subpage))?.deletedAt).toBeNull();
    expect(await pageTexts(subpage.id)).toContain("Written since");
    expect(await linkedPages(pageItemId)).toEqual([subpage.id]);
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

  it("names the links of a created item in its card and review, and takes the item back", async () => {
    const project = await createFixtureItem(setup, "projects", { name: "House" });
    const { recorded, item } = await createdByReply({ name: "Paint" }, [
      { propertyKey: "project", targetItemIds: [project.id] },
      { propertyKey: "people", targetItemIds: [] },
    ]);
    const turn = await reply([recorded]);

    expect((await cards(turn)).map((card) => [card.itemId, [...card.changedKeys].sort()])).toEqual([
      [item.id, ["name", "project"]],
    ]);
    expect((await review(turn, item.id)).properties).toEqual([
      { key: "project", label: expect.any(String), before: null, after: "House" },
    ]);
    expect((await revert(turn)).conflicts).toEqual([]);
    expect((await readItem(item))?.deletedAt ?? null).not.toBeNull();
  });

  it("shows a changed detail of a link as a change that cannot be undone, and undoes the rest", async () => {
    const project = await createFixtureItem(setup, "projects", { name: "House" });
    const task = await createFixtureItem(setup, "tasks", { name: "Linked" });
    const other = await createFixtureItem(setup, "tasks", { name: "Other", date: "2027-11-02" });
    const relationPropertyId = await propertyId(task, "project");
    const edge = { relationPropertyId, callerItemId: task.id, targetItemId: project.id };
    await runInTenant(setup.tenant, () => cp.createRelation({ ...edge, metadata: { role: "owner", order: 1 } }));
    const changed = { ...edge, metadata: { role: "lead", order: 1 } };
    const turn = await reply([
      await agentWrite("relation.put", changed, () => cp.createRelation(changed)),
      await patch(other, { date: "2027-11-05" }),
    ]);

    expect((await cards(turn)).map((card) => [card.itemId, card.change, card.changedKeys, card.revertible])).toEqual([
      [task.id, "updated", ["project"], false],
      [other.id, "updated", ["date"], true],
    ]);
    const result = await revert(turn);
    expect(result.reverted).toEqual([other.id]);
    expect(result.conflicts).toEqual([{ itemId: task.id, reason: "notRevertible" }]);
    expect((await readItem(other))?.properties.date).toBe("2027-11-02");
  });

  it("records nothing for a put that leaves the details equal in another order of keys", async () => {
    const project = await createFixtureItem(setup, "projects", { name: "House" });
    const task = await createFixtureItem(setup, "tasks", { name: "Linked" });
    const edge = {
      relationPropertyId: await propertyId(task, "project"),
      callerItemId: task.id,
      targetItemId: project.id,
    };
    await runInTenant(setup.tenant, () => cp.createRelation({ ...edge, metadata: { role: "owner", order: 1 } }));
    const same = { ...edge, metadata: { order: 1, role: "owner" } };
    const turn = await reply([await agentWrite("relation.put", same, () => cp.createRelation(same))]);

    expect(await cards(turn)).toEqual([]);
  });

  it.each([
    ["created the link", false, true],
    ["changed them to what this one puts", true, false],
  ])("compares a put with the details of a concurrent write that %s", async (_case, linked, replaced) => {
    const person = await createFixtureItem(setup, "people", { name: "Ann" });
    const task = await createFixtureItem(setup, "tasks", { name: "Linked" });
    const edge: CreateRelationInput = {
      relationPropertyId: await propertyId(task, "people"),
      callerItemId: task.id,
      targetItemId: person.id,
      metadata: { role: "owner" },
    };
    if (linked) await runInTenant(setup.tenant, () => cp.createRelation(edge));
    const put = { ...edge, metadata: { role: "lead" } };
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let written = () => {};
    const firstWritten = new Promise<void>((resolve) => (written = resolve));
    const first = runInTenant(setup.tenant, () =>
      withTransaction(setup.runtime, async (client) => {
        await createRelationWithClient(client, linked ? put : edge);
        written();
        await held;
      }),
    );
    await Promise.race([firstWritten, first]);
    let started = (_pid: number) => {};
    const secondPid = new Promise<number>((resolve) => (started = resolve));
    const second = runInTenant(setup.tenant, () =>
      withTransaction(setup.runtime, async (client) => {
        const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        started(rows[0]!.pid);
        return createRelationWithClient(client, put);
      }),
    );
    try {
      const pid = await secondPid;
      await expect
        .poll(
          async () =>
            (await setup.admin.query("SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted", [pid])).rowCount,
          { timeout: 10_000 },
        )
        .toBeGreaterThan(0);
    } finally {
      release();
    }
    await first;
    const answer = await second;

    expect([isRepeatedRelationPut(answer), readReplacedRelationMetadata(answer)]).toEqual([true, replaced]);
  });

  it.each([
    ["an instant whose day differs from the day in UTC", "2027-11-02T22:00:00.000Z", "3. 11. 2027 11:00"],
    ["an instant with an offset", "2027-11-02T23:30:00+01:00", "3. 11. 2027 11:30"],
    ["a plain day", "2027-11-02", "2. 11. 2027"],
    ["a text that is no date", "next week", "next week"],
    ["a day that is none", "2027-13-45", "2027-13-45"],
  ])("shows %s in the person's time zone", async (_case, value, shown) => {
    await setPersonZone("Pacific/Auckland");
    const record = await runInTenant(setup.tenant, () => datedRecord("2027-01-01"));
    const turn = await reply([await patch(record, { startsAt: value })]);

    const rows = (await review(turn, record.id)).properties;

    expect(rows.map((row) => row.after)).toEqual([shown]);
    await setPersonZone("Europe/Prague");
  });

  it("shows a time of a shared project in the person's zone, not in the project's", async () => {
    await setPersonZone("Pacific/Auckland");
    const { spaceId } = await createSeededSpace(setup.runtime, { ownerUserId: userId, name: "Flat", project: true });
    await setSeededSpaceProfile(setup.runtime, spaceId, { timezone: "America/Los_Angeles" });
    const inSpace = <T>(work: () => Promise<T>) => runInSpace(spaceId, { userId, role: "owner" }, work);
    const record = await inSpace(() => datedRecord("2027-01-01"));
    const write = await inSpace(async () => {
      const args = { itemId: record.id, properties: { startsAt: "2027-11-02T22:00:00.000Z" } };
      const { result } = await recordPageEdits(() =>
        cp.updateItem({ databaseId: record.databaseId, itemId: record.id, propertiesPatch: args.properties }),
      );
      const changes = await withTransaction(setup.runtime, (client) =>
        buildRecordedItemChanges(client, "item.patch", args, result),
      );
      return changes;
    });
    const turn = await reply([
      await patch(await createFixtureItem(setup, "tasks", { name: "Own" }), { name: "Own 2" }),
    ]);
    // A chat stores what it wrote in a project with the project's id.
    await setup.admin.query("UPDATE semp_messages SET changes = $2::jsonb WHERE id = $1", [
      turn.messageId,
      JSON.stringify(write.map((change) => ({ ...change, spaceId }))),
    ]);

    const rows = (await review(turn, record.id)).properties;

    expect(rows.map((row) => row.after)).toEqual(["3. 11. 2027 11:00"]);
    await setPersonZone("Europe/Prague");
  });

  it.each([
    ["a page the reply made", "created", false],
    ["a page the reply made, whose line the person rewrote", "created", true],
    ["a page the reply restored", "restored", false],
  ])("takes back a subpage with %s", async (_case, kind, rewritten) => {
    const added = randomUUID();
    const { recorded: createHost, item: host } = await createdByReply({ name: "Host" });
    const writes: Recorded[] = [];
    if (kind === "restored") {
      await runInTenant(setup.tenant, () => cp.softDeleteItem(host.databaseId, host.id));
      writes.push(
        await agentWrite("item.restore", { itemId: host.id }, () =>
          cp.restoreItem(host.databaseId, host.id).then(() => ({ id: host.id })),
        ),
      );
    } else writes.push(createHost);
    writes.push(await addLine(host.id, added, "Added by AI"));
    const { recorded, subpage } = await recordedSubpage(host.id, { title: "Budget" });
    const turn = await reply([...writes, recorded]);
    if (rewritten) {
      await editPage(host.id, (doc) => {
        deleteBlocks(doc, [added]);
        insertBlocks(doc, null, [{ id: randomUUID(), type: "text", indent: 0, text: [{ insert: "Rewritten" }] }]);
      });
    }

    const { conflicts } = await revert(turn);

    expect(conflicts).toEqual(rewritten ? [{ itemId: host.id, reason: "changedSince" }] : []);
    expect((await readItem(host))?.deletedAt !== null).toBe(!rewritten);
    expect((await readItem(subpage))?.deletedAt ?? null).not.toBeNull();
  });

  it.each([
    ["added a line and a subpage", false, false],
    ["added a line the person rewrote, and a subpage", false, true],
    ["turned a line into a subpage", true, false],
  ])("leaves an existing page as it was when the reply %s", async (_case, converted, rewritten) => {
    const { item, blockIds } = await page(["First line", "Second line"]);
    const added = randomUUID();
    const line = await addLine(item.id, added, "Added by AI");
    const { recorded, subpage } = await recordedSubpage(
      item.id,
      converted ? { fromBlockIds: [blockIds[1]!] } : { title: "Budget" },
    );
    const turn = await reply([line, recorded]);
    if (rewritten) {
      await editPage(item.id, (doc) => {
        deleteBlocks(doc, [added]);
        insertBlocks(doc, null, [{ id: randomUUID(), type: "text", indent: 0, text: [{ insert: "Rewritten" }] }]);
      });
    }

    const { conflicts } = await revert(turn);

    expect(conflicts).toEqual(rewritten ? [{ itemId: item.id, reason: "changedSince" }] : []);
    expect((await pageTexts(item.id)).sort()).toEqual(
      ["First line", ...(rewritten ? ["Rewritten"] : []), "Second line"].sort(),
    );
    expect((await readItem(subpage))?.deletedAt ?? null).not.toBeNull();
  });

  it.each([
    ["created as its subtask and edited since", "atCreation", true],
    ["linked as its subtask afterwards and edited since", "afterwards", true],
    ["created as its subtask and untouched", "atCreation", false],
  ] as const)("trashes a created task only without a kept subtask: one %s", async (_case, linked, edited) => {
    let parent: Awaited<ReturnType<typeof createdByReply>>;
    let child: Awaited<ReturnType<typeof createdByReply>>;
    const writes: Recorded[] = [];
    if (linked === "atCreation") {
      parent = await createdByReply({ name: "Parent" });
      child = await createdByReply({ name: "Child" }, [{ propertyKey: "parent", targetItemIds: [parent.item.id] }]);
      writes.push(parent.recorded, child.recorded);
    } else {
      // The subtask first, so that the task above it is undone before it.
      child = await createdByReply({ name: "Child" });
      parent = await createdByReply({ name: "Parent" });
      const edge = {
        relationPropertyId: await propertyId(child.item, "parent"),
        callerItemId: child.item.id,
        targetItemId: parent.item.id,
      };
      writes.push(child.recorded, parent.recorded);
      writes.push(await agentWrite("relation.put", edge, () => cp.createRelation(edge)));
    }
    const turn = await reply(writes);
    if (edited) {
      await runInTenant(setup.tenant, () =>
        cp.updateItem({
          databaseId: child.item.databaseId,
          itemId: child.item.id,
          propertiesPatch: { name: "Mine now" },
        }),
      );
    }

    const { conflicts } = await revert(turn);

    expect(conflicts.map(({ itemId }) => itemId).sort()).toEqual(edited ? [parent.item.id, child.item.id].sort() : []);
    for (const made of [parent, child]) expect((await readItem(made.item))?.deletedAt === null).toBe(edited);
  });

  it.each([
    ["the person added under it", "added"],
    ["was there before and the reply moved under it", "moved"],
  ] as const)("keeps a created task above a subtask that %s", async (_case, how) => {
    const own = await createFixtureItem(setup, "tasks", { name: "Own", date: "2027-11-02" });
    // The change of the own task first, so that the task the reply created is undone before it.
    const writes: Recorded[] = how === "moved" ? [await patch(own, { date: "2027-11-05" })] : [];
    const parent = await createdByReply({ name: "Parent" });
    writes.push(parent.recorded);
    const edge = {
      relationPropertyId: await propertyId(own, "parent"),
      callerItemId: own.id,
      targetItemId: parent.item.id,
    };
    if (how === "moved") writes.push(await agentWrite("relation.put", edge, () => cp.createRelation(edge)));
    const turn = await reply(writes);
    if (how === "added") await runInTenant(setup.tenant, () => cp.createRelation(edge));

    const { conflicts } = await revert(turn);

    expect(conflicts).toEqual([{ itemId: parent.item.id, reason: "changedSince" }]);
    expect((await readItem(parent.item))?.deletedAt).toBeNull();
    expect((await readItem(own))?.deletedAt).toBeNull();
  });

  type Kind = "create" | "restore";
  type Tree = Record<"root" | "sub" | "nested", Fixture>;

  async function putUnder(child: Fixture, above: Fixture): Promise<void> {
    const edge = {
      relationPropertyId: await propertyId(child, "parent"),
      callerItemId: child.id,
      targetItemId: above.id,
    };
    await runInTenant(setup.tenant, () => cp.createRelation(edge));
  }

  const rename = (item: Fixture) =>
    runInTenant(setup.tenant, () =>
      cp.updateItem({ databaseId: item.databaseId, itemId: item.id, propertiesPatch: { name: "Mine now" } }),
    );
  const ownTaskUnder = async (above: Fixture) => {
    const own = await createFixtureItem(setup, "tasks", { name: "Own" });
    await putUnder(own, above);
    return own;
  };

  /** A task with a subtask and one below that, which the reply either made or brought back from the trash. */
  async function replyTree(kind: Kind, trashedBefore = false): Promise<{ tree: Tree; turn: PlayedTurn }> {
    if (kind === "create") {
      const root = await createdByReply({ name: "Root" });
      const sub = await createdByReply({ name: "Sub" }, [{ propertyKey: "parent", targetItemIds: [root.item.id] }]);
      const nested = await createdByReply({ name: "Nested" }, [
        { propertyKey: "parent", targetItemIds: [sub.item.id] },
      ]);
      const turn = await reply([root.recorded, sub.recorded, nested.recorded]);
      return { tree: { root: root.item, sub: sub.item, nested: nested.item }, turn };
    }
    const root = await createFixtureItem(setup, "tasks", { name: "Root" });
    const sub = await createFixtureItem(setup, "tasks", { name: "Sub" });
    const nested = await createFixtureItem(setup, "tasks", { name: "Nested" });
    await putUnder(sub, root);
    await putUnder(nested, sub);
    if (trashedBefore) await runInTenant(setup.tenant, () => cp.softDeleteItem(sub.databaseId, sub.id));
    await runInTenant(setup.tenant, () => cp.softDeleteItem(root.databaseId, root.id));
    const restored = await agentWrite("item.restore", { itemId: root.id }, () =>
      cp.restoreItem(root.databaseId, root.id),
    );
    return { tree: { root, sub, nested }, turn: await reply([restored]) };
  }

  interface TreeCase {
    name: string;
    kind: Kind;
    /** What happens after the reply; the items it answers have to stay live. */
    change: (tree: Tree) => Promise<Fixture[]>;
    /** The tasks of the tree that stay live. */
    stay: (keyof Tree)[];
    trashedBefore?: boolean;
  }

  const untouched = () => Promise.resolve([]);
  const all: (keyof Tree)[] = ["root", "sub", "nested"];
  const treeCases: TreeCase[] = [
    ...(["create", "restore"] as const).flatMap((kind): TreeCase[] => [
      { name: "was left untouched", kind, change: untouched, stay: [] },
      {
        name: "had its subtask edited",
        kind,
        change: async ({ sub }) => [await rename(sub).then(() => sub)],
        // A made task has its own entry, so an untouched one below the kept subtask still goes.
        stay: kind === "create" ? ["root", "sub"] : all,
      },
      {
        name: "had the task two levels down edited",
        kind,
        change: async ({ nested }) => [await rename(nested).then(() => nested)],
        stay: all,
      },
      {
        name: "got a task from elsewhere moved under it",
        kind,
        change: async ({ root }) => [await ownTaskUnder(root)],
        stay: kind === "create" ? ["root"] : all,
      },
      {
        name: "got a task added two levels down",
        kind,
        change: async ({ nested }) => [await ownTaskUnder(nested)],
        stay: all,
      },
      {
        name: "got a subpage the person made",
        kind,
        change: async ({ root }) => [(await recordedSubpage(root.id, { title: "Mine" })).subpage],
        stay: kind === "create" ? ["root"] : all,
      },
    ]),
    {
      name: "had its subtask moved out",
      kind: "restore",
      change: async ({ sub, root }) => {
        const edge = { relationPropertyId: await propertyId(sub, "parent"), callerItemId: sub.id };
        await runInTenant(setup.tenant, () => cp.deleteRelation({ ...edge, targetItemId: root.id }));
        return [sub];
      },
      stay: ["sub", "nested"],
    },
    {
      name: "had a subtask still trashed that the person restored afterwards",
      kind: "restore",
      trashedBefore: true,
      change: async ({ sub }) => {
        await runInTenant(setup.tenant, () => cp.restoreItem(sub.databaseId, sub.id));
        return [sub];
      },
      stay: all,
    },
  ];

  it.each(treeCases)(
    "trashes a task only with what the reply brought: $kind, one that $name",
    async ({ kind, change, stay, trashedBefore }) => {
      const { tree, turn } = await replyTree(kind, trashedBefore);
      const others = await change(tree);

      const { conflicts } = await revert(turn);

      expect(conflicts.length > 0).toBe(stay.includes("root") && stay.length > 0);
      for (const key of all) {
        expect({ key, live: (await readItem(tree[key]))?.deletedAt === null }).toEqual({
          key,
          live: stay.includes(key),
        });
      }
      for (const item of others) expect((await readItem(item))?.deletedAt).toBeNull();
    },
  );

  it.each([
    ["that stayed empty", false],
    ["the person added an event to", true],
  ])("trashes a calendar the reply created only alone: one %s", async (_case, added) => {
    const seed = await createFixtureItem(setup, "calendars", { name: "Seed" });
    const calendar = await createdByReply({ name: "Trips" }, [], seed.databaseId);
    const turn = await reply([calendar.recorded]);
    let event: Fixture | undefined;
    if (added) {
      event = await createFixtureItem(setup, "events", { name: "Mine", date: "2027-11-02" });
      // An event starts in the default calendar, so the person moves it.
      const move = {
        relationPropertyId: await propertyId(calendar.item, "events"),
        callerItemId: calendar.item.id,
        targetItemId: event.id,
      };
      const { id: eventId, databaseId } = event;
      await runInTenant(setup.tenant, async () => {
        const current = await withTransaction(setup.runtime, async (client) => {
          const definitions = await listPropertiesByDatabase(client, databaseId);
          return definitions.find((property) => property.key === "calendar")!.id;
        });
        const edge = { relationPropertyId: current, callerItemId: eventId };
        await cp.setRelation({ ...edge, targetItemId: move.callerItemId });
      });
    }

    const { conflicts } = await revert(turn);

    expect(conflicts).toEqual(added ? [{ itemId: calendar.item.id, reason: "changedSince" }] : []);
    expect((await readItem(calendar.item))?.deletedAt === null).toBe(added);
    if (event) expect((await readItem(event))?.deletedAt).toBeNull();
  });

  it.each([
    ["untouched", false],
    ["edited by the person", true],
  ])("trashes a page the reply created with a row nested under it only when the row is %s", async (_case, edited) => {
    const parent = await createFixtureItem(setup, "tasks", { name: "Above" });
    const { recorded, subpage } = await recordedSubpage(parent.id, { title: "Host" });
    const host = { recorded, item: subpage };
    const inline = await runInTenant(setup.tenant, () =>
      cp.createInlineDatabase({ name: "Inside", parentItemId: host.item.id }),
    );
    await runInTenant(setup.tenant, () =>
      cp.createProperty({ databaseId: inline.id, key: "label", name: "Label", type: "text" }),
    );
    const row = await createdByReply({ label: "Row" }, [], inline.id);
    // The row first, so that the page is undone before it.
    const turn = await reply([row.recorded, host.recorded]);
    if (edited) {
      await runInTenant(setup.tenant, () =>
        cp.updateItem({ databaseId: inline.id, itemId: row.item.id, propertiesPatch: { label: "Mine now" } }),
      );
    }

    const { conflicts } = await revert(turn);

    // The task above keeps the block of a page that stays, so it is reported with it.
    expect(conflicts.map(({ itemId }) => itemId).sort()).toEqual(
      edited ? [parent.id, host.item.id, row.item.id].sort() : [],
    );
    for (const made of [host.item, row.item]) expect((await readItem(made))?.deletedAt === null).toBe(edited);
  });

  it.each(["item.create", "item.restore"] as const)(
    "leaves a task that the reply's %s found there already",
    async (operation) => {
      const task = await createFixtureItem(setup, "tasks", { name: "Mine" });
      // A create replayed by its key and a restore of a live item both answer the item and write nothing.
      const found = await agentWrite(operation, { itemId: task.id, databaseId: task.databaseId }, () =>
        Promise.resolve(task),
      );
      const turn = await reply([found]);

      const { conflicts } = await revert(turn);

      expect(conflicts).toEqual([{ itemId: task.id, reason: "changedSince" }]);
      expect((await readItem(task))?.deletedAt).toBeNull();
    },
  );

  it.each([
    ["with tasks below it", true],
    ["alone", false],
  ])("treats a restore that did not record what came back, of a task %s", async (_case, below) => {
    const root = await createFixtureItem(setup, "tasks", { name: "Root" });
    if (below) await ownTaskUnder(root);
    await runInTenant(setup.tenant, () => cp.softDeleteItem(root.databaseId, root.id));
    const restored = await agentWrite("item.restore", { itemId: root.id }, () =>
      cp.restoreItem(root.databaseId, root.id),
    );
    for (const change of restored.changes) delete change.edit?.created?.brought;
    const turn = await reply([restored]);

    const { conflicts } = await revert(turn);

    expect(conflicts).toEqual(below ? [{ itemId: root.id, reason: "changedSince" }] : []);
    expect((await readItem(root))?.deletedAt === null).toBe(below);
  });

  it.each([
    ["with a large task below it", true],
    ["alone", false],
  ])(
    "keeps a restore reviewable past the size cap and takes the task back only alone: one %s",
    async (_case, below) => {
      const root = await createFixtureItem(setup, "tasks", { name: "Root" });
      if (below) await ownTaskUnder(root);
      await runInTenant(setup.tenant, () => cp.softDeleteItem(root.databaseId, root.id));
      const restored = await agentWrite("item.restore", { itemId: root.id }, () =>
        cp.restoreItem(root.databaseId, root.id),
      );
      for (const { state } of restored.changes[0]!.edit!.created!.brought!) {
        state!.properties.name = "x".repeat(SEMP_EDIT_MAX_CHARS);
      }
      const turn = await reply([{ ...restored, changes: mergeRecordedChanges(restored.changes) }]);

      expect((await cards(turn))[0]).toMatchObject({ reviewable: true, revertible: true });
      const { conflicts } = await revert(turn);

      expect(conflicts).toEqual(below ? [{ itemId: root.id, reason: "changedSince" }] : []);
      expect((await readItem(root))?.deletedAt === null).toBe(below);
    },
  );

  it("keeps a task a reply made in a shared project above one another member put under it", async () => {
    // Another member of the project: the other fixture user.
    const memberId = foreignUserId;
    const { spaceId } = await createSeededSpace(setup.runtime, { ownerUserId: userId, name: "Team", project: true });
    await runAsSystem("test", () =>
      withTransaction(setup.runtime, (client) => activateMembership(client, spaceId, memberId, "editor")),
    );
    const inSpace = <T>(work: () => Promise<T>, user = userId) =>
      runInSpace(spaceId, { userId: user, role: user === userId ? "owner" : "editor" }, work);
    const create = (name: string, user?: string) =>
      inSpace(async () => {
        const database = await withTransaction(setup.runtime, (client) => getDatabaseByModuleId(client, "tasks"));
        const item = await cp.createItem({ databaseId: database!.id, properties: { name } }, user ?? userId);
        return { id: item.id, databaseId: item.databaseId };
      }, user);
    let root: Fixture | undefined;
    const made = await inSpace(async () => {
      const database = await withTransaction(setup.runtime, (client) => getDatabaseByModuleId(client, "tasks"));
      const args = { databaseId: database!.id, properties: { name: "Ours" } };
      const { result, brought } = await recordPageEdits(() => cp.createItem(args, userId));
      root = { id: result.id, databaseId: result.databaseId };
      return withTransaction(setup.runtime, (client) =>
        buildRecordedItemChanges(client, "item.create", args, result, brought),
      );
    });
    const theirs = await create("Theirs", memberId);
    await inSpace(async () => {
      const definitions = await withTransaction(setup.runtime, (client) =>
        listPropertiesByDatabase(client, theirs.databaseId),
      );
      await cp.createRelation({
        relationPropertyId: definitions.find((property) => property.key === "parent")!.id,
        callerItemId: theirs.id,
        targetItemId: root!.id,
      });
    }, memberId);
    const turn = await reply([await patch(await createFixtureItem(setup, "tasks", { name: "Own" }), { name: "B" })]);
    await setup.admin.query("UPDATE semp_messages SET changes = $2::jsonb WHERE id = $1", [
      turn.messageId,
      JSON.stringify(made.map((change) => ({ ...change, spaceId }))),
    ]);

    const { conflicts } = await revert(turn);

    expect(conflicts).toEqual([{ itemId: root!.id, reason: "changedSince" }]);
    await inSpace(async () => {
      for (const task of [root!, theirs]) {
        expect((await cp.getItem(task.databaseId, task.id))?.deletedAt).toBeNull();
      }
    });
  });

  it.each([
    ["a subpage that stays", true],
    ["a subpage the reply did not create", false],
  ])("reports the missing block of %s", async (_case, made) => {
    const { item } = await page(["First line"]);
    const { recorded, subpage } = await recordedSubpage(item.id, { title: "Budget" });
    // The reply's own write is the block: made with the subpage, or an indent of one that was there.
    const write = made
      ? recorded
      : await editPage(item.id, (doc) => {
          const block = readPageBlocks(doc).find((entry) => entry.pageId === subpage.id)!;
          writeBlock(doc, { id: block.id!, type: "page", pageId: subpage.id, indent: 1, text: block.text });
        });
    const turn = await reply([write]);
    if (made) {
      await addLine(subpage.id, randomUUID(), "Written since");
      await editPage(item.id, (doc) => {
        deleteBlocks(doc, [readPageBlocks(doc).find((entry) => entry.pageId === subpage.id)!.id!]);
      });
    } else await runInTenant(setup.tenant, () => cp.softDeleteItem(subpage.databaseId, subpage.id));

    const { conflicts } = await revert(turn);

    expect(conflicts).toContainEqual({ itemId: item.id, reason: "changedSince" });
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
