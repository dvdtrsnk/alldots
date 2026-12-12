// Write hooks keeping People `lastContact` current. Each only queues the recompute inside the triggering write's
// transaction, so the job commits or rolls back with it; the recompute reads committed sources later.
import type { ItemDeleteHook, ItemRestoreHook, ItemUpdateHook, RelationEdgeChangedHook } from "../chokePoint/hooks.js";
import type { DatabaseRow } from "../types.js";
import { EMAILS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { EVENTS_MODULE_ID, PEOPLE_MODULE_ID, TRANSCRIPTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  enqueueLinkedPeopleLastContactRecompute,
  enqueuePersonLastContactRecompute,
  findLastContactSourceRelation,
} from "./lastContact.js";

const SOURCE_MODULE_IDS: ReadonlySet<string> = new Set([EVENTS_MODULE_ID, EMAILS_MODULE_ID, TRANSCRIPTS_MODULE_ID]);

function isSourceDatabase(database: DatabaseRow): boolean {
  return database.system && database.ownerModuleId !== null && SOURCE_MODULE_IDS.has(database.ownerModuleId);
}

function isPeopleDatabase(database: DatabaseRow): boolean {
  return database.system && database.ownerModuleId === PEOPLE_MODULE_ID;
}

/** Enqueues the person on the People side of a source relation edge that was written or deleted. */
export const peopleLastContactEdgeChangedHook: RelationEdgeChangedHook = async (context) => {
  const relation = await findLastContactSourceRelation(context.client, context.relationDefinitionId);
  if (!relation) return;
  await enqueuePersonLastContactRecompute(context.client, relation.personSide === "b" ? context.itemB : context.itemA);
};

/** An Event's start is its date-only `date` plus `timeFrom`, so `timeFrom` counts for Events. */
export const peopleLastContactItemUpdateHook: ItemUpdateHook = async ({ client, database, item, propertiesPatch }) => {
  if (!isSourceDatabase(database)) return;
  const datePatched =
    Object.hasOwn(propertiesPatch, "date") ||
    (database.ownerModuleId === EVENTS_MODULE_ID && Object.hasOwn(propertiesPatch, "timeFrom"));
  if (!datePatched) return;
  await enqueueLinkedPeopleLastContactRecompute(client, item.id);
};

export const peopleLastContactItemDeleteHook: ItemDeleteHook = async ({ client, database, item }) => {
  if (!isSourceDatabase(database)) return;
  await enqueueLinkedPeopleLastContactRecompute(client, item.id);
};

/**
 * A restored source returns to the people it names. A restored person is recomputed too: the recompute a write queues
 * skips a trashed person, so a source that changed while the person was in the trash (an Event or an edge written
 * meanwhile) left the stored value as it was. The recompute the switch of an app module queues writes a trashed person
 * itself, so a hidden source's date does not stay readable in the Trash.
 */
export const peopleLastContactItemRestoreHook: ItemRestoreHook = async ({ client, database, item }) => {
  if (isPeopleDatabase(database)) {
    await enqueuePersonLastContactRecompute(client, item.id);
    return;
  }
  if (!isSourceDatabase(database)) return;
  await enqueueLinkedPeopleLastContactRecompute(client, item.id);
};
