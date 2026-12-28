// What a person is told before they share a project: what moves, what is copied, what stays theirs and what is not
// shared, or the reason it cannot be shared now. Counted from the set the move itself forms, and it changes nothing.
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { appModuleSatelliteHiddenSql, databaseClosedSql } from "../appModules/closedAppModuleDatabases.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import { listProjectAncestorIds, listProjectDescendantIds, PROJECT_SUBPROJECTS_KEY } from "../projects/projectTree.js";
import { listSystemProjectIds } from "../projects/projectTreeGuard.js";
import {
  FILES_MODULE_ID,
  HEALTH_RECORDS_MODULE_ID,
  PROJECTS_MODULE_ID,
  TRANSCRIPTS_MODULE_ID,
} from "../seed/tenDatabaseKeys.js";
import { listActiveSpaceMemberships, spaceOwnerRequiredError } from "../tenancy/membershipsStore.js";
import { getSpaceProject } from "../tenancy/spaceProfilesStore.js";
import { getUserTenantBinding } from "../tenancy/tenantsStore.js";
import { locateProject } from "./locateProject.js";
import { listProjectMailThreadIds } from "./shareMail.js";
import { listProjectHealthRecords } from "./sharedHealthRecords/lifecycle.js";
import {
  classifyEvents,
  eventsInTheWayOf,
  type EventBlockReason,
  type EventInTheWay,
  type MovedSeries,
} from "./parts/eventKinds.js";
import { readProjectSet, type ProjectSet } from "./projectSet.js";
import { DATABASE_KEY_SQL, requireDatabaseId } from "./systemSchema.js";
import { TRANSFER_PARTS } from "./transferParts.js";
import { listPreparingTransfers } from "./transferStore.js";

export type SharingBlock = "transferRunning" | "systemProject" | "partOfShared" | "accountInactive" | EventBlockReason;

export interface SharingContents {
  shared: {
    subprojects: number;
    tasks: number;
    pages: number;
    files: number;
    fileBytes: number;
    events: number;
    recordings: number;
    transcripts: number;
    databases: number;
    heartbeats: number;
    mailThreads: number;
    lockedEvents: number;
    hasAgentInstructions: boolean;
  };
  copied: { people: number; companies: number; healthRecords: number };
  staysYours: {
    links: { databaseKey: string | null; databaseName: string | null; count: number }[];
    trashedItems: number;
    hasOlderPageVersions: boolean;
    agentRuns: number;
    mcpTools: number;
  };
  notShared: { sharedSubprojects: { projectId: string; name: string }[] };
  connectedCalendarEvents: number;
}

export interface SharingPreview {
  projectId: string;
  blocked: SharingBlock | null;
  blockedEvents: readonly EventInTheWay[];
  contents: SharingContents | null;
}

/**
 * `NotFoundError` for a project the user cannot read, 403 `space_owner_required` for a member of a shared project who is
 * not its owner.
 */
export async function readSharingPreview(pool: Pool, userId: string, projectId: string): Promise<SharingPreview> {
  const place = await locateProject(pool, userId, projectId);
  const blockedBy = (blocked: SharingBlock, blockedEvents: readonly EventInTheWay[] = []): SharingPreview => ({
    projectId,
    blocked,
    blockedEvents,
    contents: null,
  });
  if (place.kind === "shared") {
    if (place.role !== "owner") throw spaceOwnerRequiredError();
    const running = await withTransaction(pool, (client) => listPreparingTransfers(client, [place.root.id]));
    return blockedBy(running.length > 0 ? "transferRunning" : "partOfShared");
  }
  const binding = await getUserTenantBinding(pool, userId);
  const own = await runInTenant(place.tenantId, () =>
    withTransaction(pool, async (client): Promise<SharingPreview | OwnContents> => {
      const relatives = [
        ...(await listProjectAncestorIds(client, place.projectId)),
        ...(await listProjectDescendantIds(client, place.projectId)),
      ];
      if ((await listPreparingTransfers(client, [place.projectId, ...relatives])).length > 0) {
        return blockedBy("transferRunning");
      }
      if ((await listSystemProjectIds(client, [place.projectId])).length > 0) return blockedBy("systemProject");
      if (binding?.status !== "active") return blockedBy("accountInactive");
      const set = await readProjectSet(client, place.projectId, TRANSFER_PARTS);
      if (!set) throw new NotFoundError("Project not found", { projectId });
      const classified = await classifyEvents(client, set.schema, set.itemIds);
      const inTheWay = await eventsInTheWayOf(client, classified);
      if (inTheWay) return blockedBy(inTheWay.reason, inTheWay.events);
      return readContents(client, set, classified.series);
    }),
  );
  if ("blocked" in own) return own;
  return {
    projectId,
    blocked: null,
    blockedEvents: [],
    contents: await withSharedSubprojects(pool, userId, own),
  };
}

