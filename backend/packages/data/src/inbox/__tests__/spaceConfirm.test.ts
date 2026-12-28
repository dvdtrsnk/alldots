import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUser } from "../../auth/usersStore.js";
import { createChokePoint } from "../../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { createItemWithClient } from "../../chokePoint/itemWrites.js";
import { getItemsByIdsIncludingDeleted } from "../../chokePoint/itemsStore.js";
import { PERSON_READER } from "../../agentGrants/agentDatabaseAccess.js";
import { withTransaction } from "../../db/pool.js";
import { createSubpageWithClient } from "../../docs/pageOperations.js";
import { readPageMarkdown } from "../../docs/pageMarkdown.js";
import {
  INBOX_ITEM_TYPES_MODULE_ID,
  INBOX_MODULE_ID,
  PROCESSING_PROPOSALS_MODULE_ID,
} from "../../seed/inboxPipelineKeys.js";
import { createSpace } from "../../tenancy/createSpace.js";
import { activateMembership } from "../../tenancy/membershipsStore.js";
import { provisionTenant } from "../../tenancy/provisionTenant.js";
import { leaveSpace, transferSpaceOwnership } from "../../tenancy/spaceMembers.js";
import { updateSpace } from "../../tenancy/updateSpace.js";
import { allAppModules, setAppModulesForTest } from "../../testSupport/appModuleFixtures.js";
import { holdTransaction } from "../../testSupport/heldTransaction.js";
import { waitForBackendBlockedBy } from "../../testSupport/lockWaits.js";
import { losingAnswerOfCommit, runningAfterCommit } from "../../testSupport/lostConnection.js";
import { handlePeopleLastContactRecomputeTask } from "../../people/lastContact.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import type { ItemRow } from "../../types.js";
import { SPACE_CONFIRM_DATABASES } from "../proposalSpaceFit.js";
import { createInboxItemWithClient } from "../inboxStore.js";
import { listInboxCards, type InboxCard } from "../inboxCardsStore.js";
import {
  createConfirmProposalRouteHandler,
  createDeleteInboxItemRouteHandler,
  createEditInboxItemRouteHandler,
  createReopenProposalRouteHandler,
} from "../inboxRouteHandlers.js";
import { proposalHistoryEntrySchema } from "../proposalHistory.js";
import { createAlldotsTickAction, type ComputeAlldotsProposalFn } from "../inboxTickAction.js";
import { createInboxTypeWithClient } from "../inboxTypesStore.js";
import { JOURNAL_INBOX_COMPUTED_KEY, recomputeJournalInboxDay } from "../journalInboxCompute.js";
import { readConfirmationResults } from "../proposalActions.js";
import { handleInboxSpaceConfirmSettleTask } from "../spaceConfirmSettleJob.js";
import { readSpaceConfirmMark } from "../spaceConfirmMark.js";
import { loadInboxCardThreadContext, renderInboxCardThreadContext } from "../threadCardContext.js";

const CAPTURED = "Captured words nobody else may read";
/** The transactions of a confirmation without a key: judge, check the space, mark, write the space, store the results. */
const MARKED = 3;
const WRITTEN_IN_SPACE = 4;

interface Member {
  userId: string;
  tenantId: string;
}

interface Card {
  cardId: string;
  sourceId: string;
}

type Computed = Awaited<ReturnType<ComputeAlldotsProposalFn>>;

let admin: Pool;
let pool: Pool;
let owner: Member;
let spaceId: string;
/** Two projects of the space. */
let garden: string;
let kitchen: string;

async function newMember(): Promise<Member> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const user = await createUser(admin, { email: `${randomUUID()}@example.test`, passwordHash: "unused", tenantId });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, tenantId };
}

async function newSpaceMember(role: "editor" | "viewer"): Promise<Member> {
  const member = await newMember();
  await runAsSystem("test", () =>
    withTransaction(pool, (client) => activateMembership(client, spaceId, member.userId, role)),
  );
  return member;
}

const asOwner = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(owner.tenantId, fn);
const inPersonal = <T>(work: (client: PoolClient) => Promise<T>): Promise<T> =>
  asOwner(() => withTransaction(pool, work));
const inSpace = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(spaceId, fn);

/** Run inside the tenant the database belongs to. */
async function databaseId(moduleId: string): Promise<string> {
  const database = await withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`Missing ${moduleId}`);
  return database.id;
}

/** Run inside the tenant the property belongs to. */
async function propertyId(moduleId: string, key: string): Promise<string> {
  const property = (await createChokePoint(pool).listProperties(await databaseId(moduleId))).find(
    (entry) => entry.key === key,
  );
  if (!property) throw new Error(`Missing ${moduleId}.${key}`);
  return property.id;
}

const newItem = (tenantId: string, moduleId: string, name: string): Promise<string> =>
  runInTenant(tenantId, async () => {
    const item = await createChokePoint(pool).createItem({
      databaseId: await databaseId(moduleId),
      properties: { name },
    });
    return item.id;
  });

/** A card the tick wrote from a computed answer for an item of a type that targets `moduleId`. */
async function newCard(moduleId: "tasks" | "events" | "people" | "companies", computed: Computed): Promise<Card> {
  return asOwner(async () => {
    const config = {
      inboxDatabaseId: await databaseId(INBOX_MODULE_ID),
      inboxItemTypesDatabaseId: await databaseId(INBOX_ITEM_TYPES_MODULE_ID),
      processingProposalsDatabaseId: await databaseId(PROCESSING_PROPOSALS_MODULE_ID),
    };
    const sourceId = await withTransaction(pool, async (client) => {
      const type = await createInboxTypeWithClient(client, {
        inboxItemTypesDatabaseId: config.inboxItemTypesDatabaseId,
        name: `Type ${randomUUID()}`,
        emoji: "x",
        status: "active",
        processingMethod: "database",
        targetDatabase: moduleId,
      });
      const source = await createInboxItemWithClient(client, {
        inboxDatabaseId: config.inboxDatabaseId,
        date: "2026-12-20",
        time: "09:00",
        text: CAPTURED,
        type: type.id,
      });
      return source.id;
    });
    await createAlldotsTickAction(pool, async () => computed)(config, {
      heartbeatId: "hb",
      projectItemId: "proj",
      itemId: sourceId,
    });
    const { rows } = await admin.query<{ id: string }>(
      "SELECT p.id FROM items p JOIN item_relations r ON r.item_a = p.id AND r.item_b = $2 WHERE p.database_id = $1",
      [config.processingProposalsDatabaseId, sourceId],
    );
    const cardId = rows[0]?.id;
    if (!cardId) throw new Error("The tick stored no card");
    const card = await cardItem(cardId);
    expect(card.properties).toMatchObject({ status: "proposed" });
    return { cardId, sourceId };
  });
}

const taskCard = (): Promise<Card> => newCard("tasks", { properties: { name: "Order soil", date: "2030-12-24" } });

const PLANTING: Computed = {
  properties: {},
  operations: [
    {
      op: "create",
      database: "events",
      alias: "event",
      properties: { name: "Planting", date: "2030-12-28", timeFrom: "10:00", timeTo: "11:00", alertMinutes: 30 },
      relations: { people: [{ alias: "jana" }] },
    },
    { op: "create", database: "people", alias: "jana", properties: { name: "Jana", relationship: "craftsman" } },
  ],
};

const PLANTING_WITH_COMPANY: Computed = {
  properties: {},
  operations: [
    {
      op: "create",
      database: "events",
      alias: "event",
      properties: { name: "Planting", date: "2030-12-28" },
      relations: { company: [{ alias: "firm" }] },
    },
    { op: "create", database: "companies", alias: "firm", properties: { name: "Seeds Ltd" } },
  ],
};

/** A card written as the producers write one, for the shapes no tick of these tests makes. */
async function storedCard(properties: Record<string, unknown>): Promise<string> {
  return asOwner(async () => {
    const id = await databaseId(PROCESSING_PROPOSALS_MODULE_ID);
    return withTransaction(pool, async (client) => {
      const card = await createItemWithClient(
        client,
        { databaseId: id, properties: { kind: "inbox", status: "proposed", ...properties } },
        { allowedSystemKeys: ["kind", "status", "proposal", "userOverrides"] },
      );
      return card.id;
    });
  });
}

