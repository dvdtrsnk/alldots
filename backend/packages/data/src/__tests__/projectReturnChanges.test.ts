import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runInSpace, runInTenant } from "@alldots/shared";
import { setAgentDatabaseGrant } from "../agentGrants/agentDatabaseGrantsAdminStore.js";
import { withTransaction } from "../db/pool.js";
import type { BlobStorageWriter } from "../mail/blobStorage.js";
import { createFullProject, type FullProject } from "../testSupport/projectMoveFixtures.js";
import {
  addTaskFollowingAnEvent,
  asEditor,
  endShare,
  shareWithEditor,
  spaceWorld,
  type SharedProject,
} from "../testSupport/projectReturnFixtures.js";
import { newShareOwner, runTransferStrictly, type ShareOwner } from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { purgeExpiredArchivedDatabases } from "../trash/purgeArchivedDatabases.js";

let adminPool: Pool;
let pool: Pool;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

interface Prepared {
  owner: ShareOwner;
  project: FullProject;
}

/** A project with two rows of its inline database in the trash, one that stayed there and one for the owner to restore. */
async function prepare(): Promise<Prepared> {
  const owner = await newShareOwner(adminPool, pool);
  const project = await createFullProject(pool, owner.world);
  await owner.world.run(() => owner.world.cp.softDeleteItem(project.plants.databaseId, project.plants.rows.mint));
  return { owner, project };
}

/** The owner restores a trashed row from the database that kept it in their own tenant. */
async function restoreKeptRow({ owner, project }: Prepared): Promise<string> {
  const { rows } = await adminPool.query<{ copy_id: string }>(
    "SELECT copy_id FROM project_transfer_copies WHERE tenant_id = $1 AND original_id = $2 AND kind = 'database'",
    [owner.tenantId, project.plants.databaseId],
  );
  const hidden = rows[0]?.copy_id;
  if (hidden === undefined) throw new Error("The trashed rows have no database");
  await owner.world.run(() => owner.world.cp.restoreItem(hidden, project.plants.rows.trashed));
  return hidden;
}

async function end({ owner, project }: Prepared): Promise<void> {
  const transfer = await endShare(pool, owner, project.projects.root);
  await runTransferStrictly(pool, transfer.id);
}

async function rowsOf(tenantId: string, databaseId: string): Promise<{ id: string; trashed: boolean }[]> {
  const { rows } = await adminPool.query<{ id: string; trashed: boolean }>(
    "SELECT id, deleted_at IS NOT NULL AS trashed FROM items WHERE tenant_id = $1 AND database_id = $2 ORDER BY id",
    [tenantId, databaseId],
  );
  return rows;
}

