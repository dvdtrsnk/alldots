// The links that say from where an item took a value over. One of a moved item goes along with its sources in the
// project; a source that stays is parked, and a link of an item that stays forgets the sources that move.
import type { PoolClient } from "pg";
import { enqueueLinkPropagation } from "../../valueLinks/linkPropagation.js";
import { assertUnreferenced, insertRows, takeRows } from "../movedRows.js";
import type { TransferHalf } from "../moveBetweenOwnTenants.js";
import { parkTakenRows } from "../parkedRowsStore.js";
import type { ProjectSet } from "../projectSet.js";

export interface TakenValueLinks {
  links: readonly string[];
  sources: readonly string[];
}

const LINKS_OF_MOVED =
  "SELECT id FROM value_links WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[])";
/** A link that is followed and has no source left; one the owner ended needs none. */
const FOLLOWS_NOTHING = `x.state = 'on' AND NOT EXISTS (
  SELECT 1 FROM value_link_sources source WHERE source.tenant_id = x.tenant_id AND source.link_id = x.id)`;

export async function takeValueLinks({ client, transfer }: TransferHalf, set: ProjectSet): Promise<TakenValueLinks> {
  const space = transfer.spaceTenantId;
  const params = [set.itemIds];
  await client.query(
    `SELECT id FROM value_links x WHERE x.tenant_id = app_tenant_default()
        AND (x.item_id = ANY($1::uuid[]) OR x.id IN (
          SELECT link_id FROM value_link_sources WHERE tenant_id = app_tenant_default() AND source_item_id = ANY($1::uuid[])))
      ORDER BY id FOR UPDATE`,
    params,
  );

  const stayingIds = await readFollowersOfMoved(client, set.itemIds);
  await parkTakenRows(
    client,
    space,
    "value_link_sources",
    "source_item_id",
    "x.source_item_id = ANY($1::uuid[]) AND x.link_id = ANY($2::uuid[])",
    [set.itemIds, stayingIds],
  );
  await propagateFromRemainingSources(client, stayingIds);
  await parkTakenRows(client, space, "value_links", null, `x.id = ANY($1::uuid[]) AND ${FOLLOWS_NOTHING}`, [
    stayingIds,
  ]);

  await parkTakenRows(
    client,
    space,
    "value_link_sources",
    null,
    `x.link_id IN (${LINKS_OF_MOVED}) AND (x.source_item_id IS NULL OR NOT x.source_item_id = ANY($1::uuid[]))`,
    params,
  );
  await parkTakenRows(
    client,
    space,
    "value_links",
    "item_id",
    `x.item_id = ANY($1::uuid[]) AND ${FOLLOWS_NOTHING}`,
    params,
  );
  const sources = await takeRows(client, "value_link_sources", `x.link_id IN (${LINKS_OF_MOVED})`, params);
  const { rows: links } = await client.query<{ id: string }>(LINKS_OF_MOVED, params);
  await assertUnreferenced(
    client,
    "value_links",
    links.map((row) => row.id),
  );
  return { links: await takeRows(client, "value_links", "x.item_id = ANY($1::uuid[])", params), sources };
}

/** The links of items that stay which take something over from the moved ones, locked. */
export async function readFollowersOfMoved(client: PoolClient, itemIds: readonly string[]): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM value_links x WHERE x.tenant_id = app_tenant_default() AND NOT x.item_id = ANY($1::uuid[])
        AND x.id IN (SELECT link_id FROM value_link_sources
          WHERE tenant_id = app_tenant_default() AND source_item_id = ANY($1::uuid[]))
      ORDER BY id FOR UPDATE`,
    [itemIds],
  );
  return rows.map((row) => row.id);
}

/** Recomputes the values of the followed links among these from the sources they have left. */
export async function propagateFromRemainingSources(client: PoolClient, linkIds: readonly string[]): Promise<void> {
  const { rows } = await client.query<{ rule_key: string; source_item_id: string }>(
    `SELECT DISTINCT ON (link.id) link.rule_key, source.source_item_id
       FROM value_links link
       JOIN value_link_sources source ON source.tenant_id = link.tenant_id AND source.link_id = link.id
      WHERE link.tenant_id = app_tenant_default() AND link.id = ANY($1::uuid[]) AND link.state = 'on'
        AND source.source_item_id IS NOT NULL
      ORDER BY link.id, source.id`,
    [linkIds],
  );
  for (const link of rows) await enqueueLinkPropagation(client, link.rule_key, link.source_item_id, 1);
}

export async function insertValueLinks(client: PoolClient, taken: TakenValueLinks): Promise<void> {
  await insertRows(client, "value_links", taken.links);
  await insertRows(client, "value_link_sources", taken.sources);
}
