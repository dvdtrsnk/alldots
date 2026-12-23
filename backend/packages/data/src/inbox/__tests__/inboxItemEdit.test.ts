import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createBlob } from "../../blobs/blobsStore.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { createItemWithClient } from "../../chokePoint/itemWrites.js";
import * as itemsStore from "../../chokePoint/itemsStore.js";
import * as propertiesStore from "../../chokePoint/propertiesStore.js";
import * as relationsStore from "../../chokePoint/relationsStore.js";
import { withTransaction } from "../../db/pool.js";
import { heartbeatFireJobKey } from "../../scheduler/schedulerStore.js";
import { seedSystem } from "../../seed/seedSystem.js";
import {
  INBOX_ITEM_TYPES_MODULE_ID,
  INBOX_MODULE_ID,
  PROCESSING_PROPOSALS_MODULE_ID,
} from "../../seed/inboxPipelineKeys.js";
import {
  createInboxItemWithClient,
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
} from "../../testSupport/testDb.js";
import type { ItemRow } from "../../types.js";
import { insertInboxAttachments, listInboxAttachments } from "../inboxAttachmentsStore.js";
import { listInboxCards } from "../inboxCardsStore.js";
import { createDeleteInboxItemRouteHandler, createEditInboxItemRouteHandler } from "../inboxRouteHandlers.js";
import { createAlldotsTickAction, type ComputeAlldotsProposalFn } from "../inboxTickAction.js";
import { createInboxTypeWithClient } from "../inboxTypesStore.js";
import { JOURNAL_INBOX_COMPUTED_KEY, recomputeJournalInboxDay } from "../journalInboxCompute.js";
import { confirmProposalWithClient, rejectProposalWithClient } from "../proposalActions.js";

/**
 * `PATCH` and `DELETE /api/inbox/items/:id`, through the routes' handlers and the production writers on an
 * `alldots_data` pool inside a tenant, so row-level security applies; the queue is read through the superuser pool.
 */

let admin: Pool;
let pool: Pool;

interface Pipeline {
  tenant: string;
  inboxId: string;
  typesId: string;
  proposalsId: string;
  journalId: string;
  journalDayDefinitionId: string;
  sourceInboxDefinitionId: string;
  updateHeartbeatId: string;
}

async function pipelineOf(tenant: string): Promise<Pipeline> {
  return runInTenant(tenant, () =>
    withTransaction(pool, async (client) => {
      const inbox = await getDatabaseByModuleId(client, INBOX_MODULE_ID);
      const types = await getDatabaseByModuleId(client, INBOX_ITEM_TYPES_MODULE_ID);
      const proposals = await getDatabaseByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
      const journal = await getDatabaseByModuleId(client, "journal");
      if (!inbox || !types || !proposals || !journal) throw new Error("The Inbox pipeline was not seeded");
      const definitionOf = async (databaseId: string, key: string): Promise<string> => {
        const property = await propertiesStore.getPropertyByKey(client, databaseId, key);
        const definition = property && (await relationsStore.getRelationDefinitionByPropertyId(client, property.id));
        if (!definition) throw new Error(`No relation '${key}' in database ${databaseId}`);
        return definition.id;
      };
      const heartbeat = await client.query<{ id: string }>(
        `SELECT id FROM project_heartbeats
         WHERE rule ->> 'kind' = 'onItemEvent' AND rule ->> 'databaseId' = $1 AND rule ->> 'event' = 'update'`,
        [inbox.id],
      );
      if (!heartbeat.rows[0]) throw new Error("The Inbox 'update' heartbeat was not seeded");
      return {
        tenant,
        inboxId: inbox.id,
        typesId: types.id,
        proposalsId: proposals.id,
        journalId: journal.id,
        journalDayDefinitionId: await definitionOf(inbox.id, "journalDay"),
        sourceInboxDefinitionId: await definitionOf(proposals.id, "sourceInbox"),
        updateHeartbeatId: heartbeat.rows[0].id,
      };
    }),
  );
}