/** What is told of a set before it moves, but for the subprojects shared on their own. */
export interface OwnContents {
  contents: Omit<SharingContents, "notShared">;
  pointers: readonly SharedPointer[];
}

/** What a disabled app module hides is not counted: its databases and its satellites. */
export async function readContents(
  client: PoolClient,
  set: ProjectSet,
  series: readonly MovedSeries[],
  listThreads = () => listProjectMailThreadIds(client, set.itemIds),
): Promise<OwnContents> {
  const closed = await readClosedDatabaseIds(client);
  const items = await readItemsByDatabase(client, set);
  const events = items.events > 0 ? countEvents(series) : { locked: 0, connected: 0 };
  const files = await readFiles(client, set);
  const healthRecords = await listProjectHealthRecords(client, set.schema, set.itemIds);
  const contents = {
    shared: {
      subprojects: Math.max(items.projects - 1, 0),
      tasks: items.tasks,
      pages: items.pages,
      files: files.files,
      fileBytes: files.fileBytes,
      events: items.events,
      recordings: files.recordings,
      transcripts: items.transcripts,
      databases: set.databaseIds.filter((id) => !closed.has(id)).length,
      heartbeats: await count(
        client,
        "project_heartbeats WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[])",
        [set.itemIds],
      ),
      mailThreads: (await listThreads()).length,
      lockedEvents: events.locked,
      hasAgentInstructions: await hasAgentInstructions(client, set),
    },
    copied: {
      people: set.personIds.filter((id) => id !== set.selfPersonId).length,
      companies: set.companyIds.length,
      healthRecords: closed.has(set.schema.databases.get(HEALTH_RECORDS_MODULE_ID) ?? "") ? 0 : healthRecords.length,
    },
    staysYours: {
      links: await readStayingLinks(
        client,
        set,
        healthRecords.map((record) => record.record_id),
      ),
      trashedItems: await countTrashed(client, set),
      hasOlderPageVersions: await hasOlderPageVersions(client, set),
      agentRuns: await count(
        client,
        "agent_runs WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[])",
        [set.itemIds],
      ),
      mcpTools: await count(
        client,
        "project_mcp_grants WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[])",
        [set.itemIds],
      ),
    },
    connectedCalendarEvents: events.connected,
  };
  return { contents, pointers: await readSharedPointers(client, set) };
}

/** `from` is a constant of this module. */
async function count(client: PoolClient, from: string, params: unknown[]): Promise<number> {
  const { rows } = await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${from}`, params);
  return Number(rows[0]?.n ?? 0);
}

async function readClosedDatabaseIds(client: PoolClient): Promise<Set<string>> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT d.id FROM databases d WHERE d.tenant_id = app_tenant_default() AND ${databaseClosedSql("d", "")}`,
  );
  return new Set(rows.map((row) => row.id));
}

async function readItemsByDatabase(client: PoolClient, set: ProjectSet) {
  const { rows } = await client.query<{ database_id: string; n: string }>(
    `SELECT i.database_id, count(*) AS n FROM items i JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
      WHERE i.tenant_id = app_tenant_default() AND i.id = ANY($1::uuid[])
        AND NOT ${databaseClosedSql("d", "")}
        AND NOT ${appModuleSatelliteHiddenSql({ itemId: "i.id", databaseId: "i.database_id" })}
      GROUP BY i.database_id`,
    [set.itemIds],
  );
  const counts = new Map(rows.map((row) => [row.database_id, Number(row.n)]));
  const of = (key: string): number => counts.get(set.schema.databases.get(key) ?? "") ?? 0;
  return {
    projects: of(PROJECTS_MODULE_ID),
    tasks: of("tasks"),
    pages: of("pages"),
    events: of("events"),
    transcripts: of(TRANSCRIPTS_MODULE_ID),
  };
}

/**
 * The recordings are the files a transcript was or is to be made of; the rest are the files, with the bytes of those
 * that move and of those that are copied.
 */