describe("a project that comes back with changes made while it was shared", () => {
  let prepared: Prepared;
  let shared: SharedProject;
  let followingTask: string;
  let typedPerson: string;
  let spaceView: unknown;
  let option: string;
  let editorProject: string;

  beforeAll(async () => {
    prepared = await prepare();
    const { owner, project } = prepared;
    followingTask = await addTaskFollowingAnEvent(pool, owner, project);
    shared = await shareWithEditor(adminPool, pool, owner, project.projects.root);
    await restoreKeptRow(prepared);
    const space = await spaceWorld(pool, shared);
    const { cp } = space;
    const projectsId = space.databaseId("projects");
    await asEditor(shared, async () => {
      const people = await cp.getPropertyByKey(space.databaseId("tasks"), "people");
      const tags = await cp.getPropertyByKey(projectsId, "tags");
      if (!people || !tags) throw new Error("The space misses a property");
      typedPerson = (await cp.createItem({ databaseId: space.databaseId("people"), properties: { name: "Typed" } })).id;
      await cp.createRelation({
        relationPropertyId: people.id,
        callerItemId: followingTask,
        targetItemId: typedPerson,
      });
      await cp.patchView({
        id: project.plants.filteredViewId,
        actor: { type: "user" },
        config: { sort: [], filters: null },
      });
      option = (await cp.addPropertyOption(tags.id, { label: "Shared area" })).key;
      await cp.createView({
        databaseId: space.databaseId("tasks"),
        type: "table",
        name: "Made in the space",
        config: { sort: [], filters: null },
      });
      await withTransaction(pool, (client) =>
        setAgentDatabaseGrant(client, {
          projectItemId: project.projects.root,
          databaseId: space.databaseId("tasks"),
          access: "read",
        }),
      );
      editorProject = (await cp.createItem({ databaseId: projectsId, properties: { name: "New", tags: [option] } })).id;
    });
    spaceView = (
      await adminPool.query<{ config: unknown }>("SELECT config FROM views WHERE tenant_id = $1 AND id = $2", [
        shared.spaceId,
        project.plants.filteredViewId,
      ])
    ).rows[0]?.config;
    await runInSpace(shared.spaceId, { userId: owner.userId, role: "owner" }, () =>
      cp.setPersonalValues(
        { itemId: project.tasks.seriesTask, values: { alarm: true, notifications: false } },
        owner.userId,
        owner.userId,
      ),
    );
    await end(prepared);
  });

  it("keeps a value typed over one whose link was parked, and breaks the link", async () => {
    const { rows } = await adminPool.query<{ state: string; broken_by: string; people: number }>(
      `SELECT l.state, l.broken_by,
              (SELECT count(*)::int FROM item_relations e WHERE e.tenant_id = l.tenant_id
                 AND e.item_a = l.item_id AND e.item_b = ANY($3::uuid[])) AS people
         FROM value_links l WHERE l.tenant_id = $1 AND l.item_id = $2 AND l.property_key = 'people'`,
      [prepared.owner.tenantId, followingTask, [prepared.project.contacts.person, typedPerson]],
    );
    expect(rows).toEqual([{ state: "broken", broken_by: "user", people: 2 }]);
  });

  it("counts what could not be restored by its kind", async () => {
    expect(await unrestoredOf(prepared.project.projects.root)).toEqual({ views: 1 });
  });

  it("keeps a view as the space left it", async () => {
    const { rows } = await adminPool.query<{ config: unknown }>(
      "SELECT config FROM views WHERE tenant_id = $1 AND id = $2",
      [prepared.owner.tenantId, prepared.project.plants.filteredViewId],
    );
    expect(rows[0]?.config).toEqual(spaceView);
  });

  it("gives a series the reminders the owner has on its current task", async () => {
    const { rows } = await adminPool.query<{ alarm: boolean; notifications: boolean }>(
      `SELECT template -> 'alarm' AS alarm, template -> 'notifications' AS notifications
         FROM task_recurrence WHERE tenant_id = $1 AND series_id = $2`,
      [prepared.owner.tenantId, prepared.project.seriesId],
    );
    expect(rows).toEqual([{ alarm: true, notifications: false }]);
  });

  it("puts every trashed row of an inline database back, the restored one live", async () => {
    const { owner, project } = prepared;
    const rows = await rowsOf(owner.tenantId, project.plants.databaseId);
    expect(rows).toEqual(
      [
        { id: project.plants.rows.basil, trashed: false },
        { id: project.plants.rows.mint, trashed: true },
        { id: project.plants.rows.trashed, trashed: false },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    );
    const { rows: databases } = await adminPool.query(
      "SELECT 1 FROM databases WHERE tenant_id = $1 AND key IS NULL AND name = 'Plants'",
      [owner.tenantId],
    );
    expect(databases).toHaveLength(1);
  });

  it("leaves the space no view and no grant beyond its seed's, and the owner has both", async () => {
    const { rows: left } = await adminPool.query<{ views: number; grants: number }>(
      `SELECT (SELECT count(*)::int FROM views WHERE tenant_id = $1 AND created_by <> 'system') AS views,
              (SELECT count(*)::int FROM agent_database_grants WHERE tenant_id = $1) AS grants`,
      [shared.spaceId],
    );
    expect(left).toEqual([{ views: 0, grants: 0 }]);
    const { rows: owned } = await adminPool.query<{ views: number; grants: number }>(
      `SELECT (SELECT count(*)::int FROM views WHERE tenant_id = $1 AND name = 'Made in the space') AS views,
              (SELECT count(*)::int FROM agent_database_grants
                WHERE tenant_id = $1 AND project_item_id = $2 AND database_id = $3) AS grants`,
      [prepared.owner.tenantId, prepared.project.projects.root, prepared.owner.world.databaseId("tasks")],
    );
    expect(owned).toEqual([{ views: 1, grants: 1 }]);
  });

  it("brings an option made in the space, and gives a project made there the areas of the one above it", async () => {
    const { rows } = await adminPool.query<{ labels: string[]; own: boolean }>(
      `SELECT (SELECT array_agg(o.value ->> 'label') FROM jsonb_array_elements(p.config -> 'options') o
                WHERE o.value ->> 'key' = $3) AS labels,
              i.properties -> 'tags' = root.properties -> 'tags' AS own
         FROM items i
         JOIN items root ON root.tenant_id = i.tenant_id AND root.id = $4
         JOIN properties p ON p.tenant_id = i.tenant_id AND p.database_id = i.database_id AND p.key = 'tags'
        WHERE i.tenant_id = $1 AND i.id = $2`,
      [prepared.owner.tenantId, editorProject, option, prepared.project.projects.root],
    );
    expect(rows).toEqual([{ labels: ["Shared area"], own: true }]);
  });
});

async function unrestoredOf(projectId: string): Promise<unknown> {
  const { rows } = await adminPool.query<{ unrestored_counts: unknown }>(
    "SELECT unrestored_counts FROM project_transfers WHERE project_item_id = $1 AND direction = 'return'",
    [projectId],
  );
  return rows[0]?.unrestored_counts;
}

/** The purge of an archived database deletes no blob here. */
const NO_BLOBS: BlobStorageWriter = {
  writeStream: () => Promise.reject(new Error("not used by the purge")),
  readStream: () => {
    throw new Error("not used by the purge");
  },
  delete: async () => {},
};

describe("a project whose inline database was deleted in its space", () => {
  let prepared: Prepared;
  let kept: string;

  beforeAll(async () => {
    prepared = await prepare();
    const { owner, project } = prepared;
    const shared = await shareWithEditor(adminPool, pool, owner, project.projects.root);
    kept = await restoreKeptRow(prepared);
    const space = await spaceWorld(pool, shared);
    await asEditor(shared, () => space.cp.archiveDatabase(project.plants.databaseId));
    // The choke point stamps the transaction's now(), so an archive in the past needs raw SQL.
    await adminPool.query(
      "UPDATE databases SET archived_at = now() - interval '90 days', purge_at = now() - interval '60 days' WHERE tenant_id = $1 AND id = $2",
      [shared.spaceId, project.plants.databaseId],
    );
    await runInTenant(shared.spaceId, () => purgeExpiredArchivedDatabases(pool, NO_BLOBS));
    await end(prepared);
  });

  it("counts the columns and rows that named the deleted database, and leaves no column without its relation", async () => {
    expect(await unrestoredOf(prepared.project.projects.root)).toEqual({
      pointers: 2,
      properties: 1,
      relation_definitions: 1,
      rollup_dependencies: 2,
      views: 1,
    });
    const { rows } = await adminPool.query(
      `SELECT p.id FROM properties p
        WHERE p.tenant_id = $1 AND p.config ->> 'relationDefinitionId' IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM relation_definitions d
           WHERE d.tenant_id = p.tenant_id AND d.id = (p.config ->> 'relationDefinitionId')::uuid)`,
      [prepared.owner.tenantId],
    );
    expect(rows).toEqual([]);
  });

  it("lists the database that kept its trashed rows, the restored one in it and the other to restore", async () => {
    const { owner, project } = prepared;
    const { rows } = await adminPool.query<{ overview_hidden: boolean }>(
      "SELECT overview_hidden FROM databases WHERE tenant_id = $1 AND id = $2",
      [owner.tenantId, kept],
    );
    expect(rows).toEqual([{ overview_hidden: false }]);
    expect(await rowsOf(owner.tenantId, kept)).toEqual(
      [
        { id: project.plants.rows.mint, trashed: true },
        { id: project.plants.rows.trashed, trashed: false },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    );
    await owner.world.run(() => owner.world.cp.restoreItem(kept, project.plants.rows.mint));
    expect((await rowsOf(owner.tenantId, kept)).every((row) => !row.trashed)).toBe(true);
  });
});
