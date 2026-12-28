// The edges of a kept thread to the tasks and files of its space.
import type { Pool, PoolClient } from "pg";
import { getPropertyByKey } from "../../chokePoint/propertiesStore.js";
import { createRelationIfAbsentWithClient } from "../../chokePoint/relationOps.js";
import { withTransaction } from "../../db/pool.js";
import { EMAILS_MODULE_ID, THREADS_MODULE_ID } from "../../seed/emailModuleKeys.js";
import { inKeptSpace } from "./sharedMailSpace.js";
import { listSharedMailSources } from "./sharedMailStore.js";
import { asSharedMailWriter } from "./sharedMailWriter.js";
import { lockKeptMail, requireSpaceDatabaseId } from "./spaceThreads.js";

export interface KeptContentEdge {
  /** `Threads.tasks` or `Threads.attachments`. */
  key: "tasks" | "attachments";
  /** The adder's thread the edge belongs to. */
  sourceThreadId: string;
  targetId: string;
}

async function linkKeptEdge(
  client: PoolClient,
  threadsDatabaseId: string,
  threadId: string,
  edge: KeptContentEdge,
): Promise<void> {
  const property = await getPropertyByKey(client, threadsDatabaseId, edge.key);
  if (!property) throw new Error(`Threads.${edge.key} is not seeded`);
  const { rows } = await client.query<{ item_id: string; target: boolean }>(
    `SELECT t.item_id, EXISTS (SELECT 1 FROM items i WHERE i.tenant_id = t.tenant_id AND i.id = $2
              AND i.deleted_at IS NULL) AS target
       FROM mail_threads t WHERE t.tenant_id = app_tenant_default() AND t.id = $1`,
    [threadId, edge.targetId],
  );
  const row = rows[0];
  if (row === undefined || !row.target) return;
  await createRelationIfAbsentWithClient(
    client,
    { relationPropertyId: property.id, callerItemId: row.item_id, targetItemId: edge.targetId },
    // `Threads.attachments` is the mail's own.
    { ownerProcess: EMAILS_MODULE_ID },
  );
}

/** Gives the kept thread of each of the adder's threads its edges; a thread or a target that is gone is left out. */
export async function linkKeptContentEdges(
  pool: Pool,
  input: { spaceId: string; userId: string; role: "owner" | "editor"; edges: readonly KeptContentEdge[] },
): Promise<void> {
  const { spaceId, userId, role, edges } = input;
  if (edges.length === 0) return;
  await inKeptSpace(spaceId, userId, role, () =>
    withTransaction(pool, (client) =>
      asSharedMailWriter(async () => {
        await lockKeptMail(client);
        const threadsDatabaseId = await requireSpaceDatabaseId(client, THREADS_MODULE_ID);
        const kept = await listSharedMailSources(client, {
          userId,
          sourceThreadIds: edges.map((edge) => edge.sourceThreadId),
        });
        for (const edge of edges) {
          const threadId = kept.find((row) => row.sourceThreadId === edge.sourceThreadId)?.threadId;
          if (threadId === undefined) continue;
          await linkKeptEdge(client, threadsDatabaseId, threadId, edge);
        }
      }),
    ),
  );
}
