// The conversations of a shared project: what counts as one, and the settle step that adds them to the space. Mail rows
// never move on a share; the owner's threads stay and the space keeps copies (`mail/sharedMail/`).
import type { PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { getRelationDefinitionByPropertyId, listRelationsForItem, otherSide } from "../chokePoint/relationsStore.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { linkKeptContentEdges } from "../mail/sharedMail/keptContentEdges.js";
import { listThreadsWithKeptMessages, readThreadWithAliases } from "../mail/sharedMail/personalConversation.js";
import { listSharedMailSources } from "../mail/sharedMail/sharedMailStore.js";
import { inKeptSpace } from "../mail/sharedMail/sharedMailSpace.js";
import { addThreadToSpaceProject, reconcileThreadAdds } from "../mail/sharedMail/threadSharing.js";
import { THREADS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { listCopies } from "./copiesStore.js";
import { logger } from "./logger.js";
import {
  listThreadContentPointers,
  listUnaddedMailThreadPointers,
  type MailThreadLink,
} from "./personalSpaceLinksStore.js";
import type { ProjectTransfer } from "./transferStore.js";
import type { TransferRun, TransferStep } from "./transferSteps.js";

const THREADS_PER_BATCH = 50;

/**
 * The threads that go along when the projects are shared: live ones with a `Threads.project` edge to one of them and a
 * message that may be kept. In the owner's tenant.
 */
export async function listProjectMailThreadIds(client: PoolClient, projectIds: readonly string[]): Promise<string[]> {
  const threads = await getDatabaseByModuleId(client, THREADS_MODULE_ID);
  if (!threads) return [];
  const property = await getPropertyByKey(client, threads.id, "project");
  if (!property) return [];
  const { rows } = await client.query<{ id: string }>(
    `SELECT DISTINCT t.id FROM relation_definitions rd
       JOIN item_relations r ON r.tenant_id = rd.tenant_id AND r.relation_definition_id = rd.id
       JOIN mail_threads t ON t.tenant_id = r.tenant_id
         AND t.item_id = CASE WHEN rd.property_id_a = $1 THEN r.item_a ELSE r.item_b END
       JOIN items i ON i.tenant_id = t.tenant_id AND i.id = t.item_id AND i.deleted_at IS NULL
      WHERE rd.tenant_id = app_tenant_default() AND $1 IN (rd.property_id_a, rd.property_id_b)
        AND (CASE WHEN rd.property_id_a = $1 THEN r.item_b ELSE r.item_a END) = ANY($2::uuid[])`,
    [property.id, [...projectIds]],
  );
  return listThreadsWithKeptMessages(
    client,
    rows.map((row) => row.id),
  );
}

/** The live thread of the link's item, or `null` for one that is in the trash or gone. */
async function readLinkedThreadId(client: PoolClient, link: MailThreadLink): Promise<string | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT t.id FROM mail_threads t
       JOIN items i ON i.tenant_id = t.tenant_id AND i.id = t.item_id AND i.deleted_at IS NULL
      WHERE t.tenant_id = app_tenant_default() AND t.item_id = $1`,
    [link.threadItemId],
  );
  return rows[0]?.id ?? null;
}

/** A share is the owner's; whoever moves an item adds its mail with no more than an editor's rights. */
const addingRole = (transfer: ProjectTransfer): "owner" | "editor" =>
  transfer.direction === "item" ? "editor" : "owner";

/**
 * Adds one linked thread as the owner; a thread with nothing to keep, or a target that is gone, is left out. An add
 * that stopped is finished as the thread's job finishes it, so a take-out made since it was asked for stands.
 */
async function addLinkedThread(
  { pool, transfer }: TransferRun,
  link: MailThreadLink & { pending: boolean },
): Promise<void> {
  const threadId = await withTransaction(pool, (client) => readLinkedThreadId(client, link));
  if (threadId === null) return;
  const thread = await withTransaction(pool, (client) => readThreadWithAliases(client, threadId));
  if (thread === null) return;
  const { ownerUserId: userId, spaceTenantId: spaceId } = transfer;
  if (link.pending) {
    await reconcileThreadAdds(pool, { userId, spaceId, role: addingRole(transfer), thread });
    return;
  }
  // A source that was taken out stays so, also while its link is not deleted yet.
  const filter = { userId, sourceThreadIds: thread.ids, projectId: link.projectId, includeRemoved: true };
  const sources = await inKeptSpace(spaceId, userId, addingRole(transfer), () =>
    withTransaction(pool, (client) => listSharedMailSources(client, filter)),
  );
  if (sources.length > 0) return;
  try {
    await addThreadToSpaceProject(pool, {
      userId: transfer.ownerUserId,
      requestedThreadId: threadId,
      spaceId: transfer.spaceTenantId,
      projectId: link.projectId,
      // The owner may have taken the thread out since the link was listed.
      onlyLinked: true,
    });
  } catch (error) {
    const expected =
      (error instanceof ConflictError && error.code === "mail_thread_not_shareable") ||
      error instanceof NotFoundError ||
      error instanceof ValidationError;
    if (!expected) throw error;
    logger.info(
      { transferId: transfer.id, threadId, reason: error.message },
      "A conversation of the project is left out",
    );
  }
}

interface ThreadEdge {
  key: "tasks" | "attachments";
  threadItemId: string;
  targetId: string;
}

/**
 * The tasks and files the owner's threads reach that are in the space now: a moved one is named by the pointer the move
 * made, a copied file by the copy of the original the thread still has.
 */
async function listThreadContentEdges(client: PoolClient, spaceId: string): Promise<ThreadEdge[]> {
  const edges: ThreadEdge[] = await listThreadContentPointers(client, spaceId);
  const copies = await listCopies(client, spaceId, "file");
  const threads = await getDatabaseByModuleId(client, THREADS_MODULE_ID);
  if (!threads || copies.size === 0) return edges;
  const property = await getPropertyByKey(client, threads.id, "attachments");
  const definition = property ? await getRelationDefinitionByPropertyId(client, property.id) : null;
  if (!definition) return edges;
  for (const [original, copy] of copies) {
    for (const edge of await listRelationsForItem(client, definition.id, original)) {
      edges.push({ key: "attachments", threadItemId: otherSide(edge, original), targetId: copy });
    }
  }
  return edges;
}

/** Gives the kept thread of each of the owner's threads the edges to the tasks and files that are in the space. */
async function linkKeptThreadContent({ pool, transfer }: TransferRun): Promise<void> {
  const edges = await runInTenant(transfer.personalTenantId, () =>
    withTransaction(pool, async (client) => {
      const reached = await listThreadContentEdges(client, transfer.spaceTenantId);
      const { rows } = await client.query<{ id: string; item_id: string }>(
        "SELECT id, item_id FROM mail_threads WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[])",
        [reached.map((edge) => edge.threadItemId)],
      );
      const threadIds = new Map(rows.map((row) => [row.item_id, row.id]));
      return reached.flatMap(({ key, threadItemId, targetId }) => {
        const sourceThreadId = threadIds.get(threadItemId);
        return sourceThreadId === undefined ? [] : [{ key, sourceThreadId, targetId }];
      });
    }),
  );
  await linkKeptContentEdges(pool, {
    spaceId: transfer.spaceTenantId,
    userId: transfer.ownerUserId,
    role: addingRole(transfer),
    edges,
  });
}

/**
 * Adds every conversation of the project to the space as the owner, through the same add a member makes. A thread the
 * move cut from a project of the set has a link nobody asked for; adding it marks the link, so a repeated run takes
 * up only an add that did not finish.
 */
export const shareProjectMail: TransferStep = {
  name: "shareProjectMail",
  async run(run) {
    const { pool, transfer, hold, progress } = run;
    await runInTenant(transfer.personalTenantId, async () => {
      let after: MailThreadLink | null = null;
      for (;;) {
        const from: MailThreadLink | null = after;
        const links: (MailThreadLink & { pending: boolean })[] = await withTransaction(pool, async (client) => {
          await hold(client);
          const page = { after: from, limit: THREADS_PER_BATCH };
          return listUnaddedMailThreadPointers(client, transfer.spaceTenantId, page);
        });
        for (const link of links) await addLinkedThread(run, link);
        after = links.at(-1) ?? null;
        if (after === null) break;
        await progress();
      }
    });
    await linkKeptThreadContent(run);
  },
};
