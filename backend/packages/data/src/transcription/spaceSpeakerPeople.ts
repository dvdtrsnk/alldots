import type { PoolClient } from "pg";
import { getTenantKind } from "../auth/usersStore.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { ItemRow } from "../types.js";

/** The most people one transcript's speakers are matched against, so a large People database stays one bounded prompt. */
const SPACE_SPEAKER_PEOPLE_LIMIT = 200;

/**
 * The live People a speaker of a transcript in a space may be mapped to: an event's people are personal, so a space
 * offers its own People. `null` in a personal tenant, which offers the linked Event's participants instead.
 */
export async function listSpaceSpeakerPeople(client: PoolClient): Promise<ItemRow[] | null> {
  if ((await getTenantKind(client)) !== "space") return null;
  const people = await getDatabaseByModuleId(client, PEOPLE_MODULE_ID);
  if (!people) return [];
  return (await itemsStore.listItems(client, people.id, { limit: SPACE_SPEAKER_PEOPLE_LIMIT })).items;
}
