// The value links of a returned project that were parked, or got a parked source back. A link overwrites nothing that was
// typed while the project was shared: one whose value is no longer what its sources give is broken by the user.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { breakOnValueLinks, listValueLinkSourcesByLinkIds } from "../chokePoint/valueLinksStore.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import {
  enqueueLinkPropagation,
  readTargetValues,
  resolveResolverTarget,
  sourceUnion,
} from "../valueLinks/linkPropagation.js";
import { loadLinkRules, resolveLinkRule } from "../valueLinks/linkRuleCatalog.js";
import { loadResolverLinkRules } from "../valueLinks/linkResolver.js";
import type { ParkedRow } from "./parkedRowsStore.js";
import type { RestoredLinks } from "./restoreParked.js";

/** Call once the edges are in, which a rule may read. */
export async function settleReturnedValueLinks(client: PoolClient, links: RestoredLinks): Promise<void> {
  for (const link of links.parked) {
    if (link.state !== "on" || (await givesItsValue(client, link))) continue;
    await breakOnValueLinks(client, { itemId: link.item_id, propertyKeys: [link.property_key], brokenBy: "user" });
  }
  const ids = [...new Set(links.sources.map((source) => source.link_id))];
  if (ids.length === 0) return;
  const { rows } = await client.query<{ id: string; rule_key: string }>(
    "SELECT id, rule_key FROM value_links WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND state = 'on'",
    [ids],
  );
  for (const link of rows) {
    const source = links.sources.find((entry) => entry.link_id === link.id && entry.source_item_id !== null);
    if (source?.source_item_id) await enqueueLinkPropagation(client, link.rule_key, source.source_item_id, 1);
  }
}

/**
 * Whether the value of the linked property is what the sources of the link give. A link of a rule that no longer
 * exists is written by nothing, so it stays as it was.
 */
async function givesItsValue(client: PoolClient, link: ParkedRow<"value_links">): Promise<boolean> {
  const rule = (await loadLinkRules()).find((entry) => entry.key === link.rule_key);
  if (rule) {
    const resolved = await resolveLinkRule(client, rule);
    if (!resolved) return false;
    // A trashed item reads as empty, and nothing could be typed into it.
    const item = await getItemById(client, resolved.targetDatabase.id, link.item_id);
    if (!item || item.deletedAt) return true;
    const sources = await listValueLinkSourcesByLinkIds(client, [link.id]);
    const ids = sources.flatMap((source) =>
      source.kind === "item" && source.sourcePropertyKey === rule.source.propertyKey ? [source.sourceItemId] : [],
    );
    return sameValues(await readTargetValues(client, resolved, link.item_id), await sourceUnion(client, resolved, ids));
  }
  const resolverRule = (await loadResolverLinkRules()).find((entry) => entry.key === link.rule_key);
  const target = resolverRule && (await resolveResolverTarget(client, resolverRule));
  if (!resolverRule) return true;
  if (!target) return false;
  const item = await getItemById(client, target.targetDatabase.id, link.item_id);
  if (!item || item.deletedAt) return true;
  const { values } = await resolverRule.resolver.resolve(client, link.item_id);
  return sameValues(await readTargetValues(client, target, link.item_id), values);
}

function sameValues(current: readonly unknown[], given: readonly unknown[]): boolean {
  return (
    current.length === given.length && current.every((entry) => given.some((other) => isDeepStrictEqual(entry, other)))
  );
}
