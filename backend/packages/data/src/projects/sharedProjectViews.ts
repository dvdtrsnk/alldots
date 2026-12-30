// What a person reads and writes of their own about a shared project: its place in their list, their links to it and
// which of its records are copies of theirs. Everything is read in their personal tenant and their active memberships.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { appModuleSatelliteHiddenSql, listClosedAppModuleDatabaseIds } from "../appModules/closedAppModuleDatabases.js";
import { inSharedSpace } from "../calendar/sharedEventMailSpace.js";
import { lockPointerParent, readPointerParent, setPointerParent } from "../projectTransfer/personalSpaceLinksStore.js";
import { listRecordFileCopies } from "../projectTransfer/sharedHealthRecords/store.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError, ValidationError } from "../errors.js";
import { EMAILS_MODULE_ID, THREADS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { listActiveSpaceMemberships, lockActiveMembership } from "../tenancy/membershipsStore.js";
import { getSpaceProjectItemId } from "../tenancy/spaceProfilesStore.js";
import { getProjectTreeDefinitionId, listProjectAncestorIds, projectSubtreeIdsSql } from "./projectTree.js";
import {
  assertOwnAreas,
  listSharedProjectPlaces,
  lockOwnAreaOptions,
  upsertSharedProjectPlace,
  type SharedProjectPlace,
} from "./sharedProjectPlacesStore.js";

export interface SharedProjectPerson {
  userId: string;
  personalTenantId: string;
}

export interface PlaceChange {
  /** Absent keeps what the row has. */
  areas?: readonly string[];
  /** Absent keeps what the row has, `null` clears it. */
  parentProjectId?: string | null;
}

export interface SharedProjectCopy {
  spaceId: string;
  kind: "person" | "company" | "file" | "healthRecord";
  originalId: string;
  copyId: string;
  /** The live projects of the space the copy is linked to, by name and then id; empty for a copy in the trash. */
  projects: { id: string; name: string; color: string | null }[];
}

export interface PersonalLinkGroup {
  databaseId: string;
  databaseKey: string | null;
  databaseName: string | null;
  count: number;
  items: { id: string; title: string; threadId: null }[];
}

/** The most items of one database a list of personal links names. */
const LINKS_PER_DATABASE = 50;

async function activeSpaces(pool: Pool, userId: string): Promise<Set<string>> {
  const memberships = await runDetachedAsSystem("shared-projects", () => listActiveSpaceMemberships(pool, userId));
  return new Set(memberships.map((membership) => membership.tenantId));
}

function inPersonalTenant<T>(
  pool: Pool,
  person: SharedProjectPerson,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return runInTenant(person.personalTenantId, () => withTransaction(pool, work), person.userId);
}

const NOT_SATELLITE = `NOT ${appModuleSatelliteHiddenSql({ itemId: "i.id", databaseId: "i.database_id" })}`;

/** Which of `ids` are live projects of the tenant in scope, those of a disabled app module left out. */
async function liveProjects(client: PoolClient, ids: readonly string[]): Promise<Set<string>> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT i.id FROM items i JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
      WHERE i.tenant_id = app_tenant_default() AND i.id = ANY($1::uuid[]) AND i.deleted_at IS NULL
        AND d.system AND d.owner_module_id = $2 AND ${NOT_SATELLITE}`,
    [ids, PROJECTS_MODULE_ID],
  );
  return new Set(rows.map((row) => row.id));
}

/** A parent that is not a live project of the person's own any more reads as none. */
async function withLiveParents(
  client: PoolClient,
  places: readonly SharedProjectPlace[],
): Promise<SharedProjectPlace[]> {
  const live = await liveProjects(
    client,
    places.flatMap((place) => place.parentProjectId ?? []),
  );
  return places.map((place) => ({
    ...place,
    parentProjectId: place.parentProjectId !== null && live.has(place.parentProjectId) ? place.parentProjectId : null,
  }));
}

/** A shared project of the person and its root. */
interface SharedRoot {
  spaceId: string;
  itemId: string;
}

/**
 * The parent of a root is the pointer to it, which the relation routes change too, else what the row's column holds.
 */
async function withRootParents(
  client: PoolClient,
  places: readonly SharedProjectPlace[],
  roots: readonly SharedRoot[],
): Promise<SharedProjectPlace[]> {
  const parents = new Map<string, string | null>();
  for (const root of roots) {
    const row = places.find((place) => place.spaceId === root.spaceId && place.projectId === root.itemId);
    if (!row) continue;
    const pointed = await readPointerParent(client, root);
    parents.set(row.projectId, pointed ?? row.parentProjectId);
  }
  return places.map((place) => {
    const parent = parents.get(place.projectId);
    return parent === undefined ? place : { ...place, parentProjectId: parent };
  });
}

export async function listOwnSharedProjectPlaces(
  pool: Pool,
  person: SharedProjectPerson,
): Promise<SharedProjectPlace[]> {
  const memberships = await runDetachedAsSystem("shared-projects", () =>
    listActiveSpaceMemberships(pool, person.userId),
  );
  const roots: SharedRoot[] = [];
  for (const { tenantId } of memberships) {
    const itemId = await inSharedSpace(pool, tenantId, person.userId, getSpaceProjectItemId);
    if (itemId !== null) roots.push({ spaceId: tenantId, itemId });
  }
  const spaces = new Set(memberships.map((membership) => membership.tenantId));
  return inPersonalTenant(pool, person, async (client) => {
    const places = (await listSharedProjectPlaces(client)).filter((place) => spaces.has(place.spaceId));
    return withLiveParents(client, await withRootParents(client, places, roots));
  });
}

interface FoundProject {
  spaceId: string;
  isRoot: boolean;
  /** The project and what is above it up to the root, nearest first. */
  chain: readonly string[];
  /** The project, with `subprojects` also every live project below it. */
  projectIds: readonly string[];
}

/**
 * The shared project of the person that holds the live project; `NotFoundError` when none of their spaces does, which
 * is also what a project of somebody else reads as.
 */
async function findSharedProject<T>(
  pool: Pool,
  person: SharedProjectPerson,
  projectId: string,
  read: (client: PoolClient, found: FoundProject) => Promise<T>,
  subprojects = false,
): Promise<T & { spaceId: string }> {
  for (const spaceId of await activeSpaces(pool, person.userId)) {
    const result = await inSharedSpace(pool, spaceId, person.userId, async (client) => {
      if (!(await liveProjects(client, [projectId])).has(projectId)) return null;
      const root = await getSpaceProjectItemId(client);
      const above = await listProjectAncestorIds(client, projectId);
      const rootAt = root === null ? -1 : [projectId, ...above].indexOf(root);
      if (rootAt < 0) return null;
      const definitionId = await getProjectTreeDefinitionId(client);
      let projectIds = [projectId];
      if (subprojects && definitionId !== null) {
        const { rows } = await client.query<{ id: string }>(projectSubtreeIdsSql(1, 2), [definitionId, projectId]);
        projectIds = rows.map((row) => row.id);
      }
      const found: FoundProject = {
        spaceId,
        isRoot: root === projectId,
        chain: [projectId, ...above].slice(0, rootAt + 1),
        projectIds,
      };
      return { ...(await read(client, found)), spaceId };
    });
    if (result !== null) return result;
  }
  throw new NotFoundError("Project not found");
}

/** Refuses a parent that is no live project of the person's own, or one they put below the shared project. */
async function assertOwnParent(client: PoolClient, spaceId: string, parentId: string): Promise<void> {
  const locked = await client.query(
    "SELECT 1 FROM items WHERE tenant_id = app_tenant_default() AND id = $1 FOR SHARE",
    [parentId],
  );
  const live = locked.rows.length > 0 && (await liveProjects(client, [parentId])).has(parentId);
  if (live) {
    const chain = [parentId, ...(await listProjectAncestorIds(client, parentId))];
    const below = await client.query(
      `SELECT 1 FROM personal_space_links
        WHERE tenant_id = app_tenant_default() AND database_key = $3 AND relation_key = 'subprojects'
          AND item_a_tenant_id = $1 AND item_b_tenant_id = tenant_id AND item_b = ANY($2::uuid[])
        LIMIT 1`,
      [spaceId, chain, PROJECTS_MODULE_ID],
    );
    if (below.rows.length === 0) return;
  }
  throw new ValidationError("'parentProjectId' must be one of your own projects, outside the shared one", {
    field: "parentProjectId",
  });
}

/** Writes the person's place of the project; a field left out keeps what the project has. */
export async function setSharedProjectPlace(
  pool: Pool,
  person: SharedProjectPerson,
  projectId: string,
  change: PlaceChange,
): Promise<SharedProjectPlace> {
  const found = await findSharedProject(pool, person, projectId, (_client, project) => Promise.resolve(project));
  const parent = change.parentProjectId;
  if (parent !== undefined && parent !== null && !found.isRoot) {
    throw new ValidationError("Only the shared project itself has a parent of yours", { field: "parentProjectId" });
  }
  return inPersonalTenant(pool, person, async (client) => {
    const membership = await lockActiveMembership(client, found.spaceId, person.userId);
    if (membership === null) {
      throw new NotFoundError("Project not found");
    }
    const areas = change.areas === undefined ? undefined : [...new Set(change.areas)];
    // Held before the rows are read, so what a new row takes from one above it is still an option.
    const options = await lockOwnAreaOptions(client);
    if (areas !== undefined) assertOwnAreas(areas, options);
    if (parent !== undefined && parent !== null) await assertOwnParent(client, found.spaceId, parent);
    const rows = await listSharedProjectPlaces(client, found.spaceId);
    const own = new Map(rows.map((row) => [row.projectId, row]));
    // A new row starts with what the project shows until now, so a field left out stays.
    const inherited = found.chain.map((id) => own.get(id)).find((row) => row !== undefined)?.areas ?? [];
    // Held by a relation write of the pointer too, which empties the column: of the two, one is left.
    if (parent !== undefined && found.isRoot) await lockPointerParent(client, projectId);
    const written = await upsertSharedProjectPlace(client, {
      spaceId: found.spaceId,
      projectId,
      areas,
      inheritedAreas: inherited,
      // The owner's parent is kept as the pointer alone, so unlinking it by a relation route leaves nothing behind.
      parentProjectId: membership.role === "owner" && parent !== undefined ? null : parent,
    });
    const root = { spaceId: found.spaceId, itemId: projectId };
    // The owner's project keeps the link to the shared one below it, which the sharing of that project names and the
    // return makes an edge. A member's place replaces any link of theirs.
    if (parent !== undefined && found.isRoot) {
      await setPointerParent(client, root, membership.role === "owner" ? parent : null);
    }
    const current = await withRootParents(client, [written], found.isRoot ? [root] : []);
    const [place] = await withLiveParents(client, current);
    if (!place) throw new Error("A place was not written");
    return place;
  });
}

const copyRow = z.object({
  space_tenant_id: z.uuid(),
  kind: z.enum(["person", "company", "file", "healthRecord"]),
  original_id: z.uuid(),
  copy_id: z.uuid(),
});

/**
 * The copies the person's own records have in their shared projects, those in the trash left out. The files of a shown
 * health record come first: of two copies of an original in a space the client takes the last, which is then the one the
 * project has on its own.
 */
export async function listOwnSharedCopies(pool: Pool, person: SharedProjectPerson): Promise<SharedProjectCopy[]> {
  const spaces = await activeSpaces(pool, person.userId);
  const copies = await inPersonalTenant(pool, person, async (client) => {
    const closed = await listClosedAppModuleDatabaseIds(client, { lock: "" });
    const { rows } = await client.query(
      `SELECT c.space_tenant_id, c.kind, c.original_id, c.copy_id
         FROM project_transfer_copies c
         JOIN items i ON i.tenant_id = c.tenant_id AND i.id = c.original_id AND i.deleted_at IS NULL
        WHERE c.tenant_id = app_tenant_default() AND c.kind IN ('person', 'company', 'file', 'healthRecord')
          AND i.database_id <> ALL($1::uuid[]) AND ${NOT_SATELLITE}
        ORDER BY c.space_tenant_id, c.original_id`,
      [[...closed]],
    );
    return rows
      .map((row) => copyRow.parse(row))
      .filter((row) => spaces.has(row.space_tenant_id))
      .map((row) => ({
        spaceId: row.space_tenant_id,
        kind: row.kind,
        originalId: row.original_id,
        copyId: row.copy_id,
      }));
  });
  const bySpace = new Map<string, typeof copies>();
  for (const copy of copies) bySpace.set(copy.spaceId, [...(bySpace.get(copy.spaceId) ?? []), copy]);
  const projects = new Map<string, Map<string, SharedProjectCopy["projects"]>>();
  const recordFiles: Omit<SharedProjectCopy, "projects">[] = [];
  for (const [spaceId, inSpace] of bySpace) {
    const records = inSpace.filter((copy) => copy.kind === "healthRecord").map((copy) => copy.copyId);
    const found = await inSharedSpace(pool, spaceId, person.userId, async (client) => ({
      projects: await readProjectsOfCopies(
        client,
        inSpace.map((copy) => copy.copyId),
      ),
      files: records.length > 0 ? await listRecordFileCopies(client, person.userId, records) : [],
    }));
    if (!found) continue;
    projects.set(spaceId, found.projects);
    recordFiles.push(...found.files.map((file) => ({ spaceId, kind: "file" as const, ...file })));
  }
  const originals = await liveOriginals(
    pool,
    person,
    recordFiles.map((file) => file.originalId),
  );
  return [
    ...recordFiles.filter((file) => originals.has(file.originalId)).map((file) => ({ ...file, projects: [] })),
    ...copies.map((copy) => ({ ...copy, projects: projects.get(copy.spaceId)?.get(copy.copyId) ?? [] })),
  ];
}

/** Which of `ids` are items of the person's own, neither in the trash nor in a closed app module. */
async function liveOriginals(pool: Pool, person: SharedProjectPerson, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  return inPersonalTenant(pool, person, async (client) => {
    const closed = await listClosedAppModuleDatabaseIds(client, { lock: "" });
    const { rows } = await client.query<{ id: string }>(
      `SELECT i.id FROM items i
        WHERE i.tenant_id = app_tenant_default() AND i.id = ANY($1::uuid[]) AND i.deleted_at IS NULL
          AND i.database_id <> ALL($2::uuid[]) AND ${NOT_SATELLITE}`,
      [ids, [...closed]],
    );
    return new Set(rows.map((row) => row.id));
  });
}

const copyProjectRow = z.object({ copy_id: z.uuid(), id: z.uuid(), name: z.string(), color: z.string().nullable() });

/** The live projects of the space in scope that each live item of `copyIds` is linked to, by name and then id. */
async function readProjectsOfCopies(
  client: PoolClient,
  copyIds: readonly string[],
): Promise<Map<string, SharedProjectCopy["projects"]>> {
  const { rows } = await client.query(
    `SELECT DISTINCT copy.id AS copy_id, i.id, coalesce(i.properties ->> 'name', '') AS name,
            nullif(i.properties ->> 'color', '') AS color
       FROM items copy
       JOIN item_relations edge ON edge.tenant_id = copy.tenant_id AND (edge.item_a = copy.id OR edge.item_b = copy.id)
       JOIN items i ON i.tenant_id = copy.tenant_id
         AND i.id = CASE WHEN edge.item_a = copy.id THEN edge.item_b ELSE edge.item_a END AND i.deleted_at IS NULL
       JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id AND d.system AND d.owner_module_id = $2
      WHERE copy.tenant_id = app_tenant_default() AND copy.id = ANY($1::uuid[]) AND copy.deleted_at IS NULL
        AND ${NOT_SATELLITE}
      ORDER BY name, id`,
    [copyIds, PROJECTS_MODULE_ID],
  );
  const projects = new Map<string, SharedProjectCopy["projects"]>();
  for (const raw of rows) {
    const { copy_id: copyId, ...project } = copyProjectRow.parse(raw);
    projects.set(copyId, [...(projects.get(copyId) ?? []), project]);
  }
  return projects;
}

/**
 * What belongs to the projects in the space: they, what is linked to one of them, the subtasks of their tasks, what is
 * linked to one of those tasks, and the rows of the inline databases of all of these.
 */
async function listProjectContent(client: PoolClient, projectIds: readonly string[]): Promise<string[]> {
  const projects = await getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
  const tasks = await getDatabaseByModuleId(client, "tasks");
  const subtasks = tasks && (await getPropertyByKey(client, tasks.id, "subtasks"));
  const { rows } = await client.query<{ id: string }>(
    `WITH RECURSIVE linked (id) AS (
       SELECT unnest($1::uuid[])
       UNION
       SELECT other.id FROM item_relations edge
         JOIN items other ON other.tenant_id = edge.tenant_id
           AND other.id = CASE WHEN edge.item_a = ANY($1::uuid[]) THEN edge.item_b ELSE edge.item_a END
        WHERE edge.tenant_id = app_tenant_default() AND other.database_id <> $2
          AND (edge.item_a = ANY($1::uuid[]) OR edge.item_b = ANY($1::uuid[]))
     ), tree (id) AS (
       SELECT id FROM linked
       UNION
       SELECT edge.item_b FROM tree
         JOIN item_relations edge ON edge.tenant_id = app_tenant_default() AND edge.item_a = tree.id
         JOIN relation_definitions definition ON definition.tenant_id = edge.tenant_id
           AND definition.id = edge.relation_definition_id AND definition.property_id_a = $3
     ), reached (id) AS (
       SELECT id FROM tree
       UNION
       SELECT other.id FROM tree
         JOIN items task ON task.tenant_id = app_tenant_default() AND task.id = tree.id AND task.database_id = $4
         JOIN item_relations edge ON edge.tenant_id = task.tenant_id AND (edge.item_a = task.id OR edge.item_b = task.id)
         JOIN items other ON other.tenant_id = task.tenant_id
           AND other.id = CASE WHEN edge.item_a = task.id THEN edge.item_b ELSE edge.item_a END
        WHERE other.database_id <> $2 AND other.database_id <> $4
     ), content (id) AS (
       SELECT id FROM reached
       UNION
       SELECT row_item.id FROM content
         JOIN databases owned ON owned.tenant_id = app_tenant_default() AND owned.parent_item_id = content.id
         JOIN items row_item ON row_item.tenant_id = owned.tenant_id AND row_item.database_id = owned.id
     )
     SELECT id FROM content`,
    [projectIds, projects?.id ?? null, subtasks?.id ?? null, tasks?.id ?? null],
  );
  return rows.map((row) => row.id);
}

/** The edges of the space that reach one of `itemIds` with both ends live, each from either end. */
async function listLinksOfSpace(
  client: PoolClient,
  itemIds: readonly string[],
): Promise<{ item: string; other: string }[]> {
  const { rows } = await client.query<{ item: string; other: string }>(
    `WITH edges AS (
       SELECT edge.item_a, edge.item_b FROM item_relations edge
         JOIN items a ON a.tenant_id = edge.tenant_id AND a.id = edge.item_a AND a.deleted_at IS NULL
         JOIN items b ON b.tenant_id = edge.tenant_id AND b.id = edge.item_b AND b.deleted_at IS NULL
        WHERE edge.tenant_id = app_tenant_default() AND (edge.item_a = ANY($1::uuid[]) OR edge.item_b = ANY($1::uuid[]))
     )
     SELECT item_a AS item, item_b AS other FROM edges
     UNION
     SELECT item_b, item_a FROM edges`,
    [itemIds],
  );
  return rows;
}

const linkRow = z.object({
  database_id: z.uuid(),
  database_key: z.string().nullable(),
  database_name: z.string().nullable(),
  id: z.uuid(),
  title: z.string(),
  total: z.coerce.number(),
});

/**
 * The person's own links to the shared project and to what belongs to it, by database, the newest first. Mail is left
 * out, and so is a health record that is shown to everybody at one of the listed projects. An item of theirs whose copy
 * the space links to the same item as their own link does is left out too, while both are there.
 */
export async function listPersonalProjectLinks(
  pool: Pool,
  person: SharedProjectPerson,
  projectId: string,
  options: { subprojects: boolean },
): Promise<PersonalLinkGroup[]> {
  const found = await findSharedProject(
    pool,
    person,
    projectId,
    async (client, project) => {
      const contentIds = await listProjectContent(client, project.projectIds);
      return { contentIds, projectIds: project.projectIds, shown: await listLinksOfSpace(client, contentIds) };
    },
    options.subprojects,
  );
  return inPersonalTenant(pool, person, async (client) => {
    if ((await lockActiveMembership(client, found.spaceId, person.userId)) === null) {
      throw new NotFoundError("Project not found");
    }
    const closed = await listClosedAppModuleDatabaseIds(client, { lock: "" });
    const { rows } = await client.query(
      `WITH linked (id, other) AS (
         SELECT item_a, item_b FROM personal_space_links
          WHERE tenant_id = app_tenant_default() AND item_a_tenant_id = tenant_id
            AND item_b_tenant_id = $1 AND item_b = ANY($2::uuid[])
            -- The person's own parent of a shared project is its place, not a link of theirs.
            AND NOT (database_key = 'projects' AND relation_key = 'subprojects')
         UNION
         SELECT item_b, item_a FROM personal_space_links
          WHERE tenant_id = app_tenant_default() AND item_b_tenant_id = tenant_id
            AND item_a_tenant_id = $1 AND item_a = ANY($2::uuid[])
       ), own (id) AS (
         -- Of each item, the links the space does not show by a copy of it.
         SELECT DISTINCT id FROM linked
          WHERE NOT EXISTS (SELECT 1 FROM project_transfer_copies c
                  JOIN unnest($7::uuid[], $8::uuid[]) AS shown (item, other) ON shown.item = c.copy_id
                 WHERE c.tenant_id = app_tenant_default() AND c.space_tenant_id = $1 AND c.kind <> 'healthRecord'
                   AND c.original_id = linked.id AND shown.other = linked.other)
       ), ranked AS (
         SELECT i.database_id, d.key AS database_key, d.name AS database_name, i.id,
                coalesce(i.properties ->> coalesce(title.key, 'name'), '') AS title,
                row_number() OVER (PARTITION BY i.database_id ORDER BY i.created_at DESC, i.id) AS rank,
                count(*) OVER (PARTITION BY i.database_id) AS total
           FROM own
           JOIN items i ON i.tenant_id = app_tenant_default() AND i.id = own.id AND i.deleted_at IS NULL
           JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id AND d.archived_at IS NULL
           LEFT JOIN properties title ON title.tenant_id = d.tenant_id AND title.database_id = d.id
             AND title.type = 'title'
          WHERE NOT (d.system AND d.owner_module_id = ANY($3::text[])) AND d.id <> ALL($4::uuid[])
            AND ${NOT_SATELLITE}
            AND NOT EXISTS (SELECT 1 FROM project_transfer_copies shown
                  WHERE shown.tenant_id = app_tenant_default() AND shown.space_tenant_id = $1
                    AND shown.kind = 'healthRecord' AND shown.original_id = i.id
                    AND shown.shown_project_ids && $5::uuid[])
       )
       SELECT database_id, database_key, database_name, id, title, total FROM ranked
        WHERE rank <= $6 ORDER BY database_name, database_key, database_id, rank`,
      [
        found.spaceId,
        found.contentIds,
        [THREADS_MODULE_ID, EMAILS_MODULE_ID],
        [...closed],
        found.projectIds,
        LINKS_PER_DATABASE,
        found.shown.map((link) => link.item),
        found.shown.map((link) => link.other),
      ],
    );
    const groups = new Map<string, PersonalLinkGroup>();
    for (const raw of rows) {
      const row = linkRow.parse(raw);
      const group = groups.get(row.database_id) ?? {
        databaseId: row.database_id,
        databaseKey: row.database_key,
        databaseName: row.database_name,
        count: row.total,
        items: [],
      };
      group.items.push({ id: row.id, title: row.title, threadId: null });
      groups.set(row.database_id, group);
    }
    return [...groups.values()];
  });
}