function inTenant<T>(p: Pipeline, work: (client: PoolClient) => Promise<T>): Promise<T> {
  return runInTenant(p.tenant, () => withTransaction(pool, work));
}

async function createTaskType(
  p: Pipeline,
  name = "Task",
  targetDatabase: "tasks" | "companies" = "tasks",
): Promise<string> {
  const type = await inTenant(p, (client) =>
    createInboxTypeWithClient(client, {
      inboxItemTypesDatabaseId: p.typesId,
      name,
      emoji: "x",
      status: "active",
      processingMethod: "database",
      targetDatabase,
    }),
  );
  return type.id;
}

async function capture(p: Pipeline, text: string, typeId?: string): Promise<string> {
  const item = await inTenant(p, (client) =>
    createInboxItemWithClient(client, {
      inboxDatabaseId: p.inboxId,
      date: "2026-10-16",
      time: "09:00",
      text,
      type: typeId,
    }),
  );
  return item.id;
}

async function tick(p: Pipeline, itemId: string, compute: ComputeAlldotsProposalFn): Promise<void> {
  await runInTenant(p.tenant, () =>
    createAlldotsTickAction(pool, compute)(
      {
        inboxDatabaseId: p.inboxId,
        inboxItemTypesDatabaseId: p.typesId,
        processingProposalsDatabaseId: p.proposalsId,
      },
      { heartbeatId: "hb", projectItemId: "proj", itemId },
    ),
  );
}

function taskNamed(name: string): ComputeAlldotsProposalFn {
  return async () => ({ properties: { name } });
}

async function cardOf(p: Pipeline, itemId: string): Promise<ItemRow | null> {
  return inTenant(p, async (client) => {
    for (const edge of await relationsStore.listRelationsForItem(client, p.sourceInboxDefinitionId, itemId)) {
      const card = await itemsStore.getItemById(client, p.proposalsId, relationsStore.otherSide(edge, itemId));
      if (card && !card.deletedAt) return card;
    }
    return null;
  });
}

async function requireCard(p: Pipeline, itemId: string): Promise<ItemRow> {
  const card = await cardOf(p, itemId);
  if (!card) throw new Error(`Inbox item ${itemId} has no card`);
  return card;
}

async function proposedTaskItem(p: Pipeline, text = "Buy milk") {
  const typeId = await createTaskType(p);
  const itemId = await capture(p, text, typeId);
  await tick(p, itemId, taskNamed(text));
  const card = await requireCard(p, itemId);
  expect(card.properties.status).toBe("proposed");
  return { typeId, itemId, cardId: card.id };
}

async function confirmedTaskItem(p: Pipeline, text = "Buy milk") {
  const proposed = await proposedTaskItem(p, text);
  const confirmed = await inTenant(p, (client) =>
    confirmProposalWithClient(client, { processingProposalsDatabaseId: p.proposalsId }, proposed.cardId),
  );
  const taskId = z.string().parse(confirmed.properties.resultItemId);
  return { ...proposed, taskId };
}

/** An item whose confirmed card created a company in an existing project. */
async function confirmedCompanyItem(p: Pipeline) {
  const projectId = await inTenant(p, async (client) => {
    const projects = await getDatabaseByModuleId(client, "projects");
    if (!projects) throw new Error("The Projects database was not seeded");
    return (await createItemWithClient(client, { databaseId: projects.id, properties: { name: "Garden" } })).id;
  });
  const company: ComputeAlldotsProposalFn = async () => ({
    properties: { name: "Seeds Ltd" },
    relations: { projects: [projectId] },
  });
  const itemId = await capture(p, "Seeds Ltd", await createTaskType(p, "Company", "companies"));
  await tick(p, itemId, company);
  const confirmCard = async () => {
    const card = await requireCard(p, itemId);
    const confirmed = await inTenant(p, (client) =>
      confirmProposalWithClient(client, { processingProposalsDatabaseId: p.proposalsId }, card.id),
    );
    return z.string().parse(confirmed.properties.resultItemId);
  };
  return { itemId, projectId, company, confirmCard, companyId: await confirmCard() };
}