async function readFiles(client: PoolClient, set: ProjectSet) {
  const { rows } = await client.query<{ recording: boolean; bytes: string }>(
    `SELECT EXISTS (SELECT 1 FROM recording_requests r WHERE r.tenant_id = file.tenant_id AND r.file_item_id = file.id)
              OR EXISTS (SELECT 1 FROM items transcript
                          WHERE transcript.tenant_id = file.tenant_id AND transcript.database_id = $3
                            AND transcript.id = ANY($1::uuid[])
                            AND transcript.properties ->> 'link' = 'alldots://items/' || file.id::text) AS recording,
            coalesce((SELECT sum(blob.byte_size) FROM blobs blob
                       WHERE blob.tenant_id = file.tenant_id AND blob.id::text = lower(file.properties -> 'file' ->> 'blobId')), 0)
              AS bytes
       FROM items file
      WHERE file.tenant_id = app_tenant_default() AND file.database_id = $2 AND file.id = ANY($1::uuid[])
        AND NOT ${appModuleSatelliteHiddenSql({ itemId: "file.id", databaseId: "file.database_id" })}`,
    [
      [...set.itemIds, ...set.fileCopyIds],
      requireDatabaseId(set.schema, FILES_MODULE_ID),
      set.schema.databases.get(TRANSCRIPTS_MODULE_ID) ?? null,
    ],
  );
  const files = rows.filter((row) => !row.recording);
  return {
    files: files.length,
    fileBytes: files.reduce((sum, row) => sum + Number(row.bytes), 0),
    recordings: rows.length - files.length,
  };
}

/** A locked Event is one whose calendar or guests decide about it; a connected one stays in the owner's calendar. */
function countEvents(series: readonly MovedSeries[]): { locked: number; connected: number } {
  let locked = 0;
  let connected = 0;
  for (const { days, kind } of series) {
    // What holds for a series holds for each of its changed days, which the count of Events has one by one.
    const size = 1 + days.length;
    if (kind.kind === "companion" || kind.kind === "mailOrganizer" || kind.kind === "mailGuest") locked += size;
    if (kind.kind !== "bound") continue;
    if (kind.facts !== null) locked += size;
    if (kind.role === "sourceOfTruth") connected += size;
  }
  return { locked, connected };
}

async function hasAgentInstructions(client: PoolClient, set: ProjectSet): Promise<boolean> {
  const written = await count(
    client,
    "project_agent_guidance WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[])",
    [set.itemIds],
  );
  if (written > 0) return true;
  const agents = await count(
    client,
    `items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])
       AND btrim(coalesce(properties ->> 'agents', '')) <> ''`,
    [set.itemIds],
  );
  return agents > 0;
}

/** Never told as a link: mail, and the calendars and accounts that hold what moves. */
const UNTOLD_DATABASE_KEYS = ["threads", "emails", "calendars", "mailboxes", "invitations"];

/** The links that stay the owner's: to items that neither move nor are copied, counted by the database of those. */
async function readStayingLinks(client: PoolClient, set: ProjectSet, healthRecordIds: readonly string[]) {
  const copied = [...set.personIds, ...set.companyIds, ...set.fileCopyIds, ...healthRecordIds];
  const { rows } = await client.query<{ database_key: string | null; database_name: string; n: string }>(
    `SELECT ${DATABASE_KEY_SQL} AS database_key, d.name AS database_name, count(*) AS n
       FROM item_relations edge
       JOIN items other ON other.tenant_id = edge.tenant_id AND other.deleted_at IS NULL
        AND other.id = CASE WHEN edge.item_a = ANY($1::uuid[]) THEN edge.item_b ELSE edge.item_a END
       JOIN databases d ON d.tenant_id = other.tenant_id AND d.id = other.database_id
      WHERE edge.tenant_id = app_tenant_default()
        AND (edge.item_a = ANY($1::uuid[])) <> (edge.item_b = ANY($1::uuid[]))
        AND NOT (other.id = ANY($2::uuid[]))
        AND NOT ${databaseClosedSql("d", "")}
        AND NOT ${appModuleSatelliteHiddenSql({ itemId: "other.id", databaseId: "other.database_id" })}
        AND coalesce(${DATABASE_KEY_SQL}, '') <> ALL($3::text[])
      GROUP BY ${DATABASE_KEY_SQL}, d.name
      ORDER BY ${DATABASE_KEY_SQL} NULLS LAST, d.name`,
    [set.itemIds, copied, UNTOLD_DATABASE_KEYS],
  );
  return rows.map((row) => ({
    databaseKey: row.database_key,
    databaseName: row.database_key === null ? row.database_name : null,
    count: Number(row.n),
  }));
}

