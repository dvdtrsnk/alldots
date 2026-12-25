// The Event of a shared project an Invitations item of the user's stands for: the owner's own, by their
// `shared_event_mail` or the pointer the move left, and another member's by a pointer made when they answer the meeting,
// so no second Event is made for them.
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem } from "@alldots/shared";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { getRelationDefinitionByPropertyId, listRelationsForItem } from "../chokePoint/relationsStore.js";
import { withTransaction } from "../db/pool.js";
import { normalizeEmailAddress } from "../mail/personEmailIndexStore.js";
import { INVITATIONS_MODULE_ID } from "../seed/invitationsKeys.js";
import { getTenantUserId } from "../auth/usersStore.js";
import { getActiveSpaceMembership, listActiveSpaceMemberships } from "../tenancy/membershipsStore.js";
import { getTenantStatus } from "../tenancy/tenantsStore.js";
import { findMailMeetings } from "../calendar/eventCalendarFactsStore.js";
import { inSharedSpace } from "../calendar/sharedEventMailSpace.js";
import { findSharedEventMailByInvitation } from "../calendar/sharedEventMailStore.js";
import { readSidesA } from "./parts/edges.js";
import { insertPersonalSpaceLinks } from "./personalSpaceLinksStore.js";

export interface ProjectEvent {
  spaceId: string;
  eventId: string;
}

/** The relation of an Invitations item to its Event, as a pointer names it. */
async function readEventRelation(client: PoolClient): Promise<{ databaseKey: string; relationKey: string } | null> {
  const invitations = await getDatabaseByModuleId(client, INVITATIONS_MODULE_ID);
  const property = invitations === null ? null : await getPropertyByKey(client, invitations.id, "event");
  const definition = property === null ? null : await getRelationDefinitionByPropertyId(client, property.id);
  if (definition === null) return null;
  return (await readSidesA(client, [definition.id])).get(definition.id) ?? null;
}

/** The pointer of the invitation in the tenant in scope to an Event of a space, live or not. */
async function readPointer(client: PoolClient, invitationItemId: string): Promise<ProjectEvent | null> {
  const relation = await readEventRelation(client);
  if (relation === null) return null;
  const { rows } = await client.query<{ space_id: string; event_id: string }>(
    `SELECT item_b_tenant_id AS space_id, item_b AS event_id FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND item_a = $1 AND item_a_tenant_id = tenant_id
        AND database_key = $2 AND relation_key = $3 AND item_b_tenant_id <> tenant_id`,
    [invitationItemId, relation.databaseKey, relation.relationKey],
  );
  const [row] = rows;
  return row === undefined ? null : { spaceId: row.space_id, eventId: row.event_id };
}

/**
 * The project Event the invitation stands for, in an `active` space; `found` is the one `findProjectMeeting` read for a
 * member, which gets its pointer here. `null` for any other invitation.
 */
export async function takeProjectEventOfInvitation(
  client: PoolClient,
  invitationItemId: string,
  found: ProjectEvent | null,
): Promise<ProjectEvent | null> {
  const row = await findSharedEventMailByInvitation(client, invitationItemId);
  const stored =
    row === null ? await readPointer(client, invitationItemId) : { spaceId: row.spaceId, eventId: row.eventId };
  if (stored !== null) {
    // A member who left answers in their own calendar again; the owner of the mail keeps the project's Event.
    const userId = row === null ? await getTenantUserId(client) : null;
    if (userId !== null && (await getActiveSpaceMembership(client, stored.spaceId, userId)) === null) return null;
    return (await getTenantStatus(client, stored.spaceId)) === "active" ? stored : null;
  }
  const relation = found === null ? null : await readEventRelation(client);
  if (found === null || relation === null) return null;
  const tenant = await client.query<{ id: string }>("SELECT app_tenant_default() AS id");
  const personalId = tenant.rows[0]?.id;
  if (personalId === undefined) throw new Error("The invitation is read in no tenant");
  await insertPersonalSpaceLinks(client, [
    {
      id: randomUUID(),
      ...relation,
      itemATenantId: personalId,
      itemA: invitationItemId,
      itemBTenantId: found.spaceId,
      itemB: found.eventId,
      metadata: "{}",
    },
  ]);
  return found;
}

/**
 * The Event of a project of a space the user is a member of that their invitation's UID and organizer name, when the
 * invitation has no Event and no pointer yet. Called in the user's personal tenant with no transaction open.
 */
export async function findProjectMeeting(
  pool: Pool,
  userId: string,
  invitationItemId: string,
): Promise<ProjectEvent | null> {
  const invitation = await withTransaction(pool, async (client) => {
    const invitations = await getDatabaseByModuleId(client, INVITATIONS_MODULE_ID);
    const item = invitations === null ? null : await getItemById(client, invitations.id, invitationItemId);
    if (item === null || item.deletedAt !== null) return null;
    const property = await getPropertyByKey(client, item.databaseId, "event");
    const definition = property === null ? null : await getRelationDefinitionByPropertyId(client, property.id);
    if (definition !== null && (await listRelationsForItem(client, definition.id, item.id)).length > 0) return null;
    if ((await readPointer(client, item.id)) !== null) return null;
    const { uid, organizerEmail } = item.properties;
    return typeof uid === "string" && typeof organizerEmail === "string"
      ? { uid, organizer: normalizeEmailAddress(organizerEmail) }
      : null;
  });
  if (invitation === null) return null;
  const spaces = await runDetachedAsSystem("project-meeting", () => listActiveSpaceMemberships(pool, userId));
  for (const { tenantId } of spaces) {
    const meetings = await inSharedSpace(pool, tenantId, userId, (client) => findMailMeetings(client, invitation.uid));
    const match = meetings?.find(
      ({ organizerEmail }) => organizerEmail !== null && normalizeEmailAddress(organizerEmail) === invitation.organizer,
    );
    if (match !== undefined) return { spaceId: tenantId, eventId: match.eventId };
  }
  return null;
}