/** The companies of a project, in the trash or not. */
async function companiesOf(projectId: string): Promise<string[]> {
  const { rows } = await admin.query<{ id: string }>(
    `SELECT c.id FROM items c JOIN databases d ON d.id = c.database_id AND d.owner_module_id = 'companies'
       JOIN item_relations r ON r.item_a = c.id OR r.item_b = c.id
      WHERE $1 IN (r.item_a, r.item_b)`,
    [projectId],
  );
  return rows.map((row) => row.id);
}

/** Live or trashed, so a test can tell a trashed item from one that never existed. */
async function anyItem(p: Pipeline, itemId: string): Promise<ItemRow> {
  const [item] = await inTenant(p, (client) => itemsStore.getItemsByIdsIncludingDeleted(client, [itemId]));
  if (!item) throw new Error(`Item ${itemId} does not exist`);
  return item;
}

async function dayOf(p: Pipeline, itemId: string): Promise<string[]> {
  return inTenant(p, async (client) =>
    (await relationsStore.listRelationsForItem(client, p.journalDayDefinitionId, itemId)).map((edge) =>
      relationsStore.otherSide(edge, itemId),
    ),
  );
}

const daySummarySchema = z.array(
  z.object({
    id: z.string(),
    text: z.string().nullable(),
    status: z.string().nullable(),
    openTarget: z.object({ itemId: z.string(), databaseKey: z.string().nullable() }).nullable(),
  }),
);

async function inboxOfDay(p: Pipeline, dayId: string) {
  await runInTenant(p.tenant, () => recomputeJournalInboxDay(pool, dayId));
  return storedInboxOfDay(p, dayId);
}

/** The day's Inbox as its computed cache holds it now, without recomputing it first. */
async function storedInboxOfDay(p: Pipeline, dayId: string) {
  const day = await inTenant(p, (client) => itemsStore.getItemById(client, p.journalId, dayId));
  return daySummarySchema.parse(day?.computed[JOURNAL_INBOX_COMPUTED_KEY] ?? []);
}

async function attachBlob(p: Pipeline, itemId?: string): Promise<{ blobId: string; attachmentId: string | null }> {
  return inTenant(p, async (client) => {
    const blob = await createBlob(client, {
      mimeType: "application/pdf",
      byteSize: 10,
      storageKey: `${p.tenant}/inbox/${randomUUID()}`,
    });
    if (itemId === undefined) return { blobId: blob.id, attachmentId: null };
    const [attachmentId] = await insertInboxAttachments(client, itemId, [{ blobId: blob.id, source: "files" }]);
    return { blobId: blob.id, attachmentId: attachmentId ?? null };
  });
}

async function attachmentsOf(p: Pipeline, itemId: string) {
  return (await inTenant(p, (client) => listInboxAttachments(client, [itemId]))).map((row) => ({
    attachmentId: row.attachmentId,
    blobId: row.blobId,
  }));
}

function edit(p: Pipeline, itemId: string, body: unknown) {
  return runInTenant(p.tenant, () => createEditInboxItemRouteHandler(pool)({ params: { id: itemId }, body }));
}

function remove(p: Pipeline, itemId: string) {
  return runInTenant(p.tenant, () =>
    createDeleteInboxItemRouteHandler(pool)({ params: { id: itemId }, body: undefined }),
  );
}

async function queuedJobKeys(): Promise<Array<string | null>> {
  const { rows } = await admin.query<{ key: string | null }>("SELECT key FROM graphile_worker.jobs ORDER BY id");
  return rows.map((row) => row.key);
}

/** Completes every queued job, so that a job enqueued afterwards is a new row. */
async function discardQueuedJobs(): Promise<void> {
  await admin.query("SELECT graphile_worker.complete_jobs(ARRAY(SELECT id FROM graphile_worker.jobs))");
}

const historySchema = z.array(z.object({ author: z.string(), kind: z.string().optional() }));