/** The trashed items that hang on the project: they stay in the owner's trash. */
function countTrashed(client: PoolClient, set: ProjectSet): Promise<number> {
  return count(
    client,
    `items trashed JOIN databases d ON d.tenant_id = trashed.tenant_id AND d.id = trashed.database_id
     WHERE trashed.tenant_id = app_tenant_default() AND trashed.deleted_at IS NOT NULL
       AND NOT ${databaseClosedSql("d", "")}
       AND NOT ${appModuleSatelliteHiddenSql({ itemId: "trashed.id", databaseId: "trashed.database_id" })}
       AND (lower(trashed.properties ->> 'parentItemId') = ANY($1::text[])
         OR EXISTS (SELECT 1 FROM item_relations edge WHERE edge.tenant_id = trashed.tenant_id
                      AND ((edge.item_a = trashed.id AND edge.item_b = ANY($1::uuid[]))
                        OR (edge.item_b = trashed.id AND edge.item_a = ANY($1::uuid[])))))`,
    [set.itemIds],
  );
}

async function hasOlderPageVersions(client: PoolClient, set: ProjectSet): Promise<boolean> {
  const { rows } = await client.query<{ found: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM docs doc
       WHERE doc.tenant_id = app_tenant_default() AND doc.item_id = ANY($1::uuid[])
         AND EXISTS (SELECT 1 FROM items i JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
                      WHERE i.tenant_id = doc.tenant_id AND i.id = doc.item_id AND NOT ${databaseClosedSql("d", "")}
                        AND NOT ${appModuleSatelliteHiddenSql({ itemId: "i.id", databaseId: "i.database_id" })})
         AND (EXISTS (SELECT 1 FROM doc_history_updates u WHERE u.tenant_id = doc.tenant_id AND u.doc_id = doc.id)
           OR (SELECT count(*) FROM doc_snapshot_history h WHERE h.tenant_id = doc.tenant_id AND h.doc_id = doc.id) > 1)) AS found`,
    [set.itemIds],
  );
  return rows[0]?.found === true;
}

interface SharedPointer {
  tenant_id: string;
  item_id: string;
}

/** The pointers that stand for the places of the subprojects that were shared on their own. */
async function readSharedPointers(client: PoolClient, set: ProjectSet): Promise<SharedPointer[]> {
  // The relation is declared by `subprojects`, so side A of a pointer is the parent.
  const { rows } = await client.query<SharedPointer>(
    `SELECT DISTINCT item_b_tenant_id AS tenant_id, item_b AS item_id FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND database_key = $2 AND relation_key = $3
        AND item_a_tenant_id = tenant_id AND item_a = ANY($1::uuid[]) AND item_b_tenant_id <> tenant_id`,
    [set.itemIds, PROJECTS_MODULE_ID, PROJECT_SUBPROJECTS_KEY],
  );
  return rows;
}

/** Outside the scope of the tenant of the set: the names are read in the spaces of the subprojects. */
export async function withSharedSubprojects(pool: Pool, userId: string, own: OwnContents): Promise<SharingContents> {
  const sharedSubprojects = await readSharedSubprojects(pool, userId, own.pointers);
  return { ...own.contents, notShared: { sharedSubprojects } };
}

/** A space is entered for the name of its project only by its member; the others are told without one. */
async function readSharedSubprojects(pool: Pool, userId: string, pointers: readonly SharedPointer[]) {
  const memberOf = new Set((await listActiveSpaceMemberships(pool, userId)).map((membership) => membership.tenantId));
  const subprojects = [];
  for (const { tenant_id: tenantId, item_id: itemId } of pointers) {
    if (!memberOf.has(tenantId)) {
      subprojects.push({ projectId: itemId, name: "" });
      continue;
    }
    const project = await runInTenant(tenantId, () => getSpaceProject(pool));
    if (project?.id === itemId) subprojects.push({ projectId: project.id, name: project.name });
  }
  return subprojects.sort((a, b) => a.name.localeCompare(b.name) || a.projectId.localeCompare(b.projectId));
}
