import { ChokePointError, ConflictError, itemShownTo, PERSON_READER, withTransaction } from "@alldots/data";
import type { ItemRow, ItemValueLinks } from "@alldots/data";
import type { Item, ItemRelationTarget } from "@alldots/shared";
import type { Pool } from "pg";
import { isVersionConflictDetails } from "./errorContract.js";
import { toItemEnvelopesOn, type ItemEnvelope } from "./itemEnvelope.js";

// The two ways in which the edge turns a stored row into an answer. Both read as the signed-in person, so they must
// run in the tenant scope in which the handler ran. Projecting a row that is projected already changes nothing.

/** `item` as the person may read it, in the item envelope. */
export async function toShownItemEnvelope(
  pool: Pool,
  item: ItemRow & {
    derived?: Item["derived"];
    automation?: Item["automation"];
    links?: ItemValueLinks;
    relations?: Record<string, ItemRelationTarget[]>;
    relationsTruncated?: string[];
  },
): Promise<ItemEnvelope> {
  const [envelope] = await withTransaction(pool, async (client) =>
    toItemEnvelopesOn(client, [await itemShownTo(client, PERSON_READER, item)]),
  );
  if (envelope === undefined) throw new Error("toItemEnvelopesOn returned no envelope for one item");
  return envelope;
}

/** A version conflict of an item with that item as the person may read it; any other error as it is. */
export async function conflictAsShown(pool: Pool, error: unknown): Promise<unknown> {
  if (!(error instanceof ChokePointError) || error.code !== "version_conflict") return error;
  const { details } = error;
  if (!isVersionConflictDetails(details)) return error;
  const current = await withTransaction(pool, (client) => itemShownTo(client, PERSON_READER, details.current));
  return new ConflictError(error.message, { ...details, current });
}
