// Write hooks of the people and companies a shared project copies. After a write of an original they queue its copies and
// forget what a return wrote there that is gone now; before a write of a person's companies they lock the person, as the
// reader of a copy does. All inside the write's transaction. A space has no rows of copies or returned values.
import type {
  ItemRestoreHook,
  ItemUpdateHook,
  RelationEdgeChangedHook,
  RelationEdgeDeleteHook,
  RelationEdgeWriteHook,
} from "../chokePoint/hooks.js";
import type { PoolClient } from "pg";
import type { DatabaseRow } from "../types.js";
import { COMPANIES_MODULE_ID, PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { hasFollowedOriginals } from "./copiesStore.js";
import { pruneReturnedCompanies, pruneReturnedValues } from "./returnedValuesStore.js";
import { queueCopiesOfWrittenItems } from "./sharedCopyQueue.js";

function holdsOriginals(database: DatabaseRow): boolean {
  return (
    database.system && (database.ownerModuleId === PEOPLE_MODULE_ID || database.ownerModuleId === COMPANIES_MODULE_ID)
  );
}

export const sharedCopyItemUpdateHook: ItemUpdateHook = async ({ client, database, item }) => {
  if (!holdsOriginals(database)) return;
  await pruneReturnedValues(client, item.id);
  await queueCopiesOfWrittenItems(client, [item.id]);
};

/** An original that comes back from the trash is followed again. */
export const sharedCopyItemRestoreHook: ItemRestoreHook = async ({ client, database, item }) => {
  if (!holdsOriginals(database)) return;
  // A value may have left it while it lay in the trash.
  await pruneReturnedValues(client, item.id);
  await queueCopiesOfWrittenItems(client, [item.id]);
};

/** A company linked to or unlinked from a person. */
export const sharedCopyEdgeChangedHook: RelationEdgeChangedHook = async ({ client, itemA, itemB }) => {
  await pruneReturnedCompanies(client, [itemA, itemB]);
  if (!(await hasFollowedOriginals(client))) return;
  await queueCopiesOfWrittenItems(client, [itemA, itemB]);
};

/** Locks the person of a link between a person and a company; nothing for any other two items. */
async function lockLinkedPerson(client: PoolClient, first: string, second: string): Promise<void> {
  if (!(await hasFollowedOriginals(client))) return;
  await client.query(
    `SELECT person.id FROM items person
       JOIN databases pd ON pd.tenant_id = person.tenant_id AND pd.id = person.database_id
            AND pd.system AND pd.owner_module_id = $3
       JOIN items company ON company.tenant_id = person.tenant_id AND company.id IN ($1, $2)
       JOIN databases cd ON cd.tenant_id = company.tenant_id AND cd.id = company.database_id
            AND cd.system AND cd.owner_module_id = $4
      WHERE person.tenant_id = app_tenant_default() AND person.id IN ($1, $2)
        FOR NO KEY UPDATE OF person`,
    [first, second, PEOPLE_MODULE_ID, COMPANIES_MODULE_ID],
  );
}

export const sharedCopyEdgeWriteHook: RelationEdgeWriteHook = ({ client, callerItemId, targetItemId }) =>
  lockLinkedPerson(client, callerItemId, targetItemId);

export const sharedCopyEdgeDeleteHook: RelationEdgeDeleteHook = ({ client, callerItemId, targetItemId }) =>
  lockLinkedPerson(client, callerItemId, targetItemId);