/** An item in any tenant, live or trashed. */
async function anyItem(tenantId: string, itemId: string): Promise<ItemRow> {
  const [item] = await runInTenant(tenantId, () =>
    withTransaction(pool, (client) => getItemsByIdsIncludingDeleted(client, [itemId])),
  );
  if (!item) throw new Error(`Item ${itemId} does not exist`);
  return item;
}

const cardItem = (cardId: string): Promise<ItemRow> => anyItem(owner.tenantId, cardId);
const isLive = async (itemId: string): Promise<boolean> => (await anyItem(spaceId, itemId)).deletedAt === null;

interface ConfirmRequest {
  space?: unknown;
  body?: Record<string, unknown>;
  key?: string;
  member?: Member;
  on?: Pool;
}

function confirm(cardId: string, { body = {}, key, member = owner, on = pool, ...request }: ConfirmRequest = {}) {
  const space = "space" in request ? request.space : { spaceId, projectId: garden };
  return runInTenant(member.tenantId, () =>
    createConfirmProposalRouteHandler(on)({
      params: { id: cardId },
      body: { ...body, ...(space === undefined ? {} : { space }) },
      identity: { user: { id: member.userId } },
      req: { headers: key === undefined ? {} : { "idempotency-key": key } },
    }),
  );
}

function reopen(cardId: string, { key, body = {}, on = pool }: { key?: string; body?: unknown; on?: Pool } = {}) {
  return asOwner(() =>
    createReopenProposalRouteHandler(on)({
      params: { id: cardId },
      body,
      identity: { user: { id: owner.userId } },
      req: { headers: key === undefined ? {} : { "idempotency-key": key } },
    }),
  );
}

const settle = (cardId: string, on = pool): Promise<void> =>
  asOwner(() => handleInboxSpaceConfirmSettleTask(on, { proposalId: cardId }));

/** A confirmation whose request died after `transactions` of its transactions had committed. */
async function interruptedAfter(transactions: number, cardId: string): Promise<void> {
  await expect(confirm(cardId, { on: losingAnswerOfCommit(pool, transactions) })).rejects.toThrow(
    "The connection was lost",
  );
  expect(readSpaceConfirmMark(await cardItem(cardId))).toMatchObject({ state: "writing", spaceId, projectId: garden });
}

/** The live items of the four databases a card writes to, by module. */
async function writtenItems(tenantId: string): Promise<Array<{ module: string; id: string; name: unknown }>> {
  const { rows } = await admin.query<{ module: string; id: string; name: unknown }>(
    `SELECT d.owner_module_id AS module, i.id, i.properties -> 'name' AS name
       FROM items i JOIN databases d ON d.id = i.database_id
      WHERE i.tenant_id = $1 AND i.deleted_at IS NULL AND d.owner_module_id = ANY($2) ORDER BY 1, i.created_at, 2`,
    [tenantId, [...SPACE_CONFIRM_DATABASES.keys()]],
  );
  return rows;
}

const namesInSpace = async (): Promise<unknown[]> => (await writtenItems(spaceId)).map((item) => item.name);

/** The companies the garden project is linked to, in the trash or not. */
async function companyOfGarden(): Promise<string[]> {
  const { rows } = await admin.query<{ id: string }>(
    `SELECT c.id FROM items c JOIN item_relations r ON r.item_a = c.id OR r.item_b = c.id
       JOIN databases d ON d.id = c.database_id
      WHERE d.owner_module_id = 'companies' AND $1 IN (r.item_a, r.item_b)`,
    [garden],
  );
  return rows.map((row) => row.id);
}

/** A company of the garden project that no card created. */
async function giveGardenACompany(): Promise<string> {
  const company = await newItem(spaceId, "companies", "Soil Ltd");
  await inSpace(async () =>
    createChokePoint(pool).createRelation({
      relationPropertyId: await propertyId("companies", "projects"),
      callerItemId: company,
      targetItemId: garden,
    }),
  );
  return company;
}

/** Every row a refused or repeated request could have written in the given tenants. */
async function written(tenantIds: string[] = [owner.tenantId, spaceId]) {
  const rowsOf = async (text: string) => (await admin.query<{ row: string }>(text, [tenantIds])).rows;
  return {
    items: await rowsOf(
      "SELECT id || '/' || version || '/' || coalesce(deleted_at::text, '') AS row FROM items WHERE tenant_id = ANY($1) ORDER BY 1",
    ),
    edges: await rowsOf("SELECT id::text AS row FROM item_relations WHERE tenant_id = ANY($1) ORDER BY 1"),
    reservations: await rowsOf("SELECT key AS row FROM idempotency_keys WHERE tenant_id = ANY($1) ORDER BY 1"),
    answers: await rowsOf("SELECT key AS row FROM idempotent_responses WHERE tenant_id = ANY($1) ORDER BY 1"),
    jobs: await rowsOf(
      `SELECT j.id::text AS row FROM graphile_worker._private_jobs j
        WHERE (j.payload::jsonb->>'tenantId')::uuid = ANY($1) ORDER BY 1`,
    ),
  };
}

/** Ownership goes to a new member; the old owner stays an editor or leaves. */
async function loseSpace({ leave = false } = {}): Promise<Member> {
  const heir = await newSpaceMember("editor");
  await runAsSystem("test", () =>
    transferSpaceOwnership(pool, { spaceId, actorUserId: owner.userId, newOwnerUserId: heir.userId }),
  );
  if (leave) await runAsSystem("test", () => leaveSpace(pool, spaceId, owner.userId));
  return heir;
}

/** `target`, noting every tenant its transactions run in. */
function recordingTenants(target: Pool, tenants: Set<string>): Pool {
  return new Proxy(target, {
    get(inner, key, receiver) {
      if (key !== "connect") return Reflect.get(inner, key, receiver);
      return async () => {
        const client = await inner.connect();
        return new Proxy(client, {
          get(connection, property, original) {
            if (property !== "query") return Reflect.get(connection, property, original);
            return new Proxy(connection.query.bind(connection), {
              apply(query, self, args: unknown[]): unknown {
                const [text, values] = args;
                if (typeof text === "string" && text.includes("app.tenant_id") && Array.isArray(values)) {
                  tenants.add(String(values[0]));
                }
                return Reflect.apply(query, self, args);
              },
            });
          },
        });
      };
    },
  });
}

/** What an answer says of the card, without how the request that changed it got there. */
function answered(answer: Awaited<ReturnType<typeof confirm>>) {
  if (!("item" in answer)) throw new Error("The answer has no card");
  const { id, version, properties } = answer.item;
  return { status: answer.status, results: answer.results, card: { id, version, properties } };
}

const resultsOf = async (cardId: string) => readConfirmationResults((await cardItem(cardId)).properties);

/** The entries of the card's history that say it was confirmed. */
async function confirmationsOf(cardId: string): Promise<unknown[]> {
  const { history } = (await cardItem(cardId)).properties;
  if (!Array.isArray(history)) throw new Error(`Card ${cardId} has no history`);
  return history.filter((entry: unknown) => proposalHistoryEntrySchema.parse(entry).message === "Confirmed by user.");
}

async function listedCard(cardId: string): Promise<InboxCard> {
  const list = await inPersonal((client) => listInboxCards(client, { ownerUserId: owner.userId, locale: "en" }));
  const card = list.cards.find((candidate) => candidate.cardId === cardId);
  if (!card) throw new Error(`Card ${cardId} is not in the list`);
  return card;
}

const changeInSpace = (itemId: string, properties: Record<string, unknown>) =>
  inSpace(async () =>
    createChokePoint(pool).updateItem({
      databaseId: (await anyItem(spaceId, itemId)).databaseId,
      itemId,
      propertiesPatch: properties,
    }),
  );

const trashInSpace = (itemId: string) =>
  inSpace(async () => createChokePoint(pool).softDeleteItem((await anyItem(spaceId, itemId)).databaseId, itemId));

