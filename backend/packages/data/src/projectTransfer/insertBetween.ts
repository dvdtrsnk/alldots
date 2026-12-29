// The step of a move between two spaces that writes into the one the item comes to, with the inserts a share writes a
// space with and those the way back writes rows as they are with.
import type { PreparedPage } from "./transferPagesStore.js";
import type { PoolClient } from "pg";
import { z } from "zod";
import { MAIL_CONTENT_UNAVAILABLE_REASONS } from "../mail/mailMessageContent.js";
import { enqueueSharedMailSettle } from "../mail/sharedMail/sharedMailQueue.js";
import { addMovedSharedMailContribution, addMovedSharedMailSource } from "../mail/sharedMail/sharedMailStore.js";
import { asSharedMailWriter } from "../mail/sharedMail/sharedMailWriter.js";
import { syncKeptThreadProjects } from "../mail/sharedMail/spaceThreads.js";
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
import {
  deleteUnattachedPreparedDocs,
  insertCopiedPages,
  requeuePage,
  writePage,
  type CopiedPages,
} from "./parts/pages.js";
import {
  insertKeptMail,
  type KeptMailPlan,
  type TakenMail,
  foldedThreadIds,
  planKeptMailInSpace,
  withoutKeptMailEdges,
} from "./returnMail.js";
import {
  indexEmailsOfPeople,
  insertItems,
  insertRest,
  mapCalendarProjects,
  tasksOfHostEdges,
  withBlobs,
} from "./returnMove.js";
import { appendToOriginal, listDetachedDocs, readWholeState, reattach } from "./returnPages.js";
import { addReturnedOptions, insertReturnedSchema, type OptionKeys } from "./returnSchema.js";
import type { ReturnedEdge, SpaceContent } from "./returnTake.js";
import { requireCopies, requireTargetProject } from "./shareMove.js";
import { mapSystemIds, readSystemSchema, requireDatabaseId } from "./systemSchema.js";
import type { PreparedBlob } from "./transferBlobsStore.js";
import type { EncodedState, PageSource } from "./pageDocs.js";
import { NotPreparedError } from "./transferStorage.js";

/** What a task or project of a space has and the one it becomes in another space does not take over. */
const ASSIGNEES_KEY = "assignees";

/** A pointer of the person names an item that the space keeps as another one; nothing of the move stays. */
export class FoldedPointerError extends Error {
  constructor(readonly folded: ReadonlyMap<string, string>) {
    super("A pointer names an item that folds into one the space keeps");
    this.name = "FoldedPointerError";
  }
}

/** A page of what moves. */
export interface MovedPage {
  source: PageSource;
  /** Its present state, read in the move when it changed since it was prepared. */
  changed: EncodedState | undefined;
}

/** What the person's own tenant prepared for the space the item comes to. */
export interface Books {
  /** The id the target gives each heartbeat, by the one it had in the source. */
  heartbeatIds: ReadonlyMap<string, string>;
  /** The items of the space the move comes to that a pointer of the person names. */
  pointedIds: ReadonlySet<string>;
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
  /** The documents that are detached because they were prepared, not because a page left one behind. */
  preparedDocIds: ReadonlySet<string>;
  events: BookedEvents;
}

