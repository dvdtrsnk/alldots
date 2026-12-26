import { z } from "zod";
import { updateUserLocale } from "../auth/usersStore.js";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runInTenant } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { readPageMarkdown } from "../docs/pageMarkdown.js";
import { createFullProject, type FullProject } from "../testSupport/projectMoveFixtures.js";
import {
  asEditor,
  endShare,
  purgeDeletedTenants,
  returnedPagesOf,
  rowCounts,
  shareWithEditor,
  spaceWorld,
  type SharedProject,
} from "../testSupport/projectReturnFixtures.js";
import {
  newShareOwner,
  runTransferStrictly,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { differenceOf, snapshotTenant, type TenantSnapshot } from "../testSupport/tenantSnapshot.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

interface StoredItem {
  id: string;
  properties: Record<string, unknown>;
  created_by: string | null;
  database: string | null;
  trashed: boolean;
}

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;
let project: FullProject;
let shared: SharedProject;
let made: { task: string; project: string; person: string; database: string; row: string };
let strangerBefore: TenantSnapshot;
let strangerAfter: TenantSnapshot;
let before: Record<string, number>;
let strangerId: string;

async function itemsOf(tenantId: string): Promise<Map<string, StoredItem>> {
  const { rows } = await adminPool.query<StoredItem>(
    `SELECT i.id, i.properties, i.created_by, d.owner_module_id AS database, i.deleted_at IS NOT NULL AS trashed
       FROM items i JOIN databases d ON d.id = i.database_id WHERE i.tenant_id = $1`,
    [tenantId],
  );
  return new Map(rows.map((row) => [row.id, row]));
}

async function end(trash = false): Promise<void> {
  const transfer = await endShare(pool, owner, project.projects.root, trash);
  await runTransferStrictly(pool, transfer.id);
}

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  owner = await newShareOwner(adminPool, pool);
  const stranger = await newShareOwner(adminPool, pool);
  strangerId = stranger.tenantId;
  project = await createFullProject(pool, owner.world);
  await createFullProject(pool, stranger.world);
  before = await rowCounts(adminPool, owner.tenantId);
  shared = await shareWithEditor(adminPool, pool, owner, project.projects.root);

  const space = await spaceWorld(pool, shared);
  const { cp } = space;
  const copy = (
    await adminPool.query<{ copy_id: string }>(
      "SELECT copy_id FROM project_transfer_copies WHERE tenant_id = $1 AND original_id = $2",
      [owner.tenantId, project.contacts.person],
    )
  ).rows[0]?.copy_id;
  if (copy === undefined) throw new Error("The person has no copy");
  made = await asEditor(shared, async () => {
    const create = async (databaseId: string, properties: Record<string, unknown>) =>
      (await cp.createItem({ databaseId, properties })).id;
    const task = await create(space.databaseId("tasks"), { name: "Editor task" });
    const inner = await create(space.databaseId("projects"), { name: "Editor project" });
    const person = await create(space.databaseId("people"), { name: "Editor friend", emails: "friend@editor.example" });
    const database = await cp.createDatabase({ name: "Editor database" });
    await cp.createProperty({ databaseId: database.id, key: "name", name: "Name", type: "title" });
    const row = await create(database.id, { name: "Editor row" });
    await cp.updateItem({
      databaseId: space.databaseId("people"),
      itemId: copy,
      propertiesPatch: {
        phones: "+420 999 999 999",
        relationship: "doctor",
        birthday: "1960-05-06",
      },
    });
    return { task, project: inner, person, database: database.id, row };
  });

  // Only the system writes a last contact, so a later one is planted on the copy.
  await adminPool.query(
    `UPDATE items SET properties = properties || '{"lastContact":"2027-01-01"}' WHERE tenant_id = $1 AND id = $2`,
    [shared.spaceId, copy],
  );
  // The owner reads Czech, and renames an option the copy has, which is no change of a member.
  await updateUserLocale(adminPool, owner.userId, "cs");
  await owner.world.run(async () => {
    const contact = await owner.world.cp.getPropertyByKey(owner.world.databaseId("people"), "contact");
    const signal = z
      .object({ options: z.array(z.object({ key: z.string(), label: z.string().optional() })) })
      .parse(contact?.config)
      .options.find((option) => option.label === "Signal");
    if (!contact || !signal) throw new Error("People has no option Signal");
    await owner.world.cp.updatePropertyOption(contact.id, signal.key, { label: "Signal app" }, "en");
  });
  // The owner changes the original meanwhile, in a field no member touches.
  await owner.world.run(() =>
    owner.world.cp.updateItem({
      databaseId: owner.world.databaseId("people"),
      itemId: project.contacts.person,
      propertiesPatch: { emails: "petra@new.example" },
    }),
  );

  strangerBefore = await snapshotTenant(adminPool, strangerId);
  await end();
  strangerAfter = await snapshotTenant(adminPool, strangerId);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

describe("a project that comes back", () => {
  it("ends the transfer and leaves the space deleting with no active member", async () => {
    expect(await transfersOf(adminPool, project.projects.root)).toMatchObject([
      { state: "done" },
      { state: "done", attempts: 0, error_code: null },
    ]);
    const { rows } = await adminPool.query<{ status: string; active: number }>(
      `SELECT t.status, (SELECT count(*)::int FROM tenant_memberships m WHERE m.tenant_id = t.id AND m.state = 'active')
              AS active FROM tenants t WHERE t.id = $1`,
      [shared.spaceId],
    );
    expect(rows).toEqual([{ status: "deleting", active: 0 }]);
  });

  it("refuses every write of a former member", async () => {
    const space = asEditor(shared, () => withTransaction(pool, async () => undefined));
    await expect(space).rejects.toMatchObject({ name: "NotFoundError" });
  });

  it("has every item of the project once, what the editor made included", async () => {
    const items = await itemsOf(owner.tenantId);
    for (const id of [...project.moved, made.task, made.project, made.person, made.row]) {
      expect(items.has(id), id).toBe(true);
    }
    expect(items.get(made.task)?.created_by).toBeNull();
    const { rows } = await adminPool.query("SELECT id FROM databases WHERE tenant_id = $1 AND id = $2", [
      owner.tenantId,
      made.database,
    ]);
    expect(rows).toHaveLength(1);
  });

  it("leaves the originals of people and companies once, with what the editor changed on a returned page", async () => {
    const items = await itemsOf(owner.tenantId);
    const people = [...items.values()].filter((item) => item.database === "people" && !item.trashed);
    expect(people.map((item) => item.properties.name).sort()).toEqual([
      "Editor friend",
      "Me",
      "PRIVATE colleague of a person",
      "Petra Green",
    ]);
    expect(items.get(project.contacts.person)?.properties).toMatchObject({
      phones: "+420 111 222 333",
      relationship: "therapist",
      birthday: "1951-02-03",
      emails: "petra@new.example",
      // The later of the two dates holds.
      lastContact: "2027-01-01",
    });
    const [returned, ...others] = await returnedPagesOf(adminPool, owner.tenantId, project.contacts.person);
    expect(others).toEqual([]);
    const markdown = async (itemId: string) =>
      JSON.stringify(
        await runInTenant(owner.tenantId, () => withTransaction(pool, (client) => readPageMarkdown(client, itemId))),
      );
    const page = await markdown(returned ?? "");
    for (const noted of ["+420 999 999 999", "1960-05-06", "Lékař"]) expect(page).toContain(noted);
    for (const unsaid of ["petra@green.example", "petra@new.example", "2027-01-01", "Signal"])
      expect(page).not.toContain(unsaid);
    for (const noted of ["+420 999 999 999", "1960-05-06"]) {
      expect(await markdown(project.contacts.person)).not.toContain(noted);
    }
  });

  it("lets mail find the person the editor made by the address", async () => {
    const { rows } = await adminPool.query<{ item_id: string }>(
      "SELECT item_id FROM person_email_index WHERE tenant_id = $1 AND email = 'friend@editor.example'",
      [owner.tenantId],
    );
    expect(rows).toEqual([{ item_id: made.person }]);
  });

  it("changes nothing of another person's tenant", () => {
    expect([...differenceOf(strangerBefore, strangerAfter).keys()]).toEqual([]);
  });

  it("is erased with its space by the purge, and shares and ends again with no row doubled", async () => {
    await purgeDeletedTenants(pool);
    expect(await snapshotTenant(adminPool, shared.spaceId)).toEqual(new Map());
    const first = await rowCounts(adminPool, owner.tenantId);
    expect(first.items).toBeGreaterThan(before.items ?? 0);

    shared = await shareWithEditor(adminPool, pool, owner, project.projects.root, shared.editor);
    await end();
    await purgeDeletedTenants(pool);

    expect(await rowCounts(adminPool, owner.tenantId)).toEqual(first);
  });
});
