// The step of a move between two spaces that writes into the one the item comes to, with the inserts a share writes a
// space with and those the way back writes rows as they are with.
import type { PreparedPage } from "./transferPagesStore.js";
import type { PoolClient } from "pg";
import { z } from "zod";
import { enqueueRemindersResync } from "../calendar/remindersResync.js";
import { ensurePagesDatabase, PAGES_MODULE_ID } from "../docs/pagesDatabase.js";
import { EMAILS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { publishSyncReset } from "../sync/syncChangeLog.js";
import { assignMovedTasks } from "./assignMovedTasks.js";
import { insertEventsBetween, type BookedEvents, type TakenEventsBetween } from "./betweenEvents.js";
import {
  adoptBlobs,
  restorePreparations,
  rewriteBlobReferences,
  type BlobReference,
  type SourceBlob,
} from "./blobReferences.js";
import { attachToProject, type ItemSet } from "./itemSet.js";
import type { TransferHalf } from "./moveBetweenOwnTenants.js";
import { insertRows } from "./movedRows.js";
import { prune, settleFollowers } from "./moveItemOut.js";
import { insertMovedAgent } from "./parts/agent.js";
import { bringNotifications, pointNotificationsToSpace } from "./parts/agentNotifications.js";
import { insertEdges } from "./parts/edges.js";
import {
  addOptions,
  enqueueRollups,
  insertCopiedItems,
  insertPersonalValues,
  type CopiedItem,
  type UsedOption,
} from "./parts/items.js";
import { enqueueMovedTaskJobs } from "./parts/series.js";
import { insertCopiedPages, type CopiedPages } from "./parts/pages.js";
import { insertKeptMail, linkKeptThreads, type KeptMailPlan } from "./returnMail.js";
import {
  indexEmailsOfPeople,
  insertItems,
  insertRest,
  mapCalendarProjects,
  tasksOfHostEdges,
  withBlobs,
} from "./returnMove.js";
import { bringPages } from "./returnPages.js";
import { addReturnedOptions, insertReturnedSchema, type OptionKeys } from "./returnSchema.js";
import type { ReturnedEdge, SpaceContent } from "./returnTake.js";
import { requireCopies, requireTargetProject } from "./shareMove.js";
import { mapSystemIds, readSystemSchema, requireDatabaseId } from "./systemSchema.js";
import type { PreparedBlob } from "./transferBlobsStore.js";

/** What a task or project of a space has and the one it becomes in another space does not take over. */
const ASSIGNEES_KEY = "assignees";

/** What the person's own tenant prepared for the space the item comes to. */
export interface Books {
  /** The content of the space it left, without the edges that became pointers of the person. */
  content: SpaceContent;
  /** The copies of people and companies to make, by original. */
  copies: ReadonlyMap<string, CopiedItem>;
  /** The options those copies name. */
  copyOptions: readonly UsedOption[];
  /** The edges between those copies. */
  copyEdges: readonly ReturnedEdge[];
  /** The copies the space has already that the item is linked to. */
  reusedIds: readonly string[];
  /** By the copy of a person or company in the space the item left, its copy in the one it comes to. */
  copyIds: ReadonlyMap<string, string>;
  /** The pages of the copies to make, by original, and by each original the copy that gets its pages. */
  copyPages: { pages: CopiedPages; copies: ReadonlyMap<string, string> };
  /** The files the originals of those copies name. */
  copyBlobs: { blobs: readonly SourceBlob[]; references: readonly BlobReference[] };
  /** By the copy of a file, the preparation of its original. */
  copyPreparations: ReadonlyMap<string, string>;
  preparedBlobs: ReadonlyMap<string, PreparedBlob>;
  events: BookedEvents;
}

/** Puts what was taken into the space in scope. */
export async function insertBetween(
  half: TransferHalf,
  books: Books,
  taken: {
    events: TakenEventsBetween;
    attached: ItemSet["members"];
    preparedPages: ReadonlyMap<string, PreparedPage>;
  },
): Promise<void> {
  const { client, transfer } = half;
  const { ownerUserId, spaceTenantId: spaceId, targetProjectId } = transfer;
  const sourceSpaceId = transfer.sourceTenantId;
  if (sourceSpaceId === null || targetProjectId === null) throw new Error("A move between two spaces names them");
  await requireTargetProject(client, targetProjectId);
  await requireCopies(client, books.reusedIds);
  const { content } = books;
  const spacePages = content.schema.databases.get(PAGES_MODULE_ID);
  if (content.items.some((item) => item.database_id === spacePages)) await ensurePagesDatabase(client);
  const target = await readSystemSchema(client);
  const systemIds = mapSystemIds(content.schema, target);
  await mapCalendarProjects(client, content.calendarProjectIds, systemIds);

  await addOptions(client, books.copyOptions);
  const options = await addReturnedOptions(client, content, target);
  await insertReturnedSchema(client, content, systemIds);
  const blobIds = await adoptBlobs(client, content.blobs, books.preparedBlobs);
  const itemIds = content.items.map((item) => item.id);
  await insertItems(client, itemsOfSpace(withBlobs(content, blobIds), options), systemIds, ownerUserId);
  const copies = [...books.copies.values()];
  await insertCopiedItems(client, copies, ownerUserId);
  const copiedBlobIds = await adoptBlobs(client, books.copyBlobs.blobs, books.preparedBlobs);
  await rewriteBlobReferences(
    client,
    books.copyBlobs.references.map((reference) => ({
      ...reference,
      itemId: books.copyPages.copies.get(reference.itemId) ?? reference.itemId,
    })),
    copiedBlobIds,
  );
  await restorePreparations(client, books.copyPreparations);
  await insertCopiedPages(client, books.copyPages.pages, books.copyPages.copies, target, ownerUserId);
  await indexEmailsOfPeople(
    client,
    target,
    copies.map((copy) => copy.id),
  );

  const ids = new Map([...systemIds, ...books.copyIds]);
  // The links of moved items that lose a source which stayed.
  const shortened = new Set<string>();
  await insertRest(client, await prune(client, content, ids, shortened), ids, new Map(), new Set());
  const own = content.memberValues.filter((value) => value.userId === ownerUserId);
  await insertPersonalValues(
    client,
    own.map((value) => ({
      itemId: value.itemId,
      propertyId: ids.get(value.propertyId) ?? value.propertyId,
      value: JSON.stringify(value.value),
    })),
    ownerUserId,
  );
  await restorePreparations(client, content.preparations);
  await rewriteBlobReferences(client, content.blobReferences, blobIds);
  const mail = await insertMail(client, content, ownerUserId, blobIds, requireDatabaseId(target, EMAILS_MODULE_ID));
  await bringPages(client, {
    pages: content.pages,
    taken: content.docs,
    folded: new Map(),
    returnedPages: new Map(),
    leftBehind: new Set(),
    originalsOfPages: new Map(),
    arrivingIds: itemIds,
    prepared: taken.preparedPages,
    ownerUserId,
    spaceTenantId: half.transfer.spaceTenantId,
    renameDocs: true,
  });

  await attachToProject(client, targetProjectId, taken.attached);
  const edges = [
    ...content.edges.map((edge) => ({
      ...edge,
      definitionId: ids.get(edge.definitionId) ?? edge.definitionId,
      itemA: ids.get(edge.itemA) ?? edge.itemA,
      itemB: ids.get(edge.itemB) ?? edge.itemB,
    })),
    ...books.copyEdges,
  ];
  await insertEdges(client, edges);
  // A conversation that also stayed comes as a copy, which has no project of its own yet.
  await linkKeptThreads(client, content, mail, target, transfer.projectItemId);
  await assignMovedTasks(client, itemIds, ownerUserId);
  // The parts read what was parked for them in the person's tenant, and nothing was for what comes from a space.
  for (const bring of content.partReturns) await bring(half, ids, () => Promise.resolve([]));
  await insertEventsBetween(half, target, taken.events, books.events, books.copyIds);
  await insertMovedAgent(client, content.agent, { ownerUserId, itemIds: new Set(itemIds), systemIds });
  await bringNotifications(client, sourceSpaceId, content.agent.notifications, itemIds);
  await pointNotificationsToSpace(client, { ownerUserId, itemIds, spaceTenantId: spaceId });

  const hosted = tasksOfHostEdges(target, edges);
  await enqueueMovedTaskJobs(client, { itemIds: [...itemIds, ...hosted] }, hosted);
  await enqueueRollups(client);
  // Only now are the sources that moved along.
  await settleFollowers(client, [...shortened]);
  await publishSyncReset(client);
  await enqueueRemindersResync(client, spaceId);
}

/** The items as the space gets them: without whom they were assigned to, and with options under their keys there. */
function itemsOfSpace(content: SpaceContent, options: OptionKeys) {
  const databaseKeys = new Map([...content.schema.databases].map(([key, id]) => [id, key]));
  return content.items.map((item) => {
    const databaseKey = databaseKeys.get(item.database_id);
    const set: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(item.properties)) {
      const renamed = databaseKey === undefined ? undefined : options.get(`${databaseKey}.${key}`);
      if (!renamed) continue;
      const one = (entry: unknown) => (typeof entry === "string" ? (renamed.get(entry) ?? entry) : entry);
      set[key] = Array.isArray(value) ? value.map(one) : one(value);
    }
    return {
      ...item,
      removed: ASSIGNEES_KEY in item.properties ? [ASSIGNEES_KEY] : [],
      set,
      changed: true,
      privateNote: undefined,
    };
  });
}

/** The kept mail of the items, with what the person added it from; what other members added does not come. */
async function insertMail(
  client: PoolClient,
  content: SpaceContent,
  ownerUserId: string,
  blobIds: ReadonlyMap<string, string>,
  emailsDatabaseId: string,
): Promise<KeptMailPlan> {
  const { mail } = content;
  const unfolded = {
    into: new Map(),
    folded: new Map(),
    threadItemIds: new Set<string>(),
    messageItemIds: new Set<string>(),
  };
  await insertKeptMail(client, mail, unfolded, blobIds, emailsDatabaseId);
  const ofOwner = (rows: readonly string[]) =>
    rows.filter((row) => z.object({ user_id: z.uuid() }).parse(JSON.parse(row)).user_id === ownerUserId);
  await insertRows(client, "shared_mail_sources", ofOwner(mail.sourceRows));
  await insertRows(client, "shared_mail_messages", ofOwner(mail.contributionRows));
  return unfolded;
}