async function openCardIds(p: Pipeline): Promise<string[]> {
  const list = await inTenant(p, (client) => listInboxCards(client, { ownerUserId: randomUUID(), locale: "en" }));
  return list.cards.map((card) => card.cardId);
}

describe("PATCH and DELETE /api/inbox/items/:id", () => {
  let p: Pipeline;
  let foreign: Pipeline;

  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data");
  });

  beforeEach(async () => {
    await resetDatabase(admin);
    const tenant = await createTestTenant(admin);
    const other = await createTestTenant(admin);
    await runInTenant(tenant, () => seedSystem(pool));
    await runInTenant(other, () => seedSystem(pool));
    p = await pipelineOf(tenant);
    foreign = await pipelineOf(other);
  });

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  describe("editing an item whose card is confirmed", () => {
    it("trashes the item the confirmation created, sends the card back as computing and queues the tick", async () => {
      const { itemId, cardId, taskId } = await confirmedTaskItem(p);
      await discardQueuedJobs();

      const answer = await edit(p, itemId, { text: "Buy oat milk" });

      expect(answer).toEqual({ status: 200, body: { itemId } });
      expect((await anyItem(p, itemId)).properties.text).toBe("Buy oat milk");
      expect((await anyItem(p, taskId)).deletedAt).not.toBeNull();
      const card = await requireCard(p, itemId);
      expect(card.id).toBe(cardId);
      expect(card.properties).toMatchObject({ status: "computing", resultItemId: null, results: null });
      expect(historySchema.parse(card.properties.history).at(-1)).toEqual({ author: "user", kind: "sourceEdited" });
      expect(await queuedJobKeys()).toContain(heartbeatFireJobKey(p.updateHeartbeatId, itemId));

      await tick(p, itemId, taskNamed("Buy oat milk"));
      expect((await requireCard(p, itemId)).properties).toMatchObject({
        status: "proposed",
        proposal: { properties: { name: "Buy oat milk" } },
      });
    });

    it("changes the type of a confirmed item, reversing the confirmation first", async () => {
      const { itemId, taskId } = await confirmedTaskItem(p);
      const otherTypeId = await createTaskType(p, "Chore");

      const answer = await edit(p, itemId, { typeId: otherTypeId });

      expect(answer).toEqual({ status: 200, body: { itemId } });
      expect((await anyItem(p, taskId)).deletedAt).not.toBeNull();
      expect((await requireCard(p, itemId)).properties.status).toBe("computing");
    });

    it("frees the project of a company the confirmation created, for the card of the edited item", async () => {
      const { itemId, projectId, company, confirmCard, companyId } = await confirmedCompanyItem(p);
      expect(await companiesOf(projectId)).toEqual([companyId]);

      await edit(p, itemId, { text: "Seeds Ltd, the garden's supplier" });

      expect((await anyItem(p, companyId)).deletedAt).not.toBeNull();
      expect(await companiesOf(projectId)).toEqual([]);
      await tick(p, itemId, company);
      const nextCompanyId = await confirmCard();
      expect(nextCompanyId).not.toBe(companyId);
      expect(await companiesOf(projectId)).toEqual([nextCompanyId]);
    });
  });

  describe("editing an item whose card is open or discarded", () => {
    it.each([
      ["proposed", async () => undefined],
      [
        "rejected",
        async (cardId: string) => {
          await inTenant(p, (client) =>
            rejectProposalWithClient(client, { processingProposalsDatabaseId: p.proposalsId }, cardId),
          );
        },
      ],
    ] as const)("sends a %s card back as computing and the tick recomputes it", async (_status, decide) => {
      const { itemId, cardId } = await proposedTaskItem(p);
      await decide(cardId);
      await discardQueuedJobs();

      await edit(p, itemId, { text: "Buy bread", time: "10:30" });

      expect((await anyItem(p, itemId)).properties).toMatchObject({ text: "Buy bread", time: "10:30" });
      expect((await requireCard(p, itemId)).properties.status).toBe("computing");
      expect(await queuedJobKeys()).toContain(heartbeatFireJobKey(p.updateHeartbeatId, itemId));
      let seen: string | undefined;
      await tick(p, itemId, async (input) => {
        seen = z.string().parse(input.sourceItem.properties.text);
        return { properties: { name: "Buy bread" } };
      });
      expect(seen).toBe("Buy bread");
      expect((await requireCard(p, itemId)).properties.status).toBe("proposed");
    });

    it("creates no card for an item that has none, and queues the tick that will", async () => {
      const itemId = await capture(p, "Call mum");
      await discardQueuedJobs();

      await edit(p, itemId, { text: "Call dad" });

      expect(await cardOf(p, itemId)).toBeNull();
      expect(await queuedJobKeys()).toContain(heartbeatFireJobKey(p.updateHeartbeatId, itemId));
    });

    it("replaces the type edge with another type, and removes it for null", async () => {
      const { itemId } = await proposedTaskItem(p);
      const otherTypeId = await createTaskType(p, "Chore");
      const typesOf = async () =>
        inTenant(p, async (client) => {
          const property = await propertiesStore.getPropertyByKey(client, p.inboxId, "type");
          const definition = await relationsStore.getRelationDefinitionByPropertyId(client, property?.id ?? "");
          return (await relationsStore.listRelationsForItem(client, definition?.id ?? "", itemId)).map((edge) =>
            relationsStore.otherSide(edge, itemId),
          );
        });

      await edit(p, itemId, { typeId: otherTypeId });
      expect(await typesOf()).toEqual([otherTypeId]);

      await edit(p, itemId, { typeId: null });
      expect(await typesOf()).toEqual([]);
      expect((await requireCard(p, itemId)).properties.status).toBe("computing");
    });
  });

  describe("the date", () => {
    it("moves the item to the new date's Journal day and recomputes both days before answering", async () => {
      const itemId = await capture(p, "Dentist");
      const [oldDay] = await dayOf(p, itemId);
      if (!oldDay) throw new Error("The capture linked no Journal day");
      expect((await inboxOfDay(p, oldDay)).map((entry) => entry.id)).toEqual([itemId]);
      await discardQueuedJobs();

      await edit(p, itemId, { date: "2026-10-18" });

      const [newDay] = await dayOf(p, itemId);
      if (!newDay) throw new Error("The edit left the item without a Journal day");
      expect(newDay).not.toBe(oldDay);
      expect((await anyItem(p, newDay)).properties.period).toBe("2026-10-18");
      expect(await storedInboxOfDay(p, oldDay)).toEqual([]);
      expect((await storedInboxOfDay(p, newDay)).map((entry) => entry.id)).toEqual([itemId]);
      expect(await inboxOfDay(p, oldDay)).toEqual([]);
      expect((await inboxOfDay(p, newDay)).map((entry) => entry.id)).toEqual([itemId]);
    });
  });

  describe("the attachments", () => {
    it("adds and removes attachments in one edit, releasing the removed attachment's blob", async () => {
      const itemId = await capture(p, "Receipt");
      const old = await attachBlob(p, itemId);
      const added = await attachBlob(p);

      await edit(p, itemId, {
        addAttachments: [{ blobId: added.blobId, source: "camera" }],
        removeAttachmentIds: [old.attachmentId],
      });

      const attachments = await attachmentsOf(p, itemId);
      expect(attachments.map((attachment) => attachment.blobId)).toEqual([added.blobId]);
      const { rows } = await admin.query<{ id: string }>("SELECT id FROM blobs WHERE id = $1", [old.blobId]);
      expect(rows).toEqual([]);
    });

    it.each([
      ["an attachment of another item", "removeAttachmentIds"],
      ["the last attachment of an item without text", "text"],
      ["a blob the item already has", "addAttachments"],
      ["a blob the same edit takes away", "addAttachments"],
      ["a blob that does not exist", "addAttachments"],
    ] as const)("refuses removing or adding %s with a 400 on %s, and writes nothing", async (scenario, field) => {
      const itemId = await capture(p, scenario === "the last attachment of an item without text" ? " " : "Receipt");
      const own = await attachBlob(p, itemId);
      const otherItem = await capture(p, "Other");
      const other = await attachBlob(p, otherItem);
      const bodies = {
        "an attachment of another item": { removeAttachmentIds: [other.attachmentId] },
        "the last attachment of an item without text": { removeAttachmentIds: [own.attachmentId] },
        "a blob the item already has": { addAttachments: [{ blobId: own.blobId, source: "files" }] },
        "a blob the same edit takes away": {
          removeAttachmentIds: [own.attachmentId],
          addAttachments: [{ blobId: own.blobId, source: "files" }],
        },
        "a blob that does not exist": { addAttachments: [{ blobId: randomUUID(), source: "files" }] },
      };
      const before = { item: await anyItem(p, itemId), attachments: await attachmentsOf(p, itemId) };
      await discardQueuedJobs();

      await expect(edit(p, itemId, bodies[scenario])).rejects.toMatchObject({
        status: 400,
        details: { field },
      });

      expect({ item: await anyItem(p, itemId), attachments: await attachmentsOf(p, itemId) }).toEqual(before);
      expect(await attachmentsOf(p, otherItem)).toEqual([{ attachmentId: other.attachmentId, blobId: other.blobId }]);
      expect(await queuedJobKeys()).toEqual([]);
    });

    it("accepts an empty text for an item that keeps an attachment", async () => {
      const itemId = await capture(p, "Receipt");
      await attachBlob(p, itemId);

      await edit(p, itemId, { text: "" });

      expect((await anyItem(p, itemId)).properties.text).toBe("");
    });
  });

  describe("the request", () => {
    it.each([
      ["a body that is no object", [], undefined],
      ["an empty body", {}, undefined],
      ["an unknown key", { name: "x" }, "name"],
      ["a non-string text", { text: 1 }, "text"],
      ["a text with NUL", { text: "a\u0000b" }, "text"],
      ["a text with a lone surrogate", { text: "a\ud83d" }, "text"],
      ["a date that is no calendar date", { date: "2026-02-30" }, "date"],
      ["a date with a time", { date: "2026-10-16T10:00" }, "date"],
      ["a time that is no wall-clock time", { time: "24:00" }, "time"],
      ["a typeId that is no UUID", { typeId: "task" }, "typeId"],
      ["attachments that are no array", { addAttachments: {} }, "addAttachments"],
      [
        "an attachment with an unknown source",
        { addAttachments: [{ blobId: randomUUID(), source: "x" }] },
        "addAttachments",
      ],
      ["attachment ids that are no UUIDs", { removeAttachmentIds: ["a"] }, "removeAttachmentIds"],
    ] as const)("answers 400 for %s and writes nothing", async (_case, body, field) => {
      const itemId = await capture(p, "Buy milk");
      const before = await anyItem(p, itemId);
      await discardQueuedJobs();

      const refusal = await edit(p, itemId, body).catch((error: unknown) => error);

      expect(refusal).toMatchObject({ status: 400 });
      if (field !== undefined) expect(refusal).toMatchObject({ details: { field } });
      expect(await anyItem(p, itemId)).toEqual(before);
      expect(await queuedJobKeys()).toEqual([]);
    });

    it("answers 400 for an archived type and writes nothing", async () => {
      const itemId = await capture(p, "Buy milk");
      const archived = await inTenant(p, (client) =>
        createInboxTypeWithClient(client, {
          inboxItemTypesDatabaseId: p.typesId,
          name: "Old",
          emoji: "x",
          status: "archived",
          processingMethod: "database",
          targetDatabase: "tasks",
        }),
      );
      const before = await anyItem(p, itemId);

      await expect(edit(p, itemId, { typeId: archived.id, text: "x" })).rejects.toMatchObject({
        status: 400,
        details: { field: "typeId" },
      });
      expect(await anyItem(p, itemId)).toEqual(before);
    });
  });

  describe("deleting an item", () => {
    it("trashes the item a confirmation created and the Inbox item, and the card leaves the stack for good", async () => {
      const { itemId, cardId, taskId } = await confirmedTaskItem(p);
      const [day] = await dayOf(p, itemId);
      if (!day) throw new Error("The capture linked no Journal day");
      await discardQueuedJobs();

      const answer = await remove(p, itemId);

      expect(answer).toEqual({ status: 204, body: undefined });
      expect((await anyItem(p, itemId)).deletedAt).not.toBeNull();
      expect((await anyItem(p, taskId)).deletedAt).not.toBeNull();
      const card = await anyItem(p, cardId);
      expect(card.properties).toMatchObject({
        status: "rejected",
        results: null,
        invalidReason: { code: "sourceDeleted", itemId },
      });
      expect(await openCardIds(p)).not.toContain(cardId);
      expect(await storedInboxOfDay(p, day)).toEqual([]);

      // The tick the deletion queued leaves the discarded card alone.
      await tick(p, itemId, taskNamed("unused"));
      expect((await anyItem(p, cardId)).properties.status).toBe("rejected");
      expect(await openCardIds(p)).not.toContain(cardId);
    });

    it("frees the project of a company the confirmation created", async () => {
      const { itemId, projectId, companyId } = await confirmedCompanyItem(p);

      await remove(p, itemId);

      expect((await anyItem(p, companyId)).deletedAt).not.toBeNull();
      expect(await companiesOf(projectId)).toEqual([]);
    });

    it("discards a proposed card with its item", async () => {
      const { itemId, cardId } = await proposedTaskItem(p);
      expect(await openCardIds(p)).toContain(cardId);

      await remove(p, itemId);

      expect((await anyItem(p, cardId)).properties.status).toBe("rejected");
      expect(await openCardIds(p)).not.toContain(cardId);
    });

    it("answers 404 for an item already in Trash", async () => {
      const itemId = await capture(p, "Gone");
      await remove(p, itemId);

      await expect(remove(p, itemId)).rejects.toMatchObject({ status: 404, code: "not_found" });
    });
  });

  describe("the open target of a Journal day entry", () => {
    it("names the created item for a confirmed card, and nothing once it is trashed or for other states", async () => {
      const { itemId, taskId } = await confirmedTaskItem(p);
      const proposed = await proposedTaskItem(p, "Water plants");
      const [day] = await dayOf(p, itemId);
      if (!day) throw new Error("The capture linked no Journal day");

      const entries = await inboxOfDay(p, day);
      expect(entries.find((entry) => entry.id === itemId)).toMatchObject({
        status: "confirmed",
        openTarget: { itemId: taskId, databaseKey: "tasks" },
      });
      expect(entries.find((entry) => entry.id === proposed.itemId)).toMatchObject({
        status: "proposed",
        openTarget: null,
      });

      const task = await anyItem(p, taskId);
      await inTenant(p, (client) => itemsStore.softDeleteItem(client, task.databaseId, taskId));
      expect((await inboxOfDay(p, day)).find((entry) => entry.id === itemId)?.openTarget).toBeNull();
    });
  });

  describe("tenant isolation", () => {
    it.each(["PATCH", "DELETE"] as const)(
      "answers %s for another tenant's item with 404, as for a random id, and changes nothing there",
      async (method) => {
        const { itemId, cardId } = await proposedTaskItem(foreign, "Not yours");
        const before = { item: await anyItem(foreign, itemId), card: await anyItem(foreign, cardId) };
        const send = (id: string) => (method === "PATCH" ? edit(p, id, { text: "Mine now" }) : remove(p, id));

        const foreignAnswer = await send(itemId).catch((error: unknown) => error);
        const randomAnswer = await send(randomUUID()).catch((error: unknown) => error);

        expect(foreignAnswer).toMatchObject({ status: 404, code: "not_found", message: "Inbox source not found" });
        expect(randomAnswer).toMatchObject({ status: 404, code: "not_found", message: "Inbox source not found" });
        expect({ item: await anyItem(foreign, itemId), card: await anyItem(foreign, cardId) }).toEqual(before);
      },
    );
  });
});
