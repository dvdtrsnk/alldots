// The mail of a space when its project comes back. A conversation the owner added and still has is folded into their
// own thread; any other comes to them as a thread without a mailbox. The space keeps no mail row afterwards.
import type { PoolClient } from "pg";
import { z } from "zod";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { restoreItemWithClient } from "../chokePoint/itemTrash.js";
import { withTransaction } from "../db/pool.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { lockMailThreadMutation } from "../mail/mailThreadMutationGuard.js";
import { listMailboxlessMessages } from "../mail/mailboxlessThreads.js";
import { touchMailThreads } from "../mail/mailThreadChanges.js";
import { listThreadsWithKeptMessages, readThreadWithAliases } from "../mail/sharedMail/personalConversation.js";
import { getSharedMailRuntime, handleShareMailThreadTask } from "../mail/sharedMail/shareMailThreadJob.js";
import {
  listUnfilledSourceThreads,
  takeSharedMailRecords,
  takeSharedMailSourcesOfProjects,
  type SharedMailSource,
  listSharedMailSources,
} from "../mail/sharedMail/sharedMailStore.js";
import { requireSpaceDatabaseId, resolveKeptThreadId } from "../mail/sharedMail/spaceThreads.js";
import { THREADS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { listSpaceMembers } from "../tenancy/membershipsStore.js";
import { getUserTenantBinding } from "../tenancy/tenantsStore.js";
import { logger } from "./logger.js";
import { insertRows, takeRows } from "./movedRows.js";
import { clearMailThreadLinkAddState, deleteMailThreadLinks, listMailThreadLinks } from "./personalSpaceLinksStore.js";
import { insertEdgeWithRoom } from "./returnEdges.js";
import type { ReturnedEdge, ReturnedItem, SpaceContent } from "./returnTake.js";
import { requireDefinition, type SystemSchema } from "./systemSchema.js";
import type { TransferRun, TransferStep } from "./transferSteps.js";

/** The mail rows of the space, as they left it. */
export interface TakenMail {
  threads: readonly { id: string; itemId: string; row: string }[];
  messages: readonly TakenMessage[];
  attachments: readonly { messageItemId: string; blobId: string | null; row: string }[];
  aliases: readonly { toThreadId: string; row: string }[];
  sources: readonly SharedMailSource[];
  /** The rows of those sources and of the members' contributions to the messages, as JSON text. */
  sourceRows: readonly string[];
  contributionRows: readonly string[];
  /** The search documents of the messages: mail is not indexed again from its item, as other items are. */
  searchRows: readonly { itemId: string; row: string }[];
}

interface TakenMessage {
  itemId: string;
  threadId: string | null;
  messageId: string;
  sender: string | null;
  row: string;
}

const threadRow = z.object({ id: z.uuid(), item_id: z.uuid() });
const messageRow = z.object({
  item_id: z.uuid(),
  thread_id: z.uuid().nullable(),
  message_id: z.string(),
  envelope: z.object({ from: z.object({ address: z.string().optional() }).optional() }),
});
const ownIdRow = z.object({ id: z.uuid() });
const attachmentRow = z.object({ message_item_id: z.uuid(), blob_id: z.uuid().nullable() });
const aliasRow = z.object({ to_thread_id: z.uuid() });
const searchRow = z.object({ item_id: z.uuid() });

const normalized = (address: string | null | undefined): string | null => address?.trim().toLowerCase() ?? null;

/** The kept mail that leaves with projects: the thread and message items of the conversations shown at them. */
export interface LeavingMail {
  /** Of conversations that show at no other project: they move. */
  taken: string[];
  /** Of conversations that a project which stays shows too: they stay, and what leaves gets a copy. */
  copied: string[];
}

/** By `Threads.project`, whose definition is `definitionId`. */
export async function listMailItemsOfProjects(
  client: PoolClient,
  definitionId: string,
  projectIds: readonly string[],
): Promise<LeavingMail> {
  const { rows } = await client.query<{ id: string; stays: boolean }>(
    `WITH threads AS (
       SELECT t.id, t.item_id, bool_or(NOT (edge.item_a = ANY($2::uuid[]) OR edge.item_b = ANY($2::uuid[]))) AS stays
         FROM mail_threads t
         JOIN item_relations edge ON edge.tenant_id = t.tenant_id AND t.item_id IN (edge.item_a, edge.item_b)
        WHERE t.tenant_id = app_tenant_default() AND edge.relation_definition_id = $1
        GROUP BY t.id, t.item_id
       HAVING bool_or(edge.item_a = ANY($2::uuid[]) OR edge.item_b = ANY($2::uuid[]))
     )
     SELECT item_id AS id, stays FROM threads
     UNION SELECT m.item_id, threads.stays FROM mail_message_meta m JOIN threads ON threads.id = m.thread_id
      WHERE m.tenant_id = app_tenant_default()`,
    [definitionId, projectIds],
  );
  const of = (stays: boolean): string[] => rows.filter((row) => row.stays === stays).map((row) => row.id);
  return { taken: of(false), copied: of(true) };
}

/** Rows of kept mail as JSON text, with who added them. */
interface MailRows {
  sources: readonly SharedMailSource[];
  /** The rows of those sources and of the members' contributions to the messages. */
  sourceRows: readonly string[];
  contributionRows: readonly string[];
  aliases: readonly string[];
  attachments: readonly string[];
  searchRows: readonly string[];
  messages: readonly string[];
  threads: readonly string[];
}

/** What the tenant of a person gets of the conversations that stay in the space, all of it under ids of its own. */
export interface CopiedMail {
  items: string[];
  edges: ReturnedEdge[];
  mail: MailRows;
}

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/**
 * Copies the conversations of `itemIds`, which stay in the space in scope, for the projects among `leftItemIds`, and
 * takes those projects off their sources. The copy names what the original names, but for `Threads.project`.
 */
export async function copyKeptMail(
  client: PoolClient,
  projectDefinitionId: string,
  itemIds: readonly string[],
  leftItemIds: readonly string[],
): Promise<CopiedMail> {
  await lockMailThreadMutation(client);
  const read = async (sql: string): Promise<string[]> =>
    (await client.query<{ row: string }>(sql, [itemIds])).rows.map((row) => row.row);
  // Only these literals are interpolated.
  const rowsOf = (
    table: "items" | "mail_threads" | "mail_message_meta" | "mail_attachments" | "item_search_index",
    column: "id" | "item_id" | "message_item_id",
  ): Promise<string[]> =>
    read(
      `SELECT to_jsonb(x)::text AS row FROM ${table} x
        WHERE x.tenant_id = app_tenant_default() AND x.${column} = ANY($1::uuid[])`,
    );
  const items = await rowsOf("items", "id");
  const threads = await rowsOf("mail_threads", "item_id");
  const messages = await rowsOf("mail_message_meta", "item_id");
  const attachments = await rowsOf("mail_attachments", "message_item_id");
  const searchRows = await rowsOf("item_search_index", "item_id");
  const { rows: edges } = await client.query<{
    id: string;
    relation_definition_id: string;
    item_a: string;
    item_b: string;
    metadata: string;
  }>(
    `SELECT id, relation_definition_id, item_a, item_b, metadata::text AS metadata FROM item_relations
      WHERE tenant_id = app_tenant_default() AND (item_a = ANY($1::uuid[]) OR item_b = ANY($1::uuid[]))
        AND relation_definition_id <> $2`,
    [itemIds, projectDefinitionId],
  );
  const contributions = await read(
    `SELECT to_jsonb(x)::text AS row FROM shared_mail_messages x
      WHERE x.tenant_id = app_tenant_default() AND x.email_id = ANY($1::uuid[])`,
  );
  const sources = await takeSharedMailSourcesOfProjects(client, {
    threadItemIds: itemIds,
    definitionId: projectDefinitionId,
    leftProjectIds: leftItemIds,
  });

  const own = [...threads, ...attachments].map((row) => ownIdRow.parse(JSON.parse(row)).id);
  const fresh = new Map([...itemIds, ...own].map((id) => [id, crypto.randomUUID()]));
  const renamed = (id: string): string => fresh.get(id) ?? id;
  const copy = (rows: readonly string[]): string[] => rows.map((row) => row.replace(UUID_PATTERN, renamed));
  return {
    items: copy(items),
    edges: edges.map((edge) => ({
      id: crypto.randomUUID(),
      definitionId: edge.relation_definition_id,
      itemA: renamed(edge.item_a),
      itemB: renamed(edge.item_b),
      metadata: edge.metadata,
    })),
    mail: {
      sources: sources.taken.map((source) => ({
        ...source,
        threadId: renamed(source.threadId),
        // Of a source a move made, this is the thread as well.
        sourceThreadId: renamed(source.sourceThreadId),
      })),
      sourceRows: copy(sources.rows),
      contributionRows: copy(contributions),
      // An alias stays with the conversation it was made for.
      aliases: [],
      attachments: copy(attachments),
      searchRows: copy(searchRows),
      messages: copy(messages),
      threads: copy(threads),
    },
  };
}

/**
 * Takes the mail rows of the space in scope, or with `itemIds` those of the threads and messages among them, and adds
 * `copies` to them. The caller holds the space's purge lock and nobody can write as a member of it.
 */
export async function takeMail(client: PoolClient, itemIds?: readonly string[], copies?: MailRows): Promise<TakenMail> {
  await lockMailThreadMutation(client);
  const only = itemIds ? [...itemIds] : null;
  const shared = await takeSharedMailRecords(client, only);
  logger.debug(
    { sources: shared.sources.length, contributions: shared.contributionRows.length },
    "Taking the kept mail out of the space",
  );
  const ofThread = `$1::uuid[] IS NULL OR x.to_thread_id IN (SELECT t.id FROM mail_threads t
    WHERE t.tenant_id = x.tenant_id AND t.item_id = ANY($1::uuid[]))`;
  const aliases = await takeRows(client, "mail_thread_aliases", ofThread, [only]);
  const attachments = await takeRows(
    client,
    "mail_attachments",
    "$1::uuid[] IS NULL OR x.message_item_id = ANY($1::uuid[])",
    [only],
  );
  const searchRows = await takeRows(
    client,
    "item_search_index",
    `x.item_id IN (SELECT m.item_id FROM mail_message_meta m
       WHERE m.tenant_id = x.tenant_id AND ($1::uuid[] IS NULL OR m.item_id = ANY($1::uuid[])))`,
    [only],
  );
  const ofItem = "$1::uuid[] IS NULL OR x.item_id = ANY($1::uuid[])";
  const messages = await takeRows(client, "mail_message_meta", ofItem, [only]);
  const threads = await takeRows(client, "mail_threads", ofItem, [only]);
  return readTakenMail({
    sources: [...shared.sources, ...(copies?.sources ?? [])],
    sourceRows: [...shared.sourceRows, ...(copies?.sourceRows ?? [])],
    contributionRows: [...shared.contributionRows, ...(copies?.contributionRows ?? [])],
    aliases: [...aliases, ...(copies?.aliases ?? [])],
    attachments: [...attachments, ...(copies?.attachments ?? [])],
    searchRows: [...searchRows, ...(copies?.searchRows ?? [])],
    messages: [...messages, ...(copies?.messages ?? [])],
    threads: [...threads, ...(copies?.threads ?? [])],
  });
}

function readTakenMail({
  sources,
  sourceRows,
  contributionRows,
  aliases,
  attachments,
  searchRows,
  messages,
  threads,
}: MailRows): TakenMail {
  return {
    sources,
    sourceRows,
    contributionRows,
    searchRows: searchRows.map((row) => ({ itemId: searchRow.parse(JSON.parse(row)).item_id, row })),
    aliases: aliases.map((row) => ({ toThreadId: aliasRow.parse(JSON.parse(row)).to_thread_id, row })),
    attachments: attachments.map((row) => {
      const parsed = attachmentRow.parse(JSON.parse(row));
      return { messageItemId: parsed.message_item_id, blobId: parsed.blob_id, row };
    }),
    messages: messages.map((row) => {
      const parsed = messageRow.parse(JSON.parse(row));
      return {
        itemId: parsed.item_id,
        threadId: parsed.thread_id,
        messageId: parsed.message_id,
        sender: normalized(parsed.envelope.from?.address),
        row,
      };
    }),
    threads: threads.map((row) => {
      const parsed = threadRow.parse(JSON.parse(row));
      return { id: parsed.id, itemId: parsed.item_id, row };
    }),
  };
}

interface OwnThread {
  threadId: string;
  itemId: string;
}

export interface KeptMailPlan {
  /** By space thread id, the owner's live threads it folds into; the first takes what the others lack. */
  into: ReadonlyMap<string, readonly OwnThread[]>;
  /** By item of the space, the item of the owner that stands for it: folded threads and messages the owner has. */
  folded: ReadonlyMap<string, string>;
  /** Thread and message items of the space whose edges to anything but the owner's content the owner keeps anyway. */
  threadItemIds: ReadonlySet<string>;
  messageItemIds: ReadonlySet<string>;
}

/** The owner's thread of the conversation while it has a message that may be kept; its item may be in the trash. */
async function readLiveOwnThread(client: PoolClient, sourceThreadId: string): Promise<OwnThread | null> {
  const thread = await readThreadWithAliases(client, sourceThreadId);
  if (thread === null) return null;
  const kept = await listThreadsWithKeptMessages(client, [thread.threadId]);
  return kept.length > 0 ? { threadId: thread.threadId, itemId: thread.itemId } : null;
}

const messageKey = (messageId: string, sender: string | null, date: string | null): string =>
  JSON.stringify([messageId, sender, date]);

/**
 * Every message of the threads, one in the trash included, by what makes a message the same one in two mailboxes: what
 * the owner deleted is not missing, and does not come back.
 */
async function readOwnMessages(client: PoolClient, threadIds: readonly string[]): Promise<Map<string, string>> {
  const { rows } = await client.query<{
    item_id: string;
    message_id: string;
    sender: string | null;
    date: string | null;
  }>(
    `SELECT m.item_id, m.message_id, m.envelope->'from'->>'address' AS sender,
            NULLIF(i.properties->>'date', '') AS date
       FROM mail_message_meta m
       JOIN items i ON i.tenant_id = m.tenant_id AND i.id = m.item_id
      WHERE m.tenant_id = app_tenant_default() AND m.thread_id = ANY($1::uuid[])
      ORDER BY i.deleted_at IS NULL, m.item_id`,
    [[...threadIds]],
  );
  // Of two that are the same, the live one stands for it.
  return new Map(rows.map((row) => [messageKey(row.message_id, normalized(row.sender), row.date), row.item_id]));
}

const dateOf = (items: ReadonlyMap<string, ReturnedItem>, itemId: string): string | null => {
  const date = items.get(itemId)?.properties.date;
  return typeof date === "string" && date !== "" ? date : null;
};

/** The owner's live threads without a mailbox that hold a message of the space's thread. */
async function findReturnedThreads(client: PoolClient, content: SpaceContent, threadId: string): Promise<OwnThread[]> {
  const items = new Map(content.items.map((item) => [item.id, item]));
  const messages = content.mail.messages.filter((message) => message.threadId === threadId);
  const keys = new Set(
    messages.map((message) => messageKey(message.messageId, message.sender, dateOf(items, message.itemId))),
  );
  const held = await listMailboxlessMessages(
    client,
    messages.map((message) => message.messageId),
  );
  const found = held.filter((row) => keys.has(messageKey(row.messageId, normalized(row.sender), row.date)));
  return [
    ...new Map(found.map((row) => [row.threadId, { threadId: row.threadId, itemId: row.threadItemId }])).values(),
  ];
}

/** Decides, in the owner's tenant, which conversations of the space the owner has already. Writes nothing. */
export async function planKeptMail(
  client: PoolClient,
  content: SpaceContent,
  ownerUserId: string,
): Promise<KeptMailPlan> {
  const plan = await planFold(client, content, async (thread) => {
    const own = new Map<string, OwnThread>();
    for (const source of content.mail.sources) {
      if (source.threadId !== thread.id || source.userId !== ownerUserId || source.removedAt !== null) continue;
      const found = await readLiveOwnThread(client, source.sourceThreadId);
      if (found) own.set(found.threadId, found);
    }
    if (own.size === 0) return findReturnedThreads(client, content, thread.id);
    return [...own.values()];
  });
  return {
    ...plan,
    threadItemIds: new Set(content.mail.threads.map((thread) => thread.itemId)),
    messageItemIds: new Set(content.mail.messages.map((message) => message.itemId)),
  };
}

/**
 * Decides, in the space the mail comes to, which conversations it keeps already: one of the same source of a member, or
 * one with a message of the same conversation. A space holds one kept thread of each. Writes nothing.
 */
export async function planKeptMailInSpace(client: PoolClient, content: SpaceContent): Promise<KeptMailPlan> {
  const items = new Map(content.items.map((item) => [item.id, item]));
  const plan = await planFold(client, content, async (thread) => {
    const sources = await listSharedMailSources(client, {
      sourceThreadIds: content.mail.sources.filter((s) => s.threadId === thread.id).map((s) => s.sourceThreadId),
      includeRemoved: true,
    });
    const bySource: string[] = [];
    for (const source of sources) {
      const threadId = await resolveKeptThreadId(client, source.threadId);
      if (threadId !== null) bySource.push(threadId);
    }
    const messages = content.mail.messages.filter((message) => message.threadId === thread.id);
    const keys = new Set(
      messages.map((message) => messageKey(message.messageId, message.sender, dateOf(items, message.itemId))),
    );
    const { rows } = await client.query<{
      thread_id: string;
      thread_item_id: string;
      message_id: string;
      sender: string | null;
      date: string | null;
    }>(
      `SELECT t.id AS thread_id, t.item_id AS thread_item_id, m.message_id,
              m.envelope->'from'->>'address' AS sender, NULLIF(i.properties->>'date', '') AS date
         FROM mail_threads t
         LEFT JOIN mail_message_meta m ON m.tenant_id = t.tenant_id AND m.thread_id = t.id
         LEFT JOIN items i ON i.tenant_id = m.tenant_id AND i.id = m.item_id
        WHERE t.tenant_id = app_tenant_default() AND (t.id = ANY($1::uuid[]) OR m.message_id = ANY($2::text[]))
        ORDER BY t.id`,
      [bySource, messages.map((message) => message.messageId)],
    );
    const kept = rows.filter(
      (row) =>
        bySource.includes(row.thread_id) || keys.has(messageKey(row.message_id, normalized(row.sender), row.date)),
    );
    return [
      ...new Map(kept.map((row) => [row.thread_id, { threadId: row.thread_id, itemId: row.thread_item_id }])).values(),
    ];
  });
  const folds = (itemIds: readonly string[]) => new Set(itemIds.filter((itemId) => plan.folded.has(itemId)));
  return {
    ...plan,
    threadItemIds: folds(content.mail.threads.map((thread) => thread.itemId)),
    messageItemIds: folds(content.mail.messages.map((message) => message.itemId)),
  };
}

async function planFold(
  client: PoolClient,
  content: SpaceContent,
  findKept: (thread: SpaceContent["mail"]["threads"][number]) => Promise<readonly OwnThread[]>,
): Promise<Pick<KeptMailPlan, "into" | "folded">> {
  const { mail } = content;
  await lockMailThreadMutation(client);
  const items = new Map(content.items.map((item) => [item.id, item]));
  const into = new Map<string, readonly OwnThread[]>();
  const folded = new Map<string, string>();
  for (const thread of mail.threads) {
    const own = await findKept(thread);
    const [first] = own;
    if (!first) continue;
    into.set(thread.id, own);
    folded.set(thread.itemId, first.itemId);
    const has = await readOwnMessages(
      client,
      own.map((kept) => kept.threadId),
    );
    for (const message of mail.messages) {
      if (message.threadId !== thread.id) continue;
      const key = messageKey(message.messageId, message.sender, dateOf(items, message.itemId));
      const ownItemId = has.get(key);
      if (ownItemId !== undefined) folded.set(message.itemId, ownItemId);
    }
  }
  return { into, folded };
}

/**
 * The edges of the space that still say something: none of a message the owner has already, of a folded thread only
 * those to its tasks and files, and no `Threads.project` of a kept thread, which `linkKeptThreads` writes.
 */
export function withoutKeptMailEdges(
  edges: readonly ReturnedEdge[],
  plan: KeptMailPlan,
  schema: SystemSchema,
): ReturnedEdge[] {
  const projectId = schema.properties.get(`${THREADS_MODULE_ID}.project`)?.definition?.id;
  const contentIds = new Set(
    ["tasks", "attachments"].flatMap(
      (key) => schema.properties.get(`${THREADS_MODULE_ID}.${key}`)?.definition?.id ?? [],
    ),
  );
  return edges.filter((edge) => {
    const ends = [edge.itemA, edge.itemB];
    if (edge.definitionId === projectId && ends.some((end) => plan.threadItemIds.has(end))) return false;
    if (ends.some((end) => plan.messageItemIds.has(end) && plan.folded.has(end))) return false;
    return (
      !ends.some((end) => plan.threadItemIds.has(end) && plan.folded.has(end)) || contentIds.has(edge.definitionId)
    );
  });
}

/** The thread ids of the space that the owner's tenant names otherwise. */
export function foldedThreadIds(plan: KeptMailPlan): [string, string][] {
  return [...plan.into].flatMap(([spaceThreadId, [first]]) => (first ? [[spaceThreadId, first.threadId]] : []));
}

/**
 * Inserts the mail rows of the space into the owner's tenant, after the items: the threads that do not fold, and the
 * messages the owner lacks, those of a folded thread into the owner's own.
 */
export async function insertKeptMail(
  client: PoolClient,
  mail: TakenMail,
  plan: KeptMailPlan,
  blobIds: ReadonlyMap<string, string>,
  emailsDatabaseId: string,
): Promise<void> {
  const threadIds = new Map(foldedThreadIds(plan));
  const moved = mail.threads.filter((thread) => !plan.into.has(thread.id));
  await insertRows(
    client,
    "mail_threads",
    moved.map((thread) => thread.row),
  );
  const map = JSON.stringify(Object.fromEntries(threadIds));
  await insertRows(
    client,
    "mail_message_meta",
    mail.messages.filter((message) => !plan.folded.has(message.itemId)).map((message) => message.row),
    { thread_id: "coalesce(($2::jsonb ->> x.thread_id::text)::uuid, x.thread_id)" },
    [map],
  );
  await insertRows(
    client,
    "item_search_index",
    mail.searchRows.filter((row) => !plan.folded.has(row.itemId)).map((row) => row.row),
    { database_id: "$2::uuid" },
    [emailsDatabaseId],
  );
  await insertRows(
    client,
    "mail_attachments",
    mail.attachments.filter((attachment) => !plan.folded.has(attachment.messageItemId)).map((a) => a.row),
    { blob_id: "coalesce(($2::jsonb ->> x.blob_id::text)::uuid, x.blob_id)" },
    [JSON.stringify(Object.fromEntries(blobIds))],
  );
  await insertRows(
    client,
    "mail_thread_aliases",
    mail.aliases.filter((alias) => !plan.into.has(alias.toThreadId)).map((alias) => alias.row),
  );
  touchMailThreads(client, [...moved.map((thread) => thread.id), ...threadIds.values()]);
}

/** Live projects of the owner among those the conversation was added to, the returned project first. */
async function readSourceProjects(
  client: PoolClient,
  mail: TakenMail,
  threadId: string,
  rootProjectId: string,
): Promise<string[]> {
  const named = mail.sources
    .filter((source) => source.threadId === threadId && source.removedAt === null)
    .map((source) => source.projectId)
    .sort((a, b) => Number(b === rootProjectId) - Number(a === rootProjectId) || a.localeCompare(b));
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
    [named],
  );
  const there = new Set(rows.map((row) => row.id));
  return named.filter((id) => there.has(id));
}

