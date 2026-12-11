import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import type { AppModuleKey } from "../appModules/appModuleCatalog.js";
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
import type { ApprovalDescription } from "../mcp/approvalRequestsStore.js";
import { approvalNotificationBody } from "../notifications/approvalNotificationBody.js";
import { approvalNotificationLinkHref } from "../notifications/approvalNotificationLink.js";
import { writeNotification } from "../notifications/notify.js";
import { INBOX_MODULE_ID, PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { AppModuleLeakData, AppModuleLeakWorld } from "./appModuleLeakFixtures.js";

// The three channels that tell of an app module's data without reading its databases: the origin of an item a card
// created, the Inbox entries of a Journal day, and the approval requests of a run. Written through the production
// stores on top of what `seedAppModuleLeakData` wrote, while the app module is on.

/** One Journal day per app module, so a day holds only the entries of its own app module. */
const JOURNAL_DAY_OF: Record<AppModuleKey, string> = {
  books: "2026-12-01",
  movies: "2026-12-02",
  recipes: "2026-12-03",
};

const RESTORABLE_DAYS = 30;

/** The system keys of the cards written below: the ones a card holds that the model or the person never sets. */
const CARD_SYSTEM_KEYS = ["kind", "status", "proposal", "referencedItemIds", "results"];

export type ApprovalRequestKey =
  "item" | "satellite" | "database" | "relation" | "property" | "view" | "thread" | "open";

export interface LeakApprovalRequest {
  id: string;
  /** The `approval_pending` notification written for it, as the gateway writes one. */
  notificationId: string;
}

export interface AppModuleLeakChannels {
  /**
   * One capture that created the app module's item, its Files item and its holder (a Person that stays visible): the
   * origin of each names the others as its siblings.
   */
  origin: { proposalId: string; inboxItemId: string; sourceText: string; visibleItemId: string };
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
   * a chat thread (`thread`), and one that does not (`open`).
   */
  approvals: Record<ApprovalRequestKey, LeakApprovalRequest>;
}

async function journalDayItemIdOf(client: PoolClient, inboxDatabaseId: string, inboxItemId: string): Promise<string> {
  const property = await propertiesStore.getPropertyByKey(client, inboxDatabaseId, "journalDay");
  const definition = property ? await relationsStore.getRelationDefinitionByPropertyId(client, property.id) : null;
  const edge = definition ? (await relationsStore.listRelationsForItem(client, definition.id, inboxItemId))[0] : null;
  if (!edge) throw new Error(`The Inbox item ${inboxItemId} is on no Journal day`);
  return relationsStore.otherSide(edge, inboxItemId);
}

/**
 * Writes the origin rows, the Journal day and the approval requests of one app module's data (see
 * `AppModuleLeakChannels`) and appends the ids a surface must not show to `data.secrets`: the requests and their
 * notifications. The titles and ids of the app module's own item are in `secrets` already, and are what the origin, the
 * Journal entries and the descriptions of the requests name.
 */
export async function seedAppModuleLeakChannels(
  world: AppModuleLeakWorld,
  data: AppModuleLeakData,
): Promise<AppModuleLeakChannels> {
  const { pool, tenantId } = world;
  const key = data.appModule;
  const suffix = randomUUID().slice(0, 8);
  const period = JOURNAL_DAY_OF[key];
  const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(tenantId, fn);

  const origin = await inTenant(() =>
    withTransaction(pool, async (client) => {
      const inbox = await getDatabaseByModuleId(client, INBOX_MODULE_ID);
      if (!inbox) throw new Error("The Inbox database was not seeded");
      const sourceText = `Leak ${key} capture ${suffix}`;
      const source = await createInboxItemWithClient(client, {
        inboxDatabaseId: inbox.id,
        date: period,
        time: "08:00",
        text: sourceText,
      });
      const proposalId = randomUUID();
      // The store the confirm writes through. The items already exist, which no confirm can name, so the rows are
      // written as it writes them for the items it creates.
      await insertItemOrigins(client, [data.item.id, data.filesItem.id, data.holder.id], {
        proposalId,
        inboxItemId: source.id,
        sourceTranscriptId: null,
        capturedAt: new Date(`${period}T08:00:00Z`).toISOString(),
        captureTimeBasis: "inboxCapture",
        captureChannel: "inbox",
      });
      return { proposalId, inboxItemId: source.id, sourceText, visibleItemId: data.holder.id };
    }),
  );

  const journal = await inTenant(() =>
    withTransaction(pool, async (client) => {
      const inbox = await getDatabaseByModuleId(client, INBOX_MODULE_ID);
      const cards = await getDatabaseByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
      const people = await getDatabaseByModuleId(client, PEOPLE_MODULE_ID);
      if (!inbox || !cards || !people) throw new Error("The Inbox pipeline was not seeded");
      const envelopeOf = (target: { databaseId: string; databaseKey: string }, itemId: string): ProposalEnvelope =>
        proposalEnvelopeSchema.parse({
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
      const resultsOf = (databaseKey: string, itemId: string, label: string) => [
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
        const card = await createItemWithClient(
          client,
          {
            databaseId: cards.id,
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
        await linkSourceInboxRelation(client, { processingProposalsDatabaseId: cards.id }, card.id, source.id);
        return source.id;
      };
      const closedTarget = { databaseId: data.database.id, databaseKey: key };
      const openTarget = { databaseId: people.id, databaseKey: PEOPLE_MODULE_ID };
      const personName = String(world.person.properties.name);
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
      return {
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
              fromItemName: String(world.person.properties.name),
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
        property: await request(
          "property.delete",
          { propertyId: data.backProperty.id },
          { kind: "property_delete", resourceId: data.backProperty.id },
          {
            key: "approval.propertyDelete",
            params: {
              propertyName: data.backProperty.name,
              databaseKey: key,
              databaseName: data.database.name,
              affectedCount: 1,
            },
          },
        ),
        view: await request(
          "view.delete",
          { viewId: data.view.id },
          { kind: "view_delete", resourceId: data.view.id },
          { key: "approval.viewDelete", params: { viewName: data.view.name, databaseName: data.database.name } },
        ),
        thread: await itemDelete(data.item.id, data.title, key, world.agent.chatRunId),
        open: await itemDelete(world.person.id, String(world.person.properties.name), PEOPLE_MODULE_ID),
      };
    }),
  );

  for (const [name, { id, notificationId }] of Object.entries(approvals)) {
    if (name !== "open") data.secrets.push(id, notificationId);
  }
  return { origin, journal: { ...journal, period }, approvals };
}
