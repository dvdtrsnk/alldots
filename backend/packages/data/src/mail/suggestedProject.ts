// The shared project a thread was not given to: `Threads.suggestedProject`, written by the thread project triage and
// read by the mail routes.
import type { PoolClient } from "pg";
import { z } from "zod";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getRelationDefinitionByPropertyId, listRelationsForItems } from "../chokePoint/relationsStore.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { THREADS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { getActiveSpaceMembership } from "../tenancy/membershipsStore.js";
import { getTenantUserId } from "../auth/usersStore.js";
import { listMailThreadLinks } from "../projectTransfer/personalSpaceLinksStore.js";

export const SUGGESTED_PROJECT_PROPERTY_KEY = "suggestedProject";

const suggestedProjectSchema = z.object({ projectId: z.uuid(), spaceId: z.uuid() });

export type MailThreadSuggestedProject = z.infer<typeof suggestedProjectSchema>;

/**
 * The suggestions the threads still offer, by thread id. A thread offers none once it has a project, of its own or of a
 * space, or once its user may no longer add mail to the space, which the end of the sharing is too.
 */
export async function readMailThreadSuggestedProjects(
  client: PoolClient,
  threadIds: readonly string[],
): Promise<Map<string, MailThreadSuggestedProject>> {
  const found = new Map<string, MailThreadSuggestedProject>();
  const threads = await getDatabaseByModuleId(client, THREADS_MODULE_ID);
  if (!threads || threadIds.length === 0) return found;
  const { rows } = await client.query<{ thread_id: string; item_id: string; suggestion: unknown }>(
    `SELECT t.id AS thread_id, i.id AS item_id, i.properties -> $3 AS suggestion
       FROM mail_threads t
       JOIN items i ON i.tenant_id = t.tenant_id AND i.id = t.item_id AND i.database_id = $2
      WHERE t.tenant_id = app_tenant_default() AND t.id = ANY($1::uuid[]) AND i.properties ? $3`,
    [threadIds, threads.id, SUGGESTED_PROJECT_PROPERTY_KEY],
  );
  const stored = rows.flatMap((row) => {
    const parsed = suggestedProjectSchema.safeParse(row.suggestion);
    return parsed.success ? [{ threadId: row.thread_id, itemId: row.item_id, suggestion: parsed.data }] : [];
  });
  if (stored.length === 0) return found;
  const userId = await getTenantUserId(client);
  if (userId === null) return found;
  const itemIds = stored.map((entry) => entry.itemId);
  const placed = new Set((await listMailThreadLinks(client, { threadItemIds: itemIds })).map((l) => l.threadItemId));
  const property = await getPropertyByKey(client, threads.id, "project");
  const definition = property ? await getRelationDefinitionByPropertyId(client, property.id) : null;
  if (definition) {
    for (const edge of await listRelationsForItems(client, definition.id, itemIds)) {
      placed.add(edge.itemA);
      placed.add(edge.itemB);
    }
  }
  const mayAdd = new Map<string, boolean>();
  for (const { threadId, itemId, suggestion } of stored) {
    if (placed.has(itemId)) continue;
    let allowed = mayAdd.get(suggestion.spaceId);
    if (allowed === undefined) {
      const role = (await getActiveSpaceMembership(client, suggestion.spaceId, userId))?.role;
      allowed = role === "owner" || role === "editor";
      mayAdd.set(suggestion.spaceId, allowed);
    }
    if (allowed) found.set(threadId, suggestion);
  }
  return found;
}