describe("confirming an Inbox card into a space", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data", { max: 8 });
  });

  beforeEach(async () => {
    await resetDatabase(admin);
    owner = await newMember();
    spaceId = await createSpace(pool, { ownerUserId: owner.userId, name: "Shared" });
    garden = await newItem(spaceId, "projects", "Garden");
    kitchen = await newItem(spaceId, "projects", "Kitchen");
  });

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  describe("what arrives", () => {
    it("holds the seed of a space's databases in the table of what crosses", async () => {
      const seeded = await inSpace(async () => {
        const { rows } = await admin.query<{
          module: string;
          key: string;
          type: string;
          options: string[] | null;
          target: string | null;
        }>(
          `SELECT d.owner_module_id AS module, p.key, p.type, t.owner_module_id AS target,
                  (SELECT array_agg(o ->> 'key') FROM jsonb_array_elements(p.config -> 'options') o) AS options
             FROM properties p JOIN databases d ON d.id = p.database_id
             LEFT JOIN databases t ON t.id::text = p.config ->> 'targetDatabaseId'
            WHERE p.tenant_id = $1 AND p.owner = 'user' AND d.owner_module_id = ANY($2)`,
          [spaceId, [...SPACE_CONFIRM_DATABASES.keys()]],
        );
        return rows;
      });
      for (const [module, fields] of SPACE_CONFIRM_DATABASES) {
        const own = seeded.filter((property) => property.module === module);
        const values = own.filter((property) => property.type !== "relation" && property.type !== "rollup");
        expect(Object.fromEntries(values.map(({ key, options }) => [key, options]))).toEqual(fields.values);
        const relations = own.filter(
          ({ type, target }) => type === "relation" && SPACE_CONFIRM_DATABASES.has(target ?? ""),
        );
        expect(relations.map(({ key }) => key).sort()).toEqual(
          [...fields.relations, ...fields.inheritedRelations].sort(),
        );
        expect(own.some(({ key, target }) => key === fields.projectRelation && target === "projects")).toBe(true);
      }
    });

    it.each([
      ["tasks", { name: "Order soil", date: "2099-12-24", status: "notDone" }, "project"],
      ["events", { name: "Planting", date: "2030-12-28", type: "meeting" }, "project"],
      ["people", { name: "Jana", relationship: "craftsman" }, "projects"],
      ["companies", { name: "Seeds Ltd", ico: "123" }, "projects"],
    ] as const)(
      "puts a card for %s into the project as the owner's item, and only there",
      async (module, properties, projectKey) => {
        const { cardId } = await newCard(module, { properties });
        const viewer = await newSpaceMember("viewer");
        const personalBefore = await writtenItems(owner.tenantId);

        const answer = await confirm(cardId);

        const [item, ...others] = await writtenItems(spaceId);
        expect(others).toEqual([]);
        expect(answer).toMatchObject({
          status: 200,
          item: {
            id: cardId,
            properties: { status: "confirmed", resultItemId: item!.id, resultLabel: properties.name },
          },
          results: [
            {
              ref: "primary",
              itemId: item!.id,
              spaceId,
              databaseKey: module,
              label: properties.name,
              linkLabels: ["Garden"],
            },
          ],
        });
        const seen = await runAsSystem("test", () =>
          runInSpace(spaceId, { userId: viewer.userId, role: "viewer" }, async () => ({
            item: await createChokePoint(pool).getItem(await databaseId(module), item!.id),
            projects: await createChokePoint(pool).listItemRelations(item!.id, await propertyId(module, projectKey)),
          })),
        );
        expect(seen.item).toMatchObject({ createdBy: owner.userId, properties });
        expect(seen.projects?.map((edge) => edge.targetItemId)).toEqual([garden]);
        expect(await writtenItems(owner.tenantId)).toEqual(personalBefore);
        const origins = await admin.query<{ id: string }>(
          "SELECT item_id AS id FROM item_origins WHERE tenant_id = ANY($1)",
          [[owner.tenantId, spaceId]],
        );
        expect(origins.rowCount).toBe(0);
        const page = await inSpace(() => withTransaction(pool, (client) => readPageMarkdown(client, item!.id)));
        expect(page.docId).toBeNull();
        const leaked = await admin.query<{ id: string }>(
          "SELECT id FROM items WHERE tenant_id = $1 AND properties::text LIKE $2",
          [spaceId, `%${CAPTURED}%`],
        );
        expect(leaked.rowCount).toBe(0);
      },
    );

    it("puts an event and the person related to it there, the alert as the owner's own value", async () => {
      const { cardId } = await newCard("events", PLANTING);
      const viewer = await newSpaceMember("viewer");
      const personalBefore = await writtenItems(owner.tenantId);

      const answer = await confirm(cardId);

      const [event, person] = await writtenItems(spaceId);
      expect(answer).toMatchObject({
        results: [
          {
            ref: "event",
            itemId: event!.id,
            role: "primary",
            spaceId,
            date: "2030-12-28",
            linkLabels: ["Jana", "Garden"],
          },
          { ref: "jana", itemId: person!.id, role: "secondary", spaceId, linkLabels: ["Garden"] },
        ],
      });
      const readAs = (member: Member, role: "owner" | "viewer") =>
        runAsSystem("test", () =>
          runInSpace(spaceId, { userId: member.userId, role }, async () => {
            const chokePoint = createChokePoint(pool);
            return {
              event: await chokePoint.getItem(await databaseId("events"), event!.id),
              people: await chokePoint.listItemRelations(event!.id, await propertyId("events", "people")),
              projects: await chokePoint.listItemRelations(person!.id, await propertyId("people", "projects")),
            };
          }),
        );
      const seen = await readAs(viewer, "viewer");
      expect(seen.event?.properties).toMatchObject({ name: "Planting", timeFrom: "10:00", timeTo: "11:00" });
      expect(seen.event?.properties.alertMinutes ?? null).toBeNull();
      expect(seen.people?.map((edge) => edge.targetItemId)).toEqual([person!.id]);
      expect(seen.projects?.map((edge) => edge.targetItemId)).toEqual([garden]);
      expect((await readAs(owner, "owner")).event?.properties.alertMinutes).toBe(30);
      expect(await writtenItems(owner.tenantId)).toEqual(personalBefore);
    });

    describe("the times of a card made in Prague", () => {
      const NEW_YORK = "America/New_York";
      const PRAGUE = "Europe/Prague";
      const DAY = "2099-01-15";

      it.each([
        ["an event", NEW_YORK, { timeFrom: "10:00", timeTo: "11:00" }, ["10:00", "11:00", PRAGUE]],
        ["an event without an end", NEW_YORK, { timeFrom: "10:00" }, ["10:00", "11:00", PRAGUE]],
        ["an event timed by its date", NEW_YORK, { date: `${DAY}T10:00` }, ["10:00", "11:00", PRAGUE]],
        ["an instant", NEW_YORK, { date: `${DAY}T10:00:00Z`, timeTo: "13:00" }, ["11:00", "13:00", PRAGUE]],
        ["an all-day event", NEW_YORK, {}, [null, null, null]],
        ["an event", PRAGUE, { timeFrom: "10:00", timeTo: "11:00" }, ["10:00", "11:00", null]],
        ["an instant", PRAGUE, { date: `${DAY}T10:00:00Z` }, ["11:00", "12:00", null]],
      ])("keeps %s in a space of %s: %j", async (_name, timezone, times, [timeFrom, timeTo, timeZone]) => {
        await updateSpace(pool, { spaceId, actorUserId: owner.userId, update: { timezone } });
        const { cardId } = await newCard("events", { properties: { name: "Planting", date: DAY, ...times } });

        await confirm(cardId);

        const [event] = await writtenItems(spaceId);
        const { properties } = await anyItem(spaceId, event!.id);
        expect(properties).toMatchObject({ date: DAY });
        expect([properties.timeFrom ?? null, properties.timeTo ?? null, properties.timeZone ?? null]).toEqual([
          timeFrom,
          timeTo,
          timeZone,
        ]);
      });

      it.each([
        [NEW_YORK, ["10:00", "11:00"], [DAY, "04:00", "05:00"]],
        [NEW_YORK, ["03:00", "04:00"], ["2099-01-14", "21:00", "22:00"]],
        [NEW_YORK, ["03:00"], ["2099-01-14", "21:00", null]],
        [NEW_YORK, ["05:00", "06:00"], ["2099-01-14", "23:00", "24:00"]],
        [NEW_YORK, ["05:00", "07:30"], ["2099-01-14", "23:00", "24:00"]],
        ["Asia/Tokyo", ["15:00", "18:00"], [DAY, "23:00", "24:00"]],
        [NEW_YORK, [], [DAY, null, null]],
        [PRAGUE, ["10:00", "11:00"], [DAY, "10:00", "11:00"]],
      ])("moves a task to the same moments in %s: %j", async (timezone, [timeFrom, timeTo], stored) => {
        await updateSpace(pool, { spaceId, actorUserId: owner.userId, update: { timezone } });
        const { cardId } = await newCard("tasks", {
          properties: {
            name: "Order soil",
            date: DAY,
            ...(timeFrom === undefined ? {} : { timeFrom }),
            ...(timeTo === undefined ? {} : { timeTo }),
          },
        });

        await confirm(cardId);

        const [task] = await writtenItems(spaceId);
        const { properties } = await anyItem(spaceId, task!.id);
        expect([properties.date, properties.timeFrom ?? null, properties.timeTo ?? null]).toEqual(stored);
      });

      it("refuses a task that ends before it starts, as a personal confirmation does", async () => {
        await updateSpace(pool, { spaceId, actorUserId: owner.userId, update: { timezone: NEW_YORK } });
        const cardId = await storedCard({
          proposal: {
            entityKind: "database",
            target: await asOwner(() => databaseId("tasks")),
            properties: { name: "Order soil", date: DAY, timeFrom: "15:00", timeTo: "14:00" },
          },
        });

        await expect(confirm(cardId)).rejects.toMatchObject({ status: 400 });

        expect((await cardItem(cardId)).properties.status).toBe("proposed");
        expect(await namesInSpace()).toEqual([]);
      });
    });

    it("gives the project the company of an event, which the event shows through the project", async () => {
      const { cardId } = await newCard("events", PLANTING_WITH_COMPANY);
      expect((await listedCard(cardId)).space?.omitted).toEqual([]);

      await confirm(cardId);

      const written = await writtenItems(spaceId);
      const event = written.find((item) => item.module === "events")!;
      const company = written.find((item) => item.module === "companies")!;
      expect(await companyOfGarden()).toEqual([company.id]);
      const derived = await inSpace(() => createChokePoint(pool).getDerivedValuesForItems([event.id]));
      expect(derived.get(event.id)).toEqual({
        company: { values: [{ id: company.id, title: "Seeds Ltd" }], via: "project", projectIds: [garden] },
      });
    });

    it("assigns the task of a confirmed card to who confirms it", async () => {
      const { cardId } = await taskCard();

      await confirm(cardId);

      const [task] = await writtenItems(spaceId);
      expect((await anyItem(spaceId, task!.id)).properties.assignees).toEqual([owner.userId]);
    });

    it("writes the card's page sections to the created item", async () => {
      const { cardId } = await newCard("tasks", {
        properties: { name: "Order soil" },
        pageSections: [{ heading: "To buy", blockType: "bullet", items: ["Soil", "Seeds"] }],
      });

      await confirm(cardId);

      const [result] = await resultsOf(cardId);
      expect(result!.blockIds).toHaveLength(3);
      const page = await inSpace(() => withTransaction(pool, (client) => readPageMarkdown(client, result!.itemId)));
      expect(JSON.stringify(page)).toContain("Seeds");
      expect(JSON.stringify(page)).not.toContain(CAPTURED);
    });
  });

  describe("what the card says members will read", () => {
    /** What a viewer of the space reads of its items, by name. */
    async function readByViewer(viewer: Member): Promise<Map<unknown, Record<string, unknown>>> {
      const items = await writtenItems(spaceId);
      return runAsSystem("test", () =>
        runInSpace(spaceId, { userId: viewer.userId, role: "viewer" }, async () => {
          const read = new Map<unknown, Record<string, unknown>>();
          for (const { module, id, name } of items) {
            const item = await createChokePoint(pool).getItem(await databaseId(module), id);
            read.set(name, item?.properties ?? {});
          }
          return read;
        }),
      );
    }

    const createdOf = async (cardId: string) => (await listedCard(cardId)).space?.created;

    const DOCTOR = { name: "Dr. Novak", relationship: "therapist", phones: "+420777000222" };

    it.each([
      [
        "tasks",
        { name: "Drive Jana", date: "2099-12-24", timeFrom: "08:00", timeTo: "09:30", status: "notDone" },
        { description: "Third floor", flagged: true },
      ],
      [
        "events",
        { name: "Visit", date: "2030-12-28", timeFrom: "08:00", type: "meeting" },
        {
          timeTo: "09:30",
          endDate: "2030-12-29",
          description: "Bring the papers",
          place: "Clinic, floor 3",
          url: "https://clinic.test/visit",
        },
      ],
      [
        "people",
        { name: "Jana", contact: "phone" },
        { phones: "+420777000111", birthday: "1990-05-05", relationship: "therapist" },
      ],
      ["companies", { name: "Seeds Ltd" }, { ico: "123", web: "https://seeds.test" }],
    ] as const)("lists every value of a card for %s that a viewer then reads", async (module, shown, hidden) => {
      const properties = { ...shown, ...hidden };
      const { cardId } = await newCard(module, { properties });
      const viewer = await newSpaceMember("viewer");

      expect(await createdOf(cardId)).toEqual([{ databaseKey: module, primary: true, values: properties }]);

      await confirm(cardId);
      expect((await readByViewer(viewer)).get(properties.name)).toMatchObject(properties);
    });

    it("lists no value that is empty, personal or stays behind", async () => {
      const cardId = await storedCard({
        proposal: {
          entityKind: "database",
          target: await asOwner(() => databaseId("events")),
          properties: {
            name: "Visit",
            date: "2030-12-28",
            place: "",
            url: null,
            alertMinutes: 30,
            travelMinutes: 15,
            type: "workshop",
          },
        },
      });

      expect((await listedCard(cardId)).space).toEqual({
        omitted: ["type"],
        created: [{ databaseKey: "events", primary: true, values: { name: "Visit", date: "2030-12-28" } }],
      });
    });

    it.each([
      ["tasks", "2099-12-24"],
      ["events", "2099-12-24"],
      ["events", "2099-12-24T10:00:00Z"],
    ])("lists no times of an all-day card for %s that stores some (%s)", async (module, date) => {
      const cardId = await storedCard({
        proposal: {
          entityKind: "database",
          target: await asOwner(() => databaseId(module)),
          properties: { name: "Trip", date, timeFrom: "10:00", timeTo: "11:00" },
        },
        userOverrides: { primary: { allDay: true } },
      });
      const viewer = await newSpaceMember("viewer");

      const values = { name: "Trip", date: "2099-12-24" };
      expect(await createdOf(cardId)).toEqual([{ databaseKey: module, primary: true, values }]);

      await confirm(cardId);
      const read = (await readByViewer(viewer)).get("Trip");
      expect(read).toMatchObject(values);
      expect([read?.timeFrom ?? null, read?.timeTo ?? null]).toEqual([null, null]);
    });

    it("lists the time in an event's date in the person's zone, whatever the zone of the space", async () => {
      await updateSpace(pool, { spaceId, actorUserId: owner.userId, update: { timezone: "America/New_York" } });
      const { cardId } = await newCard("events", { properties: { name: "Visit", date: "2030-01-15T10:00:00Z" } });

      expect(await createdOf(cardId)).toEqual([
        { databaseKey: "events", primary: true, values: { name: "Visit", date: "2030-01-15", timeFrom: "11:00" } },
      ]);
    });

    it("lists a person the card creates beside its event, with every value of them", async () => {
      const event = { name: "Visit", date: "2030-12-28" };
      const { cardId } = await newCard("events", {
        properties: {},
        operations: [
          {
            op: "create",
            database: "events",
            alias: "event",
            properties: event,
            relations: { people: [{ alias: "doctor" }] },
          },
          { op: "create", database: "people", alias: "doctor", properties: DOCTOR },
        ],
      });
      const viewer = await newSpaceMember("viewer");

      expect(await createdOf(cardId)).toEqual([
        { databaseKey: "events", primary: true, values: event },
        { databaseKey: "people", primary: false, values: DOCTOR },
      ]);

      await confirm(cardId);
      expect((await readByViewer(viewer)).get(DOCTOR.name)).toMatchObject(DOCTOR);
    });
  });

  describe("what stays behind", () => {
    it("is named by the list and left out by the confirmation", async () => {
      const known = await newItem(owner.tenantId, "people", "Karel");
      const custom = await asOwner(async () =>
        createChokePoint(pool).addPropertyOption(await propertyId("events", "type"), { label: "Workshop" }),
      );
      const { cardId } = await newCard("events", {
        properties: { name: "Planting", date: "2030-12-28", type: custom.key },
        relations: { people: [known] },
      });

      const { omitted } = (await listedCard(cardId)).space!;
      await confirm(cardId);

      expect([...omitted].sort()).toEqual(["people", "type"]);
      const [event] = await writtenItems(spaceId);
      const { properties } = await anyItem(spaceId, event!.id);
      expect(properties).toMatchObject({ name: "Planting", date: "2030-12-28" });
      expect(properties.type ?? null).toBeNull();
      expect(await writtenItems(spaceId)).toHaveLength(1);
      const people = await inSpace(async () =>
        createChokePoint(pool).listItemRelations(event!.id, await propertyId("events", "people")),
      );
      expect(people).toEqual([]);
    });

    it("names an existing company of an event, which stays behind", async () => {
      const company = await newItem(owner.tenantId, "companies", "Seeds Ltd");
      const { cardId } = await newCard("events", {
        properties: { name: "Planting", date: "2030-12-28" },
        relations: { company: [company] },
      });

      expect((await listedCard(cardId)).space?.omitted).toEqual(["company"]);
      await confirm(cardId);

      expect(await namesInSpace()).toEqual(["Planting"]);
      expect(await companyOfGarden()).toEqual([]);
    });

    it("is empty for a card that crosses whole", async () => {
      const { cardId } = await newCard("events", PLANTING);

      expect((await listedCard(cardId)).space?.omitted).toEqual([]);
    });

    it("is the whole card when it creates two companies, updates an item, writes a page, a project or an MCP server or is a recording", async () => {
      await setAppModulesForTest(pool, owner.tenantId, { transcripts: true });
      const known = await newItem(owner.tenantId, "people", "Karel");
      const project = await newItem(owner.tenantId, "projects", "Home");
      const [events, projects, mcpServers, companies] = await asOwner(async () => [
        await databaseId("events"),
        await databaseId("projects"),
        await databaseId("mcpServers"),
        await databaseId("companies"),
      ]);
      const envelopes = {
        companies: {
          entityKind: "database",
          target: companies,
          properties: { name: "Seeds Ltd" },
          operations: [
            {
              ref: "seeds",
              op: "create",
              databaseKey: "companies",
              role: "primary",
              properties: { name: "Seeds Ltd" },
            },
            {
              ref: "soil",
              op: "create",
              databaseKey: "companies",
              role: "secondary",
              properties: { name: "Soil Ltd" },
            },
          ],
        },
        update: {
          entityKind: "database",
          target: events,
          properties: { name: "Planting" },
          operations: [
            { ref: "event", op: "create", databaseKey: "events", role: "primary", properties: { name: "Planting" } },
            { ref: "known", op: "update", itemId: known, role: "secondary", properties: { phones: "1" } },
          ],
        },
        page: { entityKind: "pageContent", target: project, properties: { markdown: "Text", placement: "end" } },
        project: { entityKind: "database", target: projects, properties: { name: "New" } },
        mcp: { entityKind: "database", target: mcpServers, properties: { name: "Server" } },
        recording: { entityKind: "transcription", target: randomUUID(), properties: { name: "Recording" } },
      };
      const cards = new Map<string, string>();
      for (const [name, proposal] of Object.entries(envelopes)) cards.set(name, await storedCard({ proposal }));
      const before = await written();

      for (const [name, cardId] of cards) {
        expect((await listedCard(cardId)).space, name).toBeNull();
        await expect(confirm(cardId), name).rejects.toMatchObject({ status: 409, code: "proposal_not_for_space" });
      }

      expect(await written()).toEqual(before);
    });
  });

  describe("refusals of the destination", () => {
    it.each([
      [
        "a space the user is not in",
        404,
        "not_found",
        async () => ({ spaceId: await foreignSpace(), projectId: garden }),
      ],
      [
        "a space the user only edits",
        403,
        "space_owner_required",
        async () => {
          const editedSpace = await foreignSpace();
          await runAsSystem("test", () =>
            withTransaction(pool, (client) => activateMembership(client, editedSpace, owner.userId, "editor")),
          );
          return { spaceId: editedSpace, projectId: await newItem(editedSpace, "projects", "Theirs") };
        },
      ],
      ["a project that does not exist", 400, "validation_failed", async () => ({ spaceId, projectId: randomUUID() })],
      [
        "a project of the personal tenant",
        400,
        "validation_failed",
        async () => ({ spaceId, projectId: await newItem(owner.tenantId, "projects", "Home") }),
      ],
      [
        "a trashed project",
        400,
        "validation_failed",
        async () => {
          await trashInSpace(kitchen);
          return { spaceId, projectId: kitchen };
        },
      ],
      [
        "an archived project",
        400,
        "validation_failed",
        async () => {
          await changeInSpace(kitchen, { status: "archived" });
          return { spaceId, projectId: kitchen };
        },
      ],
      [
        "a project a disabled app module hides",
        400,
        "validation_failed",
        async () => {
          // Raw SQL: no space is seeded with an app module's system project.
          await admin.query(
            "UPDATE databases SET owner_project_item_id = $2 WHERE tenant_id = $1 AND owner_module_id = 'transcripts'",
            [spaceId, kitchen],
          );
          await setAppModulesForTest(pool, spaceId, { transcripts: false });
          return { spaceId, projectId: kitchen };
        },
      ],
      [
        "a closed database",
        403,
        "app_module_disabled",
        async () => {
          // Raw SQL: no app module of today owns one of the four databases, so one is put under a closed database.
          const transcript = await inSpace(async () =>
            withTransaction(pool, async (client) =>
              createItemWithClient(client, { databaseId: (await getDatabaseByModuleId(client, "transcripts"))!.id }),
            ),
          );
          await admin.query(
            "UPDATE databases SET parent_item_id = $2 WHERE tenant_id = $1 AND owner_module_id = 'tasks'",
            [spaceId, transcript.id],
          );
          await setAppModulesForTest(pool, spaceId, { transcripts: false });
          return { spaceId, projectId: garden };
        },
      ],
    ])("refuses %s and writes nothing", async (_name, status, code, destination) => {
      const { cardId } = await taskCard();
      const space = await destination();
      const tenants = [owner.tenantId, spaceId, space.spaceId];
      const before = await written(tenants);

      await expect(confirm(cardId, { space, key: "refused" })).rejects.toMatchObject({ status, code });

      expect(await written(tenants)).toEqual(before);
    });

    it.each([false, true])("refuses a company for a project that has one (in the trash: %s)", async (trashed) => {
      const { cardId } = await newCard("events", PLANTING_WITH_COMPANY);
      const company = await giveGardenACompany();
      if (trashed) await trashInSpace(company);
      const before = await written();

      await expect(confirm(cardId)).rejects.toMatchObject({ status: 409, code: "cardinality_violation" });

      expect(await written()).toEqual(before);
    });

    it.each([
      ["a credential beside the space", { credential: { credentialType: "bearer_token", plaintext: "x" } }, 400],
      ["another version of the card", { ifVersion: "999" }, 409],
    ])("refuses %s and writes nothing", async (_name, body, status) => {
      const { cardId } = await taskCard();
      const before = await written();

      await expect(confirm(cardId, { body })).rejects.toMatchObject({ status });

      expect(await written()).toEqual(before);
    });

    it.each([
      ["no object", "space"],
      [{ spaceId: "x", projectId: "y" }, "spaceId"],
      [{ spaceId: randomUUID() }, "projectId"],
    ])("refuses %j as a destination", async (space, field) => {
      const { cardId } = await taskCard();

      await expect(confirm(cardId, { space })).rejects.toMatchObject({ status: 400, details: { field } });
    });

    it("does not find the card of another user", async () => {
      const { cardId } = await taskCard();
      const other = await newMember();
      const before = await written();

      await expect(confirm(cardId, { member: other })).rejects.toMatchObject({ status: 404 });

      expect(await written()).toEqual(before);
    });

    it("answers a confirmed card as it is, whatever the destination and body", async () => {
      const { cardId } = await taskCard();
      const first = await confirm(cardId);

      const second = await confirm(cardId, {
        space: { spaceId: randomUUID(), projectId: randomUUID() },
        body: { credential: { credentialType: "bearer_token", plaintext: "x" } },
      });

      expect(answered(second)).toEqual(answered(first));
      expect(await namesInSpace()).toEqual(["Order soil"]);
    });

    it("answers a card confirmed personally as it is", async () => {
      const { cardId } = await taskCard();
      const first = await confirm(cardId, { space: undefined });

      expect(answered(await confirm(cardId))).toEqual(answered(first));
      expect(await namesInSpace()).toEqual([]);
    });
  });

  describe("a confirmation whose request died", () => {
    const RUNS = [
      ["the settle job", (cardId: string) => settle(cardId)],
      ["a repeated confirmation", (cardId: string) => confirm(cardId)],
      [
        "a confirmation that names another destination",
        (cardId: string) => confirm(cardId, { space: { spaceId, projectId: kitchen } }),
      ],
      ["a confirmation without a destination", (cardId: string) => confirm(cardId, { space: undefined })],
    ] as const;

    it.each(RUNS.flatMap(([name, run]) => [MARKED, WRITTEN_IN_SPACE].map((after) => [name, after, run] as const)))(
      "is finished by %s after transaction %i, with one set of items",
      async (_name, after, run) => {
        const { cardId } = await newCard("events", PLANTING);
        await interruptedAfter(after, cardId);
        expect(await namesInSpace()).toEqual(after === MARKED ? [] : ["Planting", "Jana"]);

        await run(cardId);
        await settle(cardId);

        expect(await namesInSpace()).toEqual(["Planting", "Jana"]);
        const items = await writtenItems(spaceId);
        const card = await cardItem(cardId);
        expect(card.properties).toMatchObject({
          status: "confirmed",
          resultItemId: items[0]!.id,
          spaceConfirm: { state: "done", projectId: garden },
        });
        const results = await resultsOf(cardId);
        expect(results.map((result) => [result.itemId, result.spaceId, result.version])).toEqual(
          await Promise.all(items.map(async ({ id }) => [id, spaceId, (await anyItem(spaceId, id)).version])),
        );
        expect(await confirmationsOf(cardId)).toHaveLength(1);
      },
    );

    it("is queued to be settled by a job that names the card alone", async () => {
      const { cardId } = await taskCard();
      await interruptedAfter(MARKED, cardId);

      const { rows } = await admin.query<{ payload: unknown; later: boolean }>(
        `SELECT j.payload, j.run_at > now() AS later FROM graphile_worker._private_jobs j
           JOIN graphile_worker._private_tasks t ON t.id = j.task_id WHERE t.identifier = $1`,
        [CORE_TASK_NAMES.INBOX_SPACE_CONFIRM_SETTLE],
      );

      expect(rows).toEqual([
        {
          payload: expect.objectContaining({ tenantId: owner.tenantId, payload: { proposalId: cardId } }) as unknown,
          later: true,
        },
      ]);
    });

    it("is written once by two requests for the open card at the same time", async () => {
      const { cardId } = await newCard("events", PLANTING);

      const [first, second] = await Promise.all([confirm(cardId), confirm(cardId)]);

      expect(first.status).toBe(200);
      expect(answered(second)).toEqual(answered(first));
      expect(await namesInSpace()).toEqual(["Planting", "Jana"]);
    });

    it("is written once by a request and the job that wait for each other in the space", async () => {
      const { cardId } = await newCard("events", PLANTING);
      await interruptedAfter(MARKED, cardId);
      const { attemptId } = readSpaceConfirmMark(await cardItem(cardId))!;
      const held = await holdTransaction(inSpace, pool, (client) =>
        client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [`inboxSpaceConfirm:${attemptId}`]),
      );
      const settled = settle(cardId);
      const first = await waitForBackendBlockedBy(admin, held.pid);
      const confirmed = confirm(cardId);
      await waitForBackendBlockedBy(admin, held.pid, { excluding: [first] });

      held.release();
      await Promise.all([held.done, settled]);

      expect(await confirmed).toMatchObject({ status: 200, item: { properties: { status: "confirmed" } } });
      expect(await namesInSpace()).toEqual(["Planting", "Jana"]);
      expect(await confirmationsOf(cardId)).toHaveLength(1);
    });

    /** The transactions of the settle job: read the attempt, write the space, store the results. */
    const JOB_READ = 1;
    const JOB_WROTE_SPACE = 2;

    it.each([
      ["the job", JOB_WROTE_SPACE, (cardId: string, on: Pool) => settle(cardId, on)],
      [
        "a request",
        WRITTEN_IN_SPACE,
        (cardId: string, on: Pool) => expect(confirm(cardId, { on })).rejects.toMatchObject({ status: 409 }),
      ],
    ])("is not stored by %s once the card was reopened meanwhile", async (by, wroteSpace, run) => {
      const { cardId } = await taskCard();
      if (by === "the job") await interruptedAfter(MARKED, cardId);
      let reopened: Awaited<ReturnType<typeof written>> | undefined;
      const on = runningAfterCommit(pool, wroteSpace, async () => {
        await reopen(cardId);
        reopened = await written();
      });

      await run(cardId, on);

      expect(reopened).toBeDefined();
      expect(await written()).toEqual(reopened);
      expect((await cardItem(cardId)).properties).toMatchObject({ status: "proposed", spaceConfirm: null });
      expect(await namesInSpace()).toEqual([]);
    });

    it("keeps the results another run stored when the user lost the space meanwhile", async () => {
      const { cardId } = await taskCard();
      await interruptedAfter(MARKED, cardId);
      let stored: ItemRow | undefined;
      const on = runningAfterCommit(pool, JOB_READ, async () => {
        await confirm(cardId);
        await loseSpace();
        stored = await cardItem(cardId);
      });

      await settle(cardId, on);

      expect(stored?.properties).toMatchObject({ status: "confirmed", spaceConfirm: { state: "done" } });
      expect(await cardItem(cardId)).toEqual(stored);
    });

    it("is not repeated after a member trashed what it had created", async () => {
      const { cardId } = await newCard("events", PLANTING);
      await interruptedAfter(WRITTEN_IN_SPACE, cardId);
      const [event] = await writtenItems(spaceId);
      await trashInSpace(event!.id);

      await settle(cardId);

      expect(await namesInSpace()).toEqual(["Jana"]);
      expect((await cardItem(cardId)).properties).toMatchObject({ status: "confirmed", resultItemId: event!.id });
    });

    it.each([
      ["the settle job", (cardId: string) => settle(cardId)],
      [
        "a repeated confirmation",
        (cardId: string) =>
          expect(confirm(cardId)).rejects.toMatchObject({ status: 400, details: { field: "projectId" } }),
      ],
    ])("puts the card back when %s finds the project trashed", async (_name, run) => {
      const { cardId } = await taskCard();
      const before = await cardItem(cardId);
      await interruptedAfter(MARKED, cardId);
      await trashInSpace(garden);

      await run(cardId);

      const after = await cardItem(cardId);
      expect(after.properties).toEqual({ ...before.properties, spaceConfirm: null });
      expect(Number(after.version)).toBeGreaterThan(Number(before.version));
      expect(await namesInSpace()).toEqual([]);
    });

    it("puts the card back when the project got another company meanwhile", async () => {
      const { cardId } = await newCard("events", PLANTING_WITH_COMPANY);
      await interruptedAfter(MARKED, cardId);
      const company = await giveGardenACompany();

      await expect(confirm(cardId)).rejects.toMatchObject({ status: 409, code: "cardinality_violation" });

      expect((await cardItem(cardId)).properties).toMatchObject({ status: "proposed", spaceConfirm: null });
      expect(await companyOfGarden()).toEqual([company]);
      expect(await namesInSpace()).toEqual(["Soil Ltd"]);
    });

    it("answers with the refusal that put the card back, and stores no answer", async () => {
      const { cardId } = await taskCard();
      await interruptedAfter(MARKED, cardId);
      await trashInSpace(garden);

      await expect(confirm(cardId, { key: "late" })).rejects.toMatchObject({ status: 400 });
      const answer = await confirm(cardId, { key: "late", space: { spaceId, projectId: kitchen } });

      expect(answer).toMatchObject({ status: 200, item: { properties: { status: "confirmed" } } });
      expect(await namesInSpace()).toEqual(["Order soil"]);
    });

    const LOSSES = [
      ["the user only edits the space", false, { status: 403, code: "space_owner_required" }],
      ["the user left the space", true, { status: 404 }],
    ] as const;
    it.each(
      LOSSES.flatMap(([loss, leave, refusal]) =>
        [MARKED, WRITTEN_IN_SPACE].flatMap((after) =>
          (["job", "request"] as const).map((by) => [loss, after, by, leave, refusal] as const),
        ),
      ),
    )(
      "puts the card back without entering the space when %s after transaction %i (%s)",
      async (_loss, after, by, leave, refusal) => {
        const { cardId } = await taskCard();
        const before = await cardItem(cardId);
        await interruptedAfter(after, cardId);
        await loseSpace({ leave });
        const spaceBefore = await written([spaceId]);
        const entered = new Set<string>();
        const on = recordingTenants(pool, entered);

        if (by === "job") await settle(cardId, on);
        else await expect(confirm(cardId, { on })).rejects.toMatchObject(refusal);

        expect((await cardItem(cardId)).properties).toEqual({ ...before.properties, spaceConfirm: null });
        expect(entered).toEqual(new Set([owner.tenantId]));
        expect(await written([spaceId])).toEqual(spaceBefore);
        expect(await namesInSpace()).toEqual(after === MARKED ? [] : ["Order soil"]);
      },
    );

    it("is left alone by a job that comes after the card was reopened", async () => {
      const { cardId } = await taskCard();
      await confirm(cardId);
      await reopen(cardId);
      const before = await written();

      await settle(cardId);

      expect(await written()).toEqual(before);
    });
  });

  describe("reopening", () => {
    it("trashes the created items, and a second confirmation creates new ones", async () => {
      const { cardId } = await newCard("events", PLANTING);
      await confirm(cardId);
      const first = await resultsOf(cardId);

      const answer = await reopen(cardId);

      expect(answer).toMatchObject({
        status: 200,
        keptItems: [],
        item: {
          properties: { status: "proposed", results: null, resultItemId: null, resultLabel: null, spaceConfirm: null },
        },
      });
      for (const { itemId } of first) expect(await isLive(itemId)).toBe(false);
      await confirm(cardId, { space: { spaceId, projectId: kitchen } });
      expect(await namesInSpace()).toEqual(["Planting", "Jana"]);
      const second = await resultsOf(cardId);
      expect(second.map((result) => result.itemId)).not.toEqual(first.map((result) => result.itemId));
    });

    it.each([
      ["by the request", (cardId: string) => confirm(cardId), null],
      ["by the settle job after the change", (cardId: string) => settle(cardId), WRITTEN_IN_SPACE],
    ] as const)("is refused after a member changed an item whose result was stored %s", async (_name, store, after) => {
      const { cardId } = await newCard("events", PLANTING);
      if (after !== null) await interruptedAfter(after, cardId);
      else await store(cardId);
      const [event, person] = await writtenItems(spaceId);
      await changeInSpace(person!.id, { phones: "777" });
      if (after !== null) await store(cardId);
      const before = await written();

      await expect(reopen(cardId)).rejects.toMatchObject({
        status: 409,
        code: "version_conflict",
        details: { itemId: person!.id },
      });

      expect(await written()).toEqual(before);
      expect(await isLive(event!.id)).toBe(true);
    });

    it.each([
      [
        "subtask",
        async (taskId: string) => {
          const subtask = await newItem(spaceId, "tasks", "Fetch the car");
          await inSpace(async () =>
            createChokePoint(pool).createRelation({
              relationPropertyId: await propertyId("tasks", "subtasks"),
              callerItemId: taskId,
              targetItemId: subtask,
            }),
          );
          return subtask;
        },
      ],
      [
        "subpage",
        async (taskId: string) => {
          const { pages } = await inSpace(() =>
            withTransaction(pool, (client) =>
              createSubpageWithClient(client, { parent: { itemId: taskId }, title: "Suppliers" }, "user"),
            ),
          );
          return pages[0]!.pageItemId;
        },
      ],
    ])("is refused while a member's own %s hangs under a created task", async (_name, hang) => {
      const { cardId } = await taskCard();
      await confirm(cardId);
      const [task] = await writtenItems(spaceId);
      const memberItem = await hang(task!.id);
      const before = await written();

      await expect(reopen(cardId)).rejects.toMatchObject({
        status: 409,
        code: "version_conflict",
        details: { itemId: task!.id },
      });

      expect(await written()).toEqual(before);
      await trashInSpace(memberItem);
      expect(await reopen(cardId)).toMatchObject({ keptItems: [], item: { properties: { status: "proposed" } } });
    });

    it.each([false, true])(
      "frees the project for the company of the next confirmation (company trashed before: %s)",
      async (trashed) => {
        const { cardId } = await newCard("events", PLANTING_WITH_COMPANY);
        await confirm(cardId);
        const [first] = await companyOfGarden();
        if (trashed) await trashInSpace(first!);

        await reopen(cardId);

        expect(await companyOfGarden()).toEqual([]);
        expect(await isLive(first!)).toBe(false);
        await confirm(cardId);
        const [second, ...others] = await companyOfGarden();
        expect(others).toEqual([]);
        expect(second).not.toBe(first);
        expect(await isLive(second!)).toBe(true);
      },
    );

    it.each([
      ["a personal tenant", () => undefined, () => owner.tenantId],
      ["a space", () => ({ spaceId, projectId: garden }), () => spaceId],
    ])("is not refused by the last contact a job set on the created person in %s", async (_name, space, tenantOf) => {
      const { cardId } = await newCard("events", {
        ...PLANTING,
        operations: PLANTING.operations?.map((step) =>
          step.alias === "event" ? { ...step, properties: { name: "Planting", date: "2020-12-28" } } : step,
        ),
      });
      await confirm(cardId, { space: space() });
      const person = (await writtenItems(tenantOf())).find((item) => item.module === "people");
      if (!person) throw new Error("The card created no person");
      await runInTenant(tenantOf(), () => handlePeopleLastContactRecomputeTask(pool, { personId: person.id }));
      expect((await anyItem(tenantOf(), person.id)).properties.lastContact).toBe("2020-12-28");

      expect(await reopen(cardId)).toMatchObject({ keptItems: [], item: { properties: { status: "proposed" } } });

      expect((await anyItem(tenantOf(), person.id)).deletedAt).not.toBeNull();
    });

    it("counts an item a member trashed as undone", async () => {
      const { cardId } = await newCard("events", PLANTING);
      await confirm(cardId);
      const [event] = await writtenItems(spaceId);
      await trashInSpace(event!.id);

      expect(await reopen(cardId)).toMatchObject({ keptItems: [], item: { properties: { status: "proposed" } } });
      expect(await namesInSpace()).toEqual([]);
    });

    it("is finished by a repeat when the request died after the space was undone", async () => {
      const { cardId } = await taskCard();
      await confirm(cardId);
      // The ordinary reopen is rolled back, so the card's read commits first and the space's undo second.
      await expect(reopen(cardId, { on: losingAnswerOfCommit(pool, 2) })).rejects.toThrow("The connection was lost");
      expect(await namesInSpace()).toEqual([]);
      expect((await cardItem(cardId)).properties.status).toBe("confirmed");

      expect(await reopen(cardId)).toMatchObject({ keptItems: [], item: { properties: { status: "proposed" } } });
    });

    it.each([false, true])("leaves and names the items of a space the user lost (left: %s)", async (leave) => {
      const { cardId } = await newCard("events", PLANTING);
      await confirm(cardId);
      const results = await resultsOf(cardId);
      await loseSpace({ leave });
      const spaceBefore = await written([spaceId]);

      const answer = await reopen(cardId);

      expect(answer).toMatchObject({
        item: { properties: { status: "proposed", results: null, spaceConfirm: null } },
        keptItems: results.map(({ itemId, databaseKey, label }) => ({
          itemId,
          databaseKey,
          label,
          reason: "spaceNotOwned",
        })),
      });
      expect(await written([spaceId])).toEqual(spaceBefore);
    });

    it.each([MARKED, WRITTEN_IN_SPACE])("finishes an attempt that died after transaction %i first", async (after) => {
      const { cardId } = await taskCard();
      await interruptedAfter(after, cardId);

      const answer = await reopen(cardId);

      expect(answer).toMatchObject({ keptItems: [], item: { properties: { status: "proposed", spaceConfirm: null } } });
      expect(await namesInSpace()).toEqual([]);
      const { rows } = await admin.query<{ id: string }>(
        "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'name' = $2",
        [spaceId, "Order soil"],
      );
      expect(rows).toHaveLength(1);
    });

    it("opens the card of an attempt whose space was lost", async () => {
      const { cardId } = await taskCard();
      await interruptedAfter(WRITTEN_IN_SPACE, cardId);
      await loseSpace();

      expect(await reopen(cardId)).toMatchObject({ keptItems: [], item: { properties: { status: "proposed" } } });
      expect(await namesInSpace()).toEqual(["Order soil"]);
    });

    it("refuses another version of the card and changes nothing", async () => {
      const { cardId } = await taskCard();
      await confirm(cardId);
      const before = await written();

      await expect(reopen(cardId, { body: { ifVersion: "999" } })).rejects.toMatchObject({ status: 409 });

      expect(await written()).toEqual(before);
    });

    it("answers a late repeat of the first confirmation and of the reopen what they answered first", async () => {
      const { cardId } = await taskCard();
      const confirmed = await confirm(cardId, { key: "confirm" });
      const reopened = await reopen(cardId, { key: "reopen" });
      const open = await written();
      expect(await confirm(cardId, { key: "confirm" })).toEqual(confirmed);
      expect(await written()).toEqual(open);
      await confirm(cardId, { key: "confirm-again" });
      const before = await written();

      expect(await confirm(cardId, { key: "confirm" })).toEqual(confirmed);
      expect(await reopen(cardId, { key: "reopen" })).toEqual(reopened);

      expect(await written()).toEqual(before);
      expect(await namesInSpace()).toEqual(["Order soil"]);
    });

    it("refuses a used key for another destination", async () => {
      const { cardId } = await taskCard();
      await confirm(cardId, { key: "confirm" });

      await expect(confirm(cardId, { key: "confirm", space: { spaceId, projectId: kitchen } })).rejects.toMatchObject({
        status: 400,
        details: { field: "Idempotency-Key" },
      });
    });
  });

  describe("the readers of a confirmed card", () => {
    it("give the Journal the item in its space to open", async () => {
      const { cardId, sourceId } = await taskCard();
      const openTarget = async (): Promise<unknown> => {
        const { rows } = await admin.query<{ day: string }>(
          `SELECT day.id AS day FROM items day JOIN databases d ON d.id = day.database_id AND d.owner_module_id = 'journal'
             JOIN item_relations r ON r.item_a = $1 AND r.item_b = day.id`,
          [sourceId],
        );
        await asOwner(() => recomputeJournalInboxDay(pool, rows[0]!.day));
        const day = await anyItem(owner.tenantId, rows[0]!.day);
        const entries = z
          .array(z.object({ id: z.string(), openTarget: z.unknown() }))
          .parse(day.computed[JOURNAL_INBOX_COMPUTED_KEY]);
        return entries.find((entry) => entry.id === sourceId)!.openTarget;
      };

      await confirm(cardId);
      expect(await openTarget()).toMatchObject({ databaseKey: "tasks", spaceId });

      await reopen(cardId);
      await confirm(cardId, { space: undefined });
      expect(await openTarget()).toMatchObject({ databaseKey: "tasks" });
    });

    it("give nothing to open in a space the person has left, on a read of the day and after its recompute", async () => {
      const { cardId, sourceId } = await taskCard();
      await confirm(cardId);
      const { rows } = await admin.query<{ day: string }>(
        `SELECT day.id AS day FROM items day JOIN databases d ON d.id = day.database_id AND d.owner_module_id = 'journal'
           JOIN item_relations r ON r.item_a = $1 AND r.item_b = day.id`,
        [sourceId],
      );
      const day = rows[0]!.day;
      await asOwner(() => setAppModulesForTest(pool, allAppModules(true)));
      const entries = z.array(z.object({ id: z.string(), openTarget: z.unknown() }));
      const readByPerson = async (): Promise<unknown> => {
        const item = await asOwner(async () =>
          createChokePoint(pool).getItem(await databaseId("journal"), day, undefined, PERSON_READER),
        );
        return entries.parse(item?.computed[JOURNAL_INBOX_COMPUTED_KEY]).find((e) => e.id === sourceId)!.openTarget;
      };
      await asOwner(() => recomputeJournalInboxDay(pool, day));
      expect(await readByPerson()).toMatchObject({ spaceId });

      await loseSpace({ leave: true });
      expect(await readByPerson()).toBeNull();

      await asOwner(() => recomputeJournalInboxDay(pool, day));
      const stored = (await anyItem(owner.tenantId, day)).computed[JOURNAL_INBOX_COMPUTED_KEY];
      expect(entries.parse(stored).find((e) => e.id === sourceId)!.openTarget).toBeNull();
    });

    it("tell the card's thread that its items are in a space, without naming them", async () => {
      const { cardId, sourceId } = await taskCard();
      await confirm(cardId);
      const [result] = await resultsOf(cardId);

      const context = await inPersonal((client) => loadInboxCardThreadContext(client, sourceId));

      expect(context).toMatchObject({ card: "confirmed", createdItems: [], inSpace: true });
      const prompt = renderInboxCardThreadContext(context!);
      expect(prompt).not.toContain(result!.itemId);
      expect(prompt).toContain("shared project");
      expect(prompt).not.toMatch(/\bspace\b/i);
      expect(prompt).not.toContain("ordinary items");
    });
  });

  describe("the source item", () => {
    const edit = (sourceId: string) =>
      asOwner(() =>
        createEditInboxItemRouteHandler(pool)({
          params: { id: sourceId },
          body: { text: "Changed" },
          identity: { user: { id: owner.userId } },
        }),
      );
    const remove = (sourceId: string) =>
      asOwner(() =>
        createDeleteInboxItemRouteHandler(pool)({
          params: { id: sourceId },
          body: undefined,
          identity: { user: { id: owner.userId } },
        }),
      );
    const IN_SPACE = { status: 409, code: "inbox_card_in_space" };

    it("cannot be edited before the card is reopened", async () => {
      const { cardId, sourceId } = await taskCard();
      await confirm(cardId);
      const before = await written();

      await expect(edit(sourceId)).rejects.toMatchObject(IN_SPACE);
      expect(await written()).toEqual(before);

      await reopen(cardId);
      expect(await edit(sourceId)).toMatchObject({ status: 200 });
      expect((await cardItem(cardId)).properties.status).toBe("computing");
    });

    it("can be deleted without touching the space, also by a later reopen of its card", async () => {
      const { cardId, sourceId } = await taskCard();
      await confirm(cardId);
      const spaceBefore = await written([spaceId]);

      await remove(sourceId);

      expect((await cardItem(cardId)).properties).toMatchObject({
        status: "rejected",
        results: null,
        resultItemId: null,
        resultLabel: null,
        spaceConfirm: null,
      });
      expect(await reopen(cardId)).toMatchObject({ keptItems: [], item: { properties: { status: "invalid" } } });
      expect(await written([spaceId])).toEqual(spaceBefore);
      expect(await namesInSpace()).toEqual(["Order soil"]);
    });

    it("can be neither edited nor deleted while an attempt is not finished", async () => {
      const { cardId, sourceId } = await taskCard();
      await interruptedAfter(MARKED, cardId);
      const before = await written();

      await expect(edit(sourceId)).rejects.toMatchObject(IN_SPACE);
      await expect(remove(sourceId)).rejects.toMatchObject(IN_SPACE);

      expect(await written()).toEqual(before);
    });
  });
});

/** A space of another user. */
async function foreignSpace(): Promise<string> {
  const stranger = await newMember();
  return createSpace(pool, { ownerUserId: stranger.userId, name: "Theirs" });
}
