// What in a person's own tenant points from a mail thread to a shared project: the thread's links to it, the people and
// companies of theirs that have a copy or a pointer there, and the mail signals parked for it. The space is not read,
// so a shared project counts whatever its status. A thread one of these points at is given to no personal project.
import type { PoolClient } from "pg";
import { z } from "zod";
import { getTenantKind } from "../auth/usersStore.js";
import { getDatabaseByKey } from "../chokePoint/databasesStore.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { getRelationDefinitionByPropertyId, listRelationsForItem, otherSide } from "../chokePoint/relationsStore.js";
import { listParkedRows } from "../projectTransfer/parkedRowsStore.js";
import { listMailThreadLinks } from "../projectTransfer/personalSpaceLinksStore.js";
import { THREADS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { COMPANIES_MODULE_ID, PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { memberSpaceIds } from "./mailThreadSpaceLinksStore.js";
import {
  EMPTY_MAIL_SIGNALS,
  signalGroupsMatchingMailThread,
  type MailSignalGroup,
  type PersonMailAddress,
} from "./projectMailSignals.js";
import { mailThreadIdOfItem, webHost } from "./threadLinkRules.js";

const entryRow = z.object({
  space_id: z.uuid(),
  item_id: z.uuid(),
  module_id: z.enum([PEOPLE_MODULE_ID, COMPANIES_MODULE_ID]),
  web: z.string().nullable(),
});

type Entry = z.infer<typeof entryRow>;

/**
 * The person's live people and companies that stand in one of the spaces: by the copy the move or they made of them
 * there, or by a pointer between them and a project of it.
 */
async function listEntriesOfSpaces(client: PoolClient, spaceIds: readonly string[]): Promise<Entry[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `WITH entry (space_id, item_id) AS (
       SELECT space_tenant_id, original_id FROM project_transfer_copies
        WHERE tenant_id = app_tenant_default() AND kind IN ('person', 'company')
       UNION
       SELECT item_b_tenant_id, item_a FROM personal_space_links
        WHERE tenant_id = app_tenant_default() AND item_a_tenant_id = tenant_id AND relation_key = 'projects'
       UNION
       SELECT item_a_tenant_id, item_b FROM personal_space_links
        WHERE tenant_id = app_tenant_default() AND item_b_tenant_id = tenant_id AND relation_key = 'projects'
     )
     SELECT entry.space_id, i.id AS item_id, d.owner_module_id AS module_id, i.properties ->> 'web' AS web
       FROM entry
       JOIN items i ON i.tenant_id = app_tenant_default() AND i.id = entry.item_id AND i.deleted_at IS NULL
       JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
        AND d.system AND d.owner_module_id = ANY($2::text[])
      WHERE entry.space_id = ANY($1::uuid[])`,
    [spaceIds, [PEOPLE_MODULE_ID, COMPANIES_MODULE_ID]],
  );
  return rows.map((row) => entryRow.parse(row));
}

async function peopleAddresses(client: PoolClient, personIds: readonly string[]): Promise<PersonMailAddress[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT item_id, email FROM person_email_index
      WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[])`,
    [personIds],
  );
  return z
    .array(z.object({ item_id: z.uuid(), email: z.string() }))
    .parse(rows)
    .map((row) => ({ personId: row.item_id, name: "", address: row.email }));
}

async function signalGroupOfSpace(
  client: PoolClient,
  spaceId: string,
  entries: readonly Entry[],
): Promise<MailSignalGroup> {
  const parked = await listParkedRows(client, spaceId, "project_mail_signals");
  const own = entries.filter((entry) => entry.space_id === spaceId);
  const hosts = own.flatMap((entry) => (entry.module_id === COMPANIES_MODULE_ID ? (webHost(entry.web) ?? []) : []));
  return {
    id: spaceId,
    signals: {
      ...EMPTY_MAIL_SIGNALS,
      domains: [...hosts, ...parked.flatMap((row) => row.domains)],
      addresses: parked.flatMap((row) => row.addresses),
      keywords: parked.flatMap((row) => row.keywords),
    },
    people: await peopleAddresses(
      client,
      own.flatMap((entry) => (entry.module_id === PEOPLE_MODULE_ID ? [entry.item_id] : [])),
    ),
  };
}

async function companyIdsOfThread(client: PoolClient, threadItemId: string): Promise<string[]> {
  const threads = await getDatabaseByKey(client, THREADS_MODULE_ID);
  const property = threads ? await getPropertyByKey(client, threads.id, "company") : null;
  const definition = property ? await getRelationDefinitionByPropertyId(client, property.id) : null;
  if (!definition) return [];
  return (await listRelationsForItem(client, definition.id, threadItemId)).map((edge) => otherSide(edge, threadItemId));
}

/**
 * The spaces of the tenant's user's active memberships that the thread points at, in id order. Empty outside a personal
 * tenant.
 */
export async function sharedSpacesOfThread(client: PoolClient, threadItemId: string): Promise<string[]> {
  if ((await getTenantKind(client)) !== "personal") return [];
  const member = await memberSpaceIds(client);
  if (member.size === 0) return [];
  const spaceIds = [...member];
  const found = new Set(
    (await listMailThreadLinks(client, { threadItemIds: [threadItemId] })).map((link) => link.spaceId),
  );
  const entries = await listEntriesOfSpaces(client, spaceIds);
  const companies = new Set(await companyIdsOfThread(client, threadItemId));
  for (const entry of entries) if (companies.has(entry.item_id)) found.add(entry.space_id);
  const threadId = await mailThreadIdOfItem(client, threadItemId);
  if (threadId !== null) {
    const groups: MailSignalGroup[] = [];
    for (const spaceId of spaceIds) groups.push(await signalGroupOfSpace(client, spaceId, entries));
    for (const spaceId of await signalGroupsMatchingMailThread(client, threadId, groups)) found.add(spaceId);
  }
  return [...found].filter((spaceId) => member.has(spaceId)).sort();
}

async function holdsProject(client: PoolClient, threadItemId: string, projectId: string): Promise<boolean> {
  const threads = await getDatabaseByKey(client, THREADS_MODULE_ID);
  const property = threads ? await getPropertyByKey(client, threads.id, "project") : null;
  const definition = property ? await getRelationDefinitionByPropertyId(client, property.id) : null;
  if (!definition) return false;
  return (await listRelationsForItem(client, definition.id, threadItemId)).some(
    (edge) => otherSide(edge, threadItemId) === projectId,
  );
}

/**
 * Whether a rule may not give the thread the personal project: a shared project is pointed to as well. A project the
 * thread already holds stays, so nothing is taken away from a thread sorted before.
 */
export async function blockedBySharedProject(
  client: PoolClient,
  threadItemId: string,
  projectId: string,
): Promise<boolean> {
  if ((await sharedSpacesOfThread(client, threadItemId)).length === 0) return false;
  return !(await holdsProject(client, threadItemId, projectId));
}