async function hasProject(client: PoolClient, definitionId: string, threadItemId: string): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM item_relations
      WHERE tenant_id = app_tenant_default() AND relation_definition_id = $1 AND (item_a = $2 OR item_b = $2)`,
    [definitionId, threadItemId],
  );
  return rows.length > 0;
}

/**
 * Leaves each thread of the owner at most one link to the space, which becomes its `Threads.project` edge: none where
 * it has a project already, else the returned project before another. A link ends where the owner took the addition
 * out, and where their thread has nothing left that may be kept, so that the copy stands for it.
 */
export async function settleOwnThreadLinks(
  client: PoolClient,
  spaceTenantId: string,
  content: SpaceContent,
  plan: KeptMailPlan,
  target: SystemSchema,
  transfer: { ownerUserId: string; projectItemId: string },
  /** The projects that left the space, when only some did: links to the others stay as they are. */
  leftProjects?: ReadonlySet<string>,
): Promise<number> {
  const leaves = (projectId: string): boolean => leftProjects?.has(projectId) ?? true;
  const stands = new Set([...plan.into.values()].flat().map((own) => own.threadId));
  for (const source of content.mail.sources) {
    if (source.userId !== transfer.ownerUserId || !leaves(source.projectId)) continue;
    const thread = await readThreadWithAliases(client, source.sourceThreadId);
    if (thread === null || (source.removedAt === null && stands.has(thread.threadId))) continue;
    await deleteMailThreadLinks(client, {
      threadItemId: thread.itemId,
      spaceId: spaceTenantId,
      projectId: source.projectId,
      ...(source.removedAt === null ? {} : { askedNotAfter: source.removedAt }),
    });
  }
  const definition = requireDefinition(target, `${THREADS_MODULE_ID}.project`);
  const links = (await listMailThreadLinks(client, { spaceId: spaceTenantId })).filter((link) =>
    leaves(link.projectId),
  );
  let dropped = 0;
  for (const threadItemId of new Set(links.map((link) => link.threadItemId))) {
    const own = links.filter((link) => link.threadItemId === threadItemId);
    const kept = (await hasProject(client, definition.id, threadItemId))
      ? undefined
      : (own.find((link) => link.projectId === transfer.projectItemId) ?? own[0]);
    for (const link of own) {
      if (link === kept) continue;
      await deleteMailThreadLinks(client, { threadItemId, spaceId: spaceTenantId, projectId: link.projectId });
      dropped += 1;
    }
  }
  const settled = await clearMailThreadLinkAddState(client, spaceTenantId, leftProjects && [...leftProjects]);
  logger.debug({ links: settled, dropped }, "Settled the owner's mail links of the returned space");
  return dropped;
}

/** Whether an item arrived from the space in its trash. */
const wasTrashed = (item: ReturnedItem): boolean =>
  z.object({ deleted_at: z.string().nullable() }).parse(JSON.parse(item.row)).deleted_at !== null;

/**
 * Takes the owner's thread item out of the trash: the project showed the conversation, so it shows it after the return.
 * Its messages are live already and no mailbox is written to.
 */
async function showOwnThread(client: PoolClient, threadItemId: string): Promise<void> {
  const databaseId = await requireSpaceDatabaseId(client, THREADS_MODULE_ID);
  await restoreItemWithClient(client, databaseId, threadItemId, createActionQueueAffinity());
}

/** Gives every kept conversation that has no project one of those it was added to. */
export async function linkKeptThreads(
  client: PoolClient,
  content: SpaceContent,
  plan: KeptMailPlan,
  target: SystemSchema,
  rootProjectId: string,
): Promise<void> {
  const { mail } = content;
  if (mail.threads.length === 0) return;
  const trashedInSpace = new Set(content.items.filter(wasTrashed).map((item) => item.id));
  const definition = requireDefinition(target, `${THREADS_MODULE_ID}.project`);
  for (const thread of mail.threads) {
    const own = plan.into.get(thread.id)?.map((row) => row.itemId) ?? [thread.itemId];
    const [projectId] = await readSourceProjects(client, mail, thread.id, rootProjectId);
    if (projectId === undefined) continue;
    for (const threadItemId of own) {
      if (plan.into.has(thread.id) && !trashedInSpace.has(thread.itemId)) await showOwnThread(client, threadItemId);
      if (await hasProject(client, definition.id, threadItemId)) continue;
      const [itemA, itemB] = definition.side === "a" ? [threadItemId, projectId] : [projectId, threadItemId];
      await insertEdgeWithRoom(client, {
        id: crypto.randomUUID(),
        definitionId: definition.id,
        itemA,
        itemB,
        metadata: "{}",
      });
    }
  }
}

/** How long a return waits, in all, for bodies that were never read. */
const BODY_WAIT_MS = 2 * 60 * 1000;

/**
 * Asks each member's provider once more for the bodies the space has a snippet of. What is still missing afterwards
 * comes back with its snippet; a read that outlasts the wait goes on and writes nothing once the space has ended.
 */
export async function askForKeptBodies(
  { pool, transfer, progress }: TransferRun,
  emailIds?: readonly string[],
): Promise<void> {
  const runtime = getSharedMailRuntime();
  if (runtime === null) return;
  const spaceId = transfer.spaceTenantId;
  const threads = await runInTenant(spaceId, () =>
    withTransaction(pool, (client) => listUnfilledSourceThreads(client, emailIds)),
  );
  const deadline = Date.now() + BODY_WAIT_MS;
  for (const { userId, sourceThreadId } of threads) {
    const left = deadline - Date.now();
    if (left <= 0) return;
    const binding = await getUserTenantBinding(pool, userId);
    if (binding === null || binding.status !== "active") continue;
    const read = runDetachedAsSystem("shared-project-mail", () =>
      runInTenant(binding.tenantId, () =>
        handleShareMailThreadTask(pool, runtime, { spaceId, threadId: sourceThreadId }),
      ),
    ).catch((error: unknown) => {
      // The class only: the error of a copy can carry the text of mail or the name of a file.
      const errorName = error instanceof Error ? error.name : typeof error;
      logger.info({ transferId: transfer.id, spaceId, errorName }, "A kept body could not be read before the move");
    });
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([read, new Promise<void>((resolve) => (timer = setTimeout(resolve, left)))]);
    clearTimeout(timer);
    await progress();
  }
}

export const fetchKeptBodies: TransferStep = { name: "fetchKeptBodies", run: (run) => askForKeptBodies(run) };

/**
 * Ends the links other members had to projects of the space that `listStanding` does not name, in their own tenants.
 * Their mail stays as it is, also a thread without a mailbox that is left with no project: somebody else moved the
 * project, so nothing of theirs goes to the trash.
 */
export async function endMemberMailLinks(
  { pool, transfer }: TransferRun,
  listStanding: (projectIds: readonly string[]) => Promise<ReadonlySet<string>>,
): Promise<void> {
  const spaceId = transfer.spaceTenantId;
  for (const member of await listSpaceMembers(pool, spaceId)) {
    if (member.userId === transfer.ownerUserId) continue;
    const binding = await getUserTenantBinding(pool, member.userId);
    // The tenant of a deleted account goes with its links.
    if (binding === null || binding.status === "deleting") continue;
    const inMember = <T>(work: (client: PoolClient) => Promise<T>): Promise<T> =>
      runDetachedAsSystem("shared-project-mail", () =>
        runInTenant(binding.tenantId, () => withTransaction(pool, work)),
      );
    const linked = await inMember((client) => listMailThreadLinks(client, { spaceId }));
    if (linked.length === 0) continue;
    const standing = await listStanding(linked.map((link) => link.projectId));
    await inMember(async (client) => {
      await lockMailThreadMutation(client);
      const gone = (await listMailThreadLinks(client, { spaceId })).filter((link) => !standing.has(link.projectId));
      for (const { threadItemId, projectId } of gone) {
        await deleteMailThreadLinks(client, { threadItemId, spaceId, projectId });
      }
      const { rows } = await client.query<{ id: string }>(
        "SELECT id FROM mail_threads WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[])",
        [gone.map((link) => link.threadItemId)],
      );
      touchMailThreads(
        client,
        rows.map((row) => row.id),
      );
    });
  }
}

/** Ends every link other members had to the space. */
export const removeMemberMailLinks: TransferStep = {
  name: "removeMemberMailLinks",
  run: (run) => endMemberMailLinks(run, async () => new Set()),
};
