// The notifications of a shared project's owner around a move: an unread one that opens a moved item points to where the
// item is, and one that reported something of a run does not stay open or get sent again.
import type { PoolClient } from "pg";
import { z } from "zod";
import { resolveNotificationsBySource } from "../../notifications/notificationsStore.js";
import { logger } from "../logger.js";

/** An unread notification `n` of user `$1` whose link names one of the items `$2`. */
const OPENS_ITEM_SQL = `n.tenant_id = app_tenant_default() AND n.user_id = $1 AND n.read_at IS NULL
  AND n.resolved_at IS NULL
  AND EXISTS (SELECT 1 FROM unnest($2::text[]) AS item (id) WHERE n.link_href LIKE '%' || item.id || '%')`;

/** Resolves what the drift findings of the projects reported: the findings do not move. */
export async function resolveDriftNotifications(client: PoolClient, projectItemIds: readonly string[]): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM agent_guidance_drift_findings
      WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[])`,
    [projectItemIds],
  );
  for (const finding of rows) {
    await resolveNotificationsBySource(client, { sourceTable: "agent_guidance_drift_findings", sourceId: finding.id });
  }
}

/** In the tenant the project leaves for a space: what opens a moved item names the space it is in from now on. */
export async function pointNotificationsToSpace(
  client: PoolClient,
  input: { ownerUserId: string; itemIds: readonly string[]; spaceTenantId: string },
): Promise<void> {
  await client.query(
    `UPDATE notifications n
        SET link_href = n.link_href || CASE WHEN strpos(n.link_href, '?') > 0 THEN '&' ELSE '?' END || 'space=' || $3::text
      WHERE ${OPENS_ITEM_SQL}`,
    [input.ownerUserId, input.itemIds, input.spaceTenantId],
  );
}

const notificationSchema = z.object({
  user_id: z.uuid(),
  kind: z.string(),
  title: z.string(),
  link_href: z.string(),
  source_table: z.string(),
  source_id: z.string(),
  transition_instance: z.string(),
  created_at: z.string(),
  payload: z.record(z.string(), z.unknown()),
  body: z.string().nullable(),
});

/** The space's unread notifications of its owner that open a returning item, as JSON text. */
export async function readSpaceNotifications(
  client: PoolClient,
  ownerUserId: string,
  itemIds: readonly string[],
): Promise<string[]> {
  const { rows } = await client.query<{ row: string }>(
    `SELECT to_jsonb(n)::text AS row FROM notifications n WHERE ${OPENS_ITEM_SQL} ORDER BY n.created_at, n.id`,
    [ownerUserId, itemIds],
  );
  return rows.map((row) => row.row);
}

/**
 * In the owner's tenant: what named the space for something that left it names none any more, and what the space reported
 * is here. Nothing is pushed for it again. `leftItemIds` is `null` where the space ends and everything left it.
 */
export async function bringNotifications(
  client: PoolClient,
  spaceTenantId: string,
  spaceRows: readonly string[],
  leftItemIds: readonly string[] | null,
): Promise<void> {
  const { rowCount: unnamed } = await client.query(
    `UPDATE notifications n SET link_href = regexp_replace(n.link_href, '[?&]space=' || $1, '')
      WHERE n.tenant_id = app_tenant_default() AND strpos(n.link_href, 'space=' || $1) > 0
        AND ($2::text[] IS NULL
          OR EXISTS (SELECT 1 FROM unnest($2::text[]) AS item (id) WHERE n.link_href LIKE '%' || item.id || '%'))`,
    [spaceTenantId, leftItemIds],
  );
  logger.info({ step: "notificationLinks", unnamed }, "project_transfer_agent");
  for (const text of spaceRows) {
    const row = notificationSchema.parse(JSON.parse(text));
    const linkHref = row.link_href.replace(new RegExp(`[?&]space=${spaceTenantId}`), "");
    await client.query(
      `INSERT INTO notifications
         (user_id, kind, title, link_href, source_table, source_id, transition_instance, created_at, payload, body)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (tenant_id, user_id, source_table, source_id, kind, transition_instance) DO NOTHING`,
      [
        row.user_id,
        row.kind,
        row.title,
        linkHref,
        row.source_table,
        row.source_id,
        row.transition_instance,
        row.created_at,
        row.payload,
        row.body,
      ],
    );
  }
}

/** What the space reported about the items that left it, which the owner now has with them. */
export async function deleteSpaceNotifications(
  client: PoolClient,
  ownerUserId: string,
  itemIds: readonly string[],
): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT n.id FROM notifications n WHERE ${OPENS_ITEM_SQL} ORDER BY n.id FOR UPDATE`,
    [ownerUserId, itemIds],
  );
  const ids = rows.map((row) => row.id);
  // A pushed notification is named by its deliveries.
  const deliveries = await client.query(
    "DELETE FROM push_deliveries WHERE tenant_id = app_tenant_default() AND notification_id = ANY($1::uuid[])",
    [ids],
  );
  const { rowCount } = await client.query(
    "DELETE FROM notifications WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
    [ids],
  );
  logger.info(
    { step: "leftNotifications", deleted: rowCount, deliveries: deliveries.rowCount },
    "project_transfer_agent",
  );
}
