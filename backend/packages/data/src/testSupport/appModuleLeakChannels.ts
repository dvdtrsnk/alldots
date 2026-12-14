import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import { APP_MODULES_WITH_DATABASES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import * as propertiesStore from "../chokePoint/propertiesStore.js";
import * as relationsStore from "../chokePoint/relationsStore.js";
import { withTransaction } from "../db/pool.js";
import { linkSourceInboxRelation } from "../inbox/inboxCardSourceLink.js";
import { createInboxItemWithClient } from "../inbox/inboxStore.js";
import { insertItemOrigins } from "../inbox/itemOriginsStore.js";
import { recomputeJournalInboxDay } from "../inbox/journalInboxCompute.js";
import { proposalEnvelopeSchema, type ProposalEnvelope } from "../inbox/proposalEnvelope.js";
import { referencedItemIdsOf } from "../inbox/proposalReferences.js";
import { createPendingApprovalRequestAndPublish } from "../mcp/approvalRequestRealtime.js";
import { decideApprovalRequest, type ApprovalDescription } from "../mcp/approvalRequestsStore.js";
import { createModuleToolApprovalRequest } from "../mcp/moduleToolApprovalRequest.js";
import { approvalNotificationBody } from "../notifications/approvalNotificationBody.js";
import { approvalNotificationLinkHref } from "../notifications/approvalNotificationLink.js";
import { resolveNotificationsBySource } from "../notifications/notificationsStore.js";
import { writeNotification } from "../notifications/notify.js";
import { INBOX_MODULE_ID, PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { createSempChatThread } from "../sempThreads/sempThreadsStore.js";
import type { AppModuleLeakData, AppModuleLeakWorld } from "./appModuleLeakFixtures.js";

// The three channels that tell of an app module's data without reading its databases: the origin of an item a card
// created, the Inbox entries of a Journal day, and the approval requests of a run. Written through the production
// stores on top of what `seedAppModuleLeakData` wrote, while the app module is on.

/** One Journal day per app module that owns a database, so a day holds only the entries of its own app module. */
function journalDayOf(key: AppModuleKey): string {
  const index = APP_MODULES_WITH_DATABASES.findIndex((appModule) => appModule.key === key);
  if (index < 0) throw new Error(`${key} owns no database, so it has no Journal day`);
  return `2026-12-${String(index + 1).padStart(2, "0")}`;
}

const RESTORABLE_DAYS = 30;

/** The system keys of the cards written below: the ones a card holds that the model or the person never sets. */
const CARD_SYSTEM_KEYS = ["kind", "status", "proposal", "referencedItemIds", "results"];

export type ApprovalRequestKey =
  | "item"
  | "satellite"
  | "database"
  | "relation"
  | "property"
  | "relationProperty"
  | "view"
  | "thread"
  | "mcp"
  | "heartbeatProject"
  | "heartbeatRule"
  | "heartbeatOf"
  | "open";

export interface LeakApprovalRequest {
  id: string;
  /** The `approval_pending` notification written for it, as the gateway writes one. */
  notificationId: string;
}

export interface AppModuleLeakChannels {
  /**
   * Two captures. The first created the app module's item, its Files item and its holder (a Person that stays
   * visible), through a card that targets a Person: the origin of each names the others as its siblings. The second
   * created `closedCardHolder`, a Person, through a card that writes to the app module's item, so every Inbox read of
   * that card answers as for a card that does not exist.
   */
  origin: {
    proposalId: string;
    inboxItemId: string;
    sourceText: string;
    visibleItemId: string;
    closedCard: { proposalId: string; visibleItemId: string };
  };
  /**
   * The Journal day of the app module, with an Inbox item for each kind of card: one that targets the app module's
   * item and one that targets a Person, each proposed (a `proposalSummary`) and confirmed (an `openTarget`).
   */
  journal: {
    period: string;
    dayItemId: string;
    closedProposedEntryId: string;
    closedConfirmedEntryId: string;
    openProposedEntryId: string;
    openConfirmedEntryId: string;
  };
  /**
   * The pending approval requests of the agent's runs: those that name what the app module hides, one of them asked in
   * a chat thread of its own (`thread`), one by an MCP client's run (`mcp`, which the Inbox lists as a card), three by
   * the heartbeat write tools (a project, a rule and a heartbeat of the app module), and one that does not (`open`).
   * The request to create a heartbeat in the system project is, for an app module that has none, the one to create a
   * heartbeat in the agent's project whose rule watches the live inline database below the item.
   */
  approvals: Record<ApprovalRequestKey, LeakApprovalRequest>;
  /**
   * Requests that were approved, whose operation then deleted what they name (a property and a view of the app
   * module's database), so the property and the view are gone. Their notifications are resolved.
   */
  decided: { property: LeakApprovalRequest; view: LeakApprovalRequest };
  /**
   * The runs that hold exactly the request of that key: `mcp`, the chat run of `thread`, and the chat run `tools` that
   * asked the three heartbeat requests. A run that holds only requests of the app module is waiting for a decision.
   */
  runs: { mcp: string; thread: string; tools: string };
}

async function journalDayItemIdOf(client: PoolClient, inboxDatabaseId: string, inboxItemId: string): Promise<string> {
  const property = await propertiesStore.getPropertyByKey(client, inboxDatabaseId, "journalDay");
  const definition = property ? await relationsStore.getRelationDefinitionByPropertyId(client, property.id) : null;
  const edge = definition ? (await relationsStore.listRelationsForItem(client, definition.id, inboxItemId))[0] : null;
  if (!edge) throw new Error(`The Inbox item ${inboxItemId} is on no Journal day`);
  return relationsStore.otherSide(edge, inboxItemId);
}

/** The envelope of a card that updates `itemId` of the database `target`. */
function envelopeOf(target: { databaseId: string; databaseKey: string }, itemId: string): ProposalEnvelope {
  return proposalEnvelopeSchema.parse({
    entityKind: "database",
    target: target.databaseId,
    properties: {},
    operations: [
      {
        ref: "main",
        op: "update",
        itemId,
        databaseKey: target.databaseKey,
        role: "primary",
        properties: {},
      },
    ],
  });
}

/** What a confirmed card reports it created. */
function resultsOf(databaseKey: string, itemId: string, label: string) {
  return [
    {
      ref: "main",
      itemId,
      databaseKey,
      label,
      role: "primary",
      date: null,
      linkLabels: [],
      followUp: null,
      updatedAt: new Date().toISOString(),
      version: "1",
      blockIds: [],
    },
  ];
}

/** A card written as the Inbox writes one, with the `referencedItemIds` of its envelope. */
function createCard(
  client: PoolClient,
  cardsDatabaseId: string,
  status: "proposed" | "confirmed",
  proposal: ProposalEnvelope,
  results?: unknown,
) {
  return createItemWithClient(
    client,
    {
      databaseId: cardsDatabaseId,
      properties: {
        kind: "inbox",
        status,
        proposal,
        referencedItemIds: referencedItemIdsOf(proposal),
        ...(results === undefined ? {} : { results }),
      },
    },
    { allowedSystemKeys: CARD_SYSTEM_KEYS },
  );
}

/**
 * Writes the origin rows, the Journal day and the approval requests of one app module's data (see
 * `AppModuleLeakChannels`) and appends the ids a surface must not show to `data.secrets`: the closed card, the requests
 * and their notifications, and the names of what the requests name. The titles and ids of the app module's own item are
 * in `secrets` already, and are what the origin, the Journal entries and the descriptions of the requests name.
 */
export async function seedAppModuleLeakChannels(
  world: AppModuleLeakWorld,
  data: AppModuleLeakData,
): Promise<AppModuleLeakChannels> {
  const { pool, tenantId } = world;
  const key = data.appModule;
  const suffix = randomUUID().slice(0, 8);
  const period = journalDayOf(key);
  const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(tenantId, fn);
  const closedTarget = { databaseId: data.database.id, databaseKey: key };
  const personName = String(world.person.properties.name);
  const closedCardHolder = await inTenant(() =>
    world.chokePoint.createItem({
      databaseId: world.people.id,
      properties: { name: `Leak person of a closed card ${suffix}` },
    }),
  );

  const origin = await inTenant(() =>
    withTransaction(pool, async (client) => {
      const inbox = await getDatabaseByModuleId(client, INBOX_MODULE_ID);
      const cards = await getDatabaseByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
      const people = await getDatabaseByModuleId(client, PEOPLE_MODULE_ID);
      if (!inbox || !cards || !people) throw new Error("The Inbox pipeline was not seeded");
      const sourceText = `Leak ${key} capture ${suffix}`;
      const source = await createInboxItemWithClient(client, {
        inboxDatabaseId: inbox.id,
        date: period,
        time: "08:00",
        text: sourceText,
      });
      const capture = {
        inboxItemId: source.id,
        sourceTranscriptId: null,
        capturedAt: new Date(`${period}T08:00:00Z`).toISOString(),
        captureTimeBasis: "inboxCapture",
        captureChannel: "inbox",
      } as const;
      // The cards the confirm wrote: one that targets a Person, and one that writes to the app module's item.
      const openCard = await createCard(
        client,
        cards.id,
        "confirmed",
        envelopeOf({ databaseId: people.id, databaseKey: PEOPLE_MODULE_ID }, world.person.id),
        resultsOf(PEOPLE_MODULE_ID, world.person.id, personName),
      );
      const closedCard = await createCard(
        client,
        cards.id,
        "confirmed",
        envelopeOf(closedTarget, data.item.id),
        resultsOf(key, data.item.id, data.title),
      );
      // The store the confirm writes through. The items already exist, which no confirm can name, so the rows are
      // written as it writes them for the items it creates.
      await insertItemOrigins(client, [data.item.id, data.filesItem.id, data.holder.id], {
        proposalId: openCard.id,
        ...capture,
      });
      await insertItemOrigins(client, [closedCardHolder.id], { proposalId: closedCard.id, ...capture });
      return {
        proposalId: openCard.id,
        inboxItemId: source.id,
        sourceText,
        visibleItemId: data.holder.id,
        closedCard: { proposalId: closedCard.id, visibleItemId: closedCardHolder.id },
      };
    }),
  );
  data.secrets.push(origin.closedCard.proposalId);

  const journal = await inTenant(() =>
    withTransaction(pool, async (client) => {
      const inbox = await getDatabaseByModuleId(client, INBOX_MODULE_ID);
      const cards = await getDatabaseByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
      const people = await getDatabaseByModuleId(client, PEOPLE_MODULE_ID);
      if (!inbox || !cards || !people) throw new Error("The Inbox pipeline was not seeded");
      const entry = async (
        status: "proposed" | "confirmed",
        time: string,
        proposal: ProposalEnvelope,
        results?: unknown,
      ) => {
        const source = await createInboxItemWithClient(client, {
          inboxDatabaseId: inbox.id,
          date: period,
          time,
          text: `Leak ${key} ${status} entry ${suffix}`,
        });
        const card = await createCard(client, cards.id, status, proposal, results);
        await linkSourceInboxRelation(client, { processingProposalsDatabaseId: cards.id }, card.id, source.id);
        return source.id;
      };
      const openTarget = { databaseId: people.id, databaseKey: PEOPLE_MODULE_ID };
      const closedProposedEntryId = await entry("proposed", "09:00", envelopeOf(closedTarget, data.item.id));
      const closedConfirmedEntryId = await entry(
        "confirmed",
        "09:10",
        envelopeOf(closedTarget, data.item.id),
        resultsOf(key, data.item.id, data.title),
      );
      const openProposedEntryId = await entry("proposed", "09:20", envelopeOf(openTarget, world.person.id));
      const openConfirmedEntryId = await entry(
        "confirmed",
        "09:30",
        envelopeOf(openTarget, world.person.id),
        resultsOf(PEOPLE_MODULE_ID, world.person.id, personName),
      );
      return {
        dayItemId: await journalDayItemIdOf(client, inbox.id, closedProposedEntryId),
        closedProposedEntryId,
        closedConfirmedEntryId,
        openProposedEntryId,
        openConfirmedEntryId,
      };
    }),
  );
  await inTenant(() => recomputeJournalInboxDay(pool, journal.dayItemId));

  // What the requests name that the app module's own data does not already hold: a property and a view that the
  // approved operations of the decided requests delete, and the runs that ask.
  const doomed = await inTenant(async () => ({
    property: await world.chokePoint.createProperty({
      databaseId: data.database.id,
      key: `gone_${suffix}`,
      name: `Gone property ${key} ${suffix}`,
      type: "text",
    }),
    view: await world.chokePoint.createView({
      databaseId: data.database.id,
      type: "table",
      name: `Gone view ${key} ${suffix}`,
    }),
  }));
  const runs = await inTenant(() =>
    withTransaction(pool, async (client) => {
      const chat = async (task: string) =>
        createAgentRun(client, {
          triggeredBy: "user",
          task,
          projectItemId: world.agent.projectItemId,
          threadId: await createSempChatThread(client),
        });
      return {
        mcp: (
          await createAgentRun(client, {
            triggeredBy: "mcp",
            task: "look around",
            projectItemId: world.agent.projectItemId,
          })
        ).id,
        thread: (await chat("look around")).id,
        tools: (await chat("change the automations")).id,
      };
    }),
  );
  const notificationOf = async (requestId: string): Promise<string> => {
    const { rows } = await world.adminPool.query<{ id: string }>(
      "SELECT id FROM notifications WHERE source_table = 'approval_requests' AND source_id = $1",
      [requestId],
    );
    const [notification] = rows;
    if (notification === undefined || rows.length > 1) {
      throw new Error(`Expected one notification of the request ${requestId}, found ${rows.length}`);
    }
    return notification.id;
  };
  const heartbeatName = `Leak ${key} request ${suffix}`;
  const askHeartbeatTool = async (toolName: string, args: Record<string, unknown>): Promise<LeakApprovalRequest> => {
    const created = await inTenant(() =>
      createModuleToolApprovalRequest(pool, {
        agentRunId: runs.tools,
        toolName,
        riskClass: "write",
        args,
        snapshotSha256: null,
        toolCallId: null,
      }),
    );
    return { id: created.id, notificationId: await notificationOf(created.id) };
  };
  const heartbeatTask = "Look at what changed";
  const inlineDatabase = data.liveInlineDatabases.find(({ host }) => host === "item");
  if (!inlineDatabase) throw new Error("The live inline database below the item was not seeded");
  const heartbeatProject = await askHeartbeatTool(
    "heartbeat.create",
    data.system
      ? {
          projectItemId: data.system.project.id,
          name: heartbeatName,
          rule: { kind: "dailyTime", at: "11:00" },
          task: heartbeatTask,
        }
      : {
          projectItemId: world.agent.projectItemId,
          name: heartbeatName,
          rule: { kind: "onItemEvent", databaseId: inlineDatabase.database.id, event: "update" },
          task: heartbeatTask,
        },
  );
  // A rule that fires on the items of the app module's database, asked for in a project that stays visible.
  const heartbeatRule = await askHeartbeatTool("heartbeat.create", {
    projectItemId: world.agent.projectItemId,
    name: `${heartbeatName} rule`,
    rule: { kind: "onItemEvent", databaseId: data.database.id, event: "update" },
    task: heartbeatTask,
  });
  // A heartbeat of the app module: the one of its system project, else the one that watches its database.
  const heartbeatOf = await askHeartbeatTool("heartbeat.setEnabled", {
    heartbeatId: data.system?.heartbeatId ?? data.watchingHeartbeatId,
    enabled: false,
  });

  const approvals = await inTenant(() =>
    withTransaction(pool, async (client) => {
      const request = async (
        operationName: string,
        canonicalInput: Record<string, string>,
        snapshot: { kind: string; resourceId: string },
        description: ApprovalDescription,
        runId = world.agent.runId,
      ): Promise<LeakApprovalRequest> => {
        const run = { runId, agentProjectItemId: world.agent.projectItemId, userId: world.userId };
        const resourceSnapshot = { ...snapshot, sha256: randomUUID().replaceAll("-", "").repeat(2) };
        const created = await createPendingApprovalRequestAndPublish(client, {
          agentRunId: run.runId,
          toolName: operationName,
          riskClass: "destructive",
          payload: { operationName, canonicalInput, actor: run, resourceSnapshot },
          resourceSnapshot,
          description,
        });
        const notificationId = await writeNotification(client, {
          userId: world.userId,
          kind: "approval_pending",
          ...approvalNotificationBody(created),
          linkHref: approvalNotificationLinkHref("chat", created.id),
          sourceTable: "approval_requests",
          sourceId: created.id,
          transitionInstance: created.id,
        });
        return { id: created.id, notificationId };
      };
      const itemDelete = (itemId: string, itemName: string, databaseKey: string | null, runId?: string) =>
        request(
          "item.delete",
          { itemId },
          { kind: "item_delete", resourceId: itemId },
          {
            key: "approval.itemDelete",
            params: {
              itemName,
              databaseKey,
              databaseName: databaseKey,
              linkedCount: 0,
              restorableDays: RESTORABLE_DAYS,
            },
          },
          runId,
        );
      const propertyDelete = (
        property: { id: string; name: string | null },
        databaseName: string,
        databaseKey: string,
      ) =>
        request(
          "property.delete",
          { propertyId: property.id },
          { kind: "property_delete", resourceId: property.id },
          {
            key: "approval.propertyDelete",
            params: { propertyName: property.name, databaseKey, databaseName, affectedCount: 1 },
          },
        );
      const viewDelete = (view: { id: string; name: string | null }) =>
        request(
          "view.delete",
          { viewId: view.id },
          { kind: "view_delete", resourceId: view.id },
          { key: "approval.viewDelete", params: { viewName: view.name, databaseName: data.database.name } },
        );
      // The decided requests are decided here, as the decision does it (the notification is resolved with it), and what
      // they name is deleted below, as the approved operation does.
      const decide = async ({ id, notificationId }: LeakApprovalRequest): Promise<LeakApprovalRequest> => {
        if ((await decideApprovalRequest(client, id, "approved", world.userId))?.id !== id) {
          throw new Error(`The request ${id} was not decided`);
        }
        await resolveNotificationsBySource(client, { sourceTable: "approval_requests", sourceId: id });
        return { id, notificationId };
      };
      const decided = {
        property: await decide(await propertyDelete(doomed.property, data.database.name ?? key, key)),
        view: await decide(await viewDelete(doomed.view)),
      };
      const pending = {
        item: await itemDelete(data.item.id, data.title, key),
        satellite: await itemDelete(data.filesItem.id, data.filesTitle, "files"),
        // The caller is a Person that stays visible; the request names the app module's item only as its target.
        relation: await request(
          "relation.put",
          {
            relationPropertyId: data.relationProperty.id,
            callerItemId: world.person.id,
            targetItemId: data.item.id,
          },
          { kind: "relation_put", resourceId: world.person.id },
          {
            key: "approval.relationPut",
            params: {
              fromItemName: personName,
              fromDatabaseKey: PEOPLE_MODULE_ID,
              toItemName: data.title,
              toDatabaseKey: key,
            },
          },
        ),
        database: await request(
          "database.archive",
          { databaseId: data.database.id },
          { kind: "database_archive", resourceId: data.database.id },
          { key: "approval.databaseArchive", params: { databaseName: data.database.name, affectedCount: 1 } },
        ),
        property: await propertyDelete(data.backProperty, data.database.name ?? key, key),
        // A property of People, which stays open: it is hidden because it points into the app module's database.
        relationProperty: await propertyDelete(data.relationProperty, "People", PEOPLE_MODULE_ID),
        view: await viewDelete(data.view),
        thread: await itemDelete(data.item.id, data.title, key, runs.thread),
        mcp: await itemDelete(data.item.id, data.title, key, runs.mcp),
        open: await itemDelete(world.person.id, personName, PEOPLE_MODULE_ID),
      };
      return { pending, decided };
    }),
  );
  await inTenant(async () => {
    await world.chokePoint.deleteProperty(doomed.property.id);
    await world.chokePoint.deleteView({ id: doomed.view.id, actor: { type: "user" } });
  });

  const { pending, decided } = approvals;
  const requests = { ...pending, heartbeatProject, heartbeatRule, heartbeatOf };
  for (const [name, { id, notificationId }] of Object.entries(requests)) {
    if (name !== "open") data.secrets.push(id, notificationId);
  }
  data.secrets.push(
    decided.property.id,
    decided.property.notificationId,
    decided.view.id,
    decided.view.notificationId,
    heartbeatName,
    `${heartbeatName} rule`,
  );
  return { origin, journal: { ...journal, period }, approvals: requests, decided, runs };
}