/** Puts what was taken into the space in scope. */
export async function insertBetween(
  half: TransferHalf,
  books: Books,
  taken: {
    events: TakenEventsBetween;
    attached: ItemSet["members"];
    pages: readonly MovedPage[];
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
  // A conversation this space keeps already stays the one it keeps; what arrives of it joins that.
  const kept = await planKeptMailInSpace(client, content);
  // The person's tenant is not entered again, so the books are written anew with what folds.
  if ([...kept.folded.keys()].some((itemId) => books.pointedIds.has(itemId))) throw new FoldedPointerError(kept.folded);
  const arrives = (itemId: string): boolean => !kept.folded.has(itemId);
  const itemIds = content.items.map((item) => item.id).filter(arrives);
  const items = itemsOfSpace(withBlobs(content, blobIds), options).filter((item) => arrives(item.id));
  await insertItems(client, items, systemIds, ownerUserId);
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

  const ids = new Map([...systemIds, ...books.copyIds, ...kept.folded]);
  // The links of moved items that lose a source which stayed.
  const shortened = new Set<string>();
  await insertRest(client, await prune(client, content, ids, shortened), ids, new Map(), new Set());
  const own = content.memberValues.filter((value) => value.userId === ownerUserId && arrives(value.itemId));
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
  await rewriteBlobReferences(
    client,
    content.blobReferences.filter((reference) => arrives(reference.itemId)),
    blobIds,
  );
  await insertMail(client, content, kept, ownerUserId, blobIds, requireDatabaseId(target, EMAILS_MODULE_ID));
  await bringMovedPages(client, taken.pages, {
    prepared: taken.preparedPages,
    preparedDocIds: books.preparedDocIds,
    ownerUserId,
  });

  await attachToProject(client, targetProjectId, taken.attached);
  const edges = [
    ...withoutKeptMailEdges(content.edges, kept, content.schema).map((edge) => ({
      ...edge,
      definitionId: ids.get(edge.definitionId) ?? edge.definitionId,
      itemA: ids.get(edge.itemA) ?? edge.itemA,
      itemB: ids.get(edge.itemB) ?? edge.itemB,
    })),
    ...books.copyEdges,
  ];
  await insertEdges(client, edges);
  const threadIds = new Map(foldedThreadIds(kept));
  await asSharedMailWriter(async () => {
    for (const { id } of content.mail.threads) await syncKeptThreadProjects(client, threadIds.get(id) ?? id);
  });
  await assignMovedTasks(client, itemIds, ownerUserId);
  // The parts read what was parked for them in the person's tenant, and nothing was for what comes from a space.
  for (const bring of content.partReturns) await bring(half, ids, () => Promise.resolve([]));
  await insertEventsBetween(half, target, taken.events, books.events, books.copyIds);
  await insertMovedAgent(client, content.agent, {
    ownerUserId,
    itemIds: new Set(itemIds),
    systemIds,
    heartbeatIds: books.heartbeatIds,
  });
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

/**
 * Gives every moved item its page. A document a page left here gets the prepared state merged into it, keeps what it held
 * and is its document again; a page without one gets the prepared document, whose history starts with this move.
 */
async function bringMovedPages(
  client: PoolClient,
  pages: readonly MovedPage[],
  books: {
    prepared: ReadonlyMap<string, PreparedPage>;
    preparedDocIds: ReadonlySet<string>;
    ownerUserId: string;
  },
): Promise<void> {
  const { prepared, ownerUserId } = books;
  const waiting = await listDetachedDocs(
    client,
    pages.map((page) => page.source.itemId),
    { except: books.preparedDocIds, withHistory: true },
  );
  for (const { source, changed } of pages) {
    const { itemId } = source;
    const made = prepared.get(itemId);
    const original = waiting.get(itemId);
    if (original === undefined) {
      await writePage(client, source, { itemId, prepared: made, changed, ownerUserId, repointed: new Map() });
      continue;
    }
    const state = changed?.state ?? (await readPreparedState(client, made));
    await appendToOriginal(
      client,
      original,
      { updates: [], wholeState: null },
      { since: "0", wholeState: state, originalsOfCopies: new Map(), keepVersion: false },
    );
    await reattach(client, original, itemId);
    await requeuePage(client, source, itemId);
  }
  // Those merged into a waiting document, and those of pages that left the set since.
  await deleteUnattachedPreparedDocs(client, prepared);
}

async function readPreparedState(client: PoolClient, made: PreparedPage | undefined): Promise<Buffer> {
  if (made === undefined) throw new NotPreparedError("a page");
  return readWholeState(client, made.preparedDocId);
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

/**
 * The kept mail of the items, with what the person added it from. What other members added becomes the person's: a
 * source and message rows that name the kept thread and messages themselves.
 */
async function insertMail(
  client: PoolClient,
  content: SpaceContent,
  kept: KeptMailPlan,
  ownerUserId: string,
  blobIds: ReadonlyMap<string, string>,
  emailsDatabaseId: string,
): Promise<void> {
  await insertKeptMail(client, content.mail, kept, blobIds, emailsDatabaseId);
  await insertSources(client, content, kept, ownerUserId);
  await insertContributions(client, content.mail, kept, ownerUserId);
}

async function insertSources(
  client: PoolClient,
  content: SpaceContent,
  kept: KeptMailPlan,
  ownerUserId: string,
): Promise<void> {
  const threadIds = new Map(foldedThreadIds(kept));
  const threadOf = (threadId: string): string => threadIds.get(threadId) ?? threadId;
  const movedItems = new Set(content.items.map((item) => item.id));
  // By thread and project, those of the person that a thread of their own tenant stands behind.
  const own = new Set<string>();
  const addedRows: string[] = [];
  let unsettled = false;
  for (const row of content.mail.sourceRows) {
    const parsed = sourceRecordRow.parse(JSON.parse(row));
    if (parsed.user_id !== ownerUserId || parsed.source_thread_id === parsed.thread_id) continue;
    if (parsed.removed_at === null) own.add(`${parsed.thread_id} ${parsed.project_item_id}`);
    else unsettled = true;
    addedRows.push(JSON.stringify({ ...parsed, thread_id: threadOf(parsed.thread_id) }));
  }
  await insertRows(client, "shared_mail_sources", addedRows);
  // The job queued where the source was taken out finds nothing there any more.
  if (unsettled) await enqueueSharedMailSettle(client);
  for (const source of content.mail.sources) {
    if (source.removedAt !== null) continue;
    const madeByMove = source.userId === ownerUserId && source.sourceThreadId === source.threadId;
    const ofAnother =
      source.userId !== ownerUserId &&
      movedItems.has(source.projectId) &&
      !own.has(`${source.threadId} ${source.projectId}`);
    if (!madeByMove && !ofAnother) continue;
    const threadId = threadOf(source.threadId);
    await addMovedSharedMailSource(client, { threadId, userId: ownerUserId, projectId: source.projectId });
  }
}

async function insertContributions(
  client: PoolClient,
  mail: TakenMail,
  kept: KeptMailPlan,
  ownerUserId: string,
): Promise<void> {
  const emailOf = (emailId: string): string => kept.folded.get(emailId) ?? emailId;
  const rows = mail.contributionRows.map((row) => contributionRecordRow.parse(JSON.parse(row)));
  const added = rows.flatMap((row) =>
    row.user_id === ownerUserId && row.source_email_id !== row.email_id
      ? [JSON.stringify({ ...row, email_id: emailOf(row.email_id) })]
      : [],
  );
  // One added from the same source to a message the space has is there already.
  const { rows: missing } = await client.query<{ position: number }>(
    `SELECT given.position::int AS position
       FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS given (row, position)
      WHERE NOT EXISTS (SELECT 1 FROM shared_mail_messages m
                         WHERE m.tenant_id = app_tenant_default() AND m.email_id = (given.row ->> 'email_id')::uuid
                           AND m.user_id = (given.row ->> 'user_id')::uuid
                           AND m.source_email_id = (given.row ->> 'source_email_id')::uuid)`,
    [`[${added.join(",")}]`],
  );
  const positions = new Set(missing.map((row) => row.position));
  await insertRows(
    client,
    "shared_mail_messages",
    added.filter((_, index) => positions.has(index + 1)),
  );
  for (const { itemId } of mail.messages) {
    const held = rows.filter((row) => row.email_id === itemId);
    const fromOwnMailOnly =
      held.length > 0 && held.every((row) => row.user_id === ownerUserId && row.source_email_id !== row.email_id);
    if (fromOwnMailOnly) continue;
    await addMovedSharedMailContribution(client, {
      emailId: emailOf(itemId),
      userId: ownerUserId,
      contentError: held.find((row) => row.content_error !== null)?.content_error ?? null,
    });
  }
}

const sourceRecordRow = z.looseObject({
  user_id: z.uuid(),
  thread_id: z.uuid(),
  source_thread_id: z.uuid(),
  project_item_id: z.uuid(),
  removed_at: z.string().nullable(),
});

const contributionRecordRow = z.looseObject({
  user_id: z.uuid(),
  email_id: z.uuid(),
  source_email_id: z.uuid(),
  content_error: z.enum(MAIL_CONTENT_UNAVAILABLE_REASONS).nullable(),
});
