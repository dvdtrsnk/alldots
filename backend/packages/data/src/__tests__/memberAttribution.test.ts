import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { getDocByItemId, getOrCreateDoc } from "../docs/docsStore.js";
import { mutateDocWithClient } from "../docs/docPersistence.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { leaveSpace, removeSpaceMember } from "../tenancy/spaceMembers.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import type { ItemRow } from "../types.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";

// A write is attributed to the acting user of its scope; the `member` property holds only active members of the
// item's tenant. Everything runs on the runtime role pool.

interface Person {
  userId: string;
  tenantId: string;
}

interface Space {
  id: string;
  owner: Person;
  editor: Person;
  otherEditor: Person;
  tasksDatabaseId: string;
}

let adminPool: Pool;
let pool: Pool;
let chokePoint: ChokePoint;

async function newPerson(): Promise<Person> {
  const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
  const user = await createUser(adminPool, {
    email: `${randomUUID()}@example.test`,
    passwordHash: await hashPassword("s3cret-password"),
    tenantId,
  });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, tenantId };
}

async function tasksDatabaseIdOf(tenantId: string): Promise<string> {
  const tasks = await runInTenant(tenantId, () =>
    withTransaction(pool, (client) => getDatabaseByModuleId(client, TASKS_MODULE_ID)),
  );
  if (!tasks) throw new Error("The tenant has no Tasks database");
  return tasks.id;
}

async function newSpace(): Promise<Space> {
  const owner = await newPerson();
  const editor = await newPerson();
  const otherEditor = await newPerson();
  const id = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "Shared" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, id, editor.userId, "editor");
      await activateMembership(client, id, otherEditor.userId, "editor");
    }),
  );
  return { id, owner, editor, otherEditor, tasksDatabaseId: await tasksDatabaseIdOf(id) };
}

const asEditor = <T>(space: Space, person: Person, fn: () => Promise<T>): Promise<T> =>
  runInSpace(space.id, { userId: person.userId, role: "editor" }, fn);

const storedItemSchema = z.object({
  created_by: z.string().nullable(),
  last_edited_by: z.string().nullable(),
  version: z.string(),
});

async function storedItem(itemId: string): Promise<z.infer<typeof storedItemSchema>> {
  const { rows } = await adminPool.query("SELECT created_by, last_edited_by, version::text FROM items WHERE id = $1", [
    itemId,
  ]);
  return storedItemSchema.parse(rows[0]);
}

function propertiesOf(item: ItemRow): unknown {
  return item.properties;
}

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  chokePoint = createChokePoint(pool);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

describe("item attribution", () => {
  it("names the creating member and the member of each later update in a space", async () => {
    const space = await newSpace();
    const created = await asEditor(space, space.editor, () =>
      chokePoint.createItem({ databaseId: space.tasksDatabaseId, properties: { name: "Task" } }),
    );
    expect(created).toMatchObject({ createdBy: space.editor.userId, lastEditedBy: space.editor.userId });

    const updated = await asEditor(space, space.otherEditor, () =>
      chokePoint.updateItem({
        databaseId: space.tasksDatabaseId,
        itemId: created.id,
        propertiesPatch: { name: "Renamed" },
      }),
    );
    expect(updated).toMatchObject({ createdBy: space.editor.userId, lastEditedBy: space.otherEditor.userId });
    expect(await storedItem(created.id)).toMatchObject({
      created_by: space.editor.userId,
      last_edited_by: space.otherEditor.userId,
    });
  });

  it("names the session user of a personal tenant", async () => {
    const person = await newPerson();
    const databaseId = await tasksDatabaseIdOf(person.tenantId);
    const created = await runInTenant(
      person.tenantId,
      () => chokePoint.createItem({ databaseId, properties: { name: "Mine" } }),
      person.userId,
    );
    expect(created).toMatchObject({ createdBy: person.userId, lastEditedBy: person.userId });
    expect(await storedItem(created.id)).toMatchObject({ created_by: person.userId, last_edited_by: person.userId });
  });

  it("records no user for a write with no acting member and leaves the last editor as it was", async () => {
    const space = await newSpace();
    const created = await runInTenant(space.id, () =>
      chokePoint.createItem({ databaseId: space.tasksDatabaseId, properties: { name: "System" } }),
    );
    expect(created).toMatchObject({ createdBy: null, lastEditedBy: null });

    const edited = await asEditor(space, space.editor, () =>
      chokePoint.updateItem({
        databaseId: space.tasksDatabaseId,
        itemId: created.id,
        propertiesPatch: { name: "By a member" },
      }),
    );
    expect(edited).toMatchObject({ createdBy: null, lastEditedBy: space.editor.userId });

    const systemEdit = await runInTenant(space.id, () =>
      chokePoint.updateItem({
        databaseId: space.tasksDatabaseId,
        itemId: created.id,
        propertiesPatch: { name: "By the system" },
      }),
    );
    expect(systemEdit).toMatchObject({ createdBy: null, lastEditedBy: space.editor.userId });
    expect((await storedItem(created.id)).last_edited_by).toBe(space.editor.userId);
  });
});

describe("page attribution", () => {
  it("names the member who edited the page, and keeps them through an edit with no acting member", async () => {
    const space = await newSpace();
    const item = await runInTenant(space.id, () =>
      chokePoint.createItem({ databaseId: space.tasksDatabaseId, properties: { name: "Page host" } }),
    );
    const edit = (origin: "user" | "system") => (client: PoolClient) =>
      getOrCreateDoc(client, item.id, "page").then((doc) =>
        mutateDocWithClient(client, doc.id, origin, (ydoc) => {
          ydoc.getText("probe").insert(0, randomUUID());
        }),
      );
    const doc = async () =>
      runInTenant(space.id, () => withTransaction(pool, (client) => getDocByItemId(client, item.id)));

    await asEditor(space, space.editor, () => withTransaction(pool, edit("user")));
    expect(await doc()).toMatchObject({ lastEditedBy: "user", lastEditedByUserId: space.editor.userId });

    await asEditor(space, space.otherEditor, () => withTransaction(pool, edit("user")));
    expect(await doc()).toMatchObject({ lastEditedByUserId: space.otherEditor.userId });

    await runInTenant(space.id, () => withTransaction(pool, edit("system")));
    expect(await doc()).toMatchObject({ lastEditedBy: "system", lastEditedByUserId: space.otherEditor.userId });
  });

  it("names the session user of a personal tenant", async () => {
    const person = await newPerson();
    const databaseId = await tasksDatabaseIdOf(person.tenantId);
    const read = await runInTenant(
      person.tenantId,
      async () => {
        const item = await chokePoint.createItem({ databaseId, properties: { name: "Mine" } });
        await withTransaction(pool, async (client) => {
          const doc = await getOrCreateDoc(client, item.id, "page");
          await mutateDocWithClient(client, doc.id, "user", (ydoc) => ydoc.getText("probe").insert(0, "text"));
        });
        return withTransaction(pool, (client) => getDocByItemId(client, item.id));
      },
      person.userId,
    );
    expect(read).toMatchObject({ lastEditedByUserId: person.userId });
  });
});

describe("the member property", () => {
  async function newTask(space: Space, assignees?: string[]): Promise<ItemRow> {
    return runInTenant(space.id, () =>
      chokePoint.createItem({
        databaseId: space.tasksDatabaseId,
        properties: { name: "Task", ...(assignees === undefined ? {} : { assignees }) },
      }),
    );
  }

  const assign = (space: Space, itemId: string, assignees: unknown) =>
    asEditor(space, space.editor, () =>
      chokePoint.updateItem({ databaseId: space.tasksDatabaseId, itemId, propertiesPatch: { assignees } }),
    );

  it("gives the Tasks of a space `assignees` and the Tasks of a personal tenant none", async () => {
    const space = await newSpace();
    const person = await newPerson();
    const keys = async (tenantId: string, databaseId: string) =>
      (await runInTenant(tenantId, () => chokePoint.listProperties(databaseId))).map((property) => property.key);
    expect(await keys(space.id, space.tasksDatabaseId)).toContain("assignees");
    expect(await keys(person.tenantId, await tasksDatabaseIdOf(person.tenantId))).not.toContain("assignees");
    const property = (await runInTenant(space.id, () => chokePoint.listProperties(space.tasksDatabaseId))).find(
      (candidate) => candidate.key === "assignees",
    );
    expect(property).toMatchObject({ type: "member", owner: "user" });
  });

  it("accepts the active members of the space on create and update", async () => {
    const space = await newSpace();
    const created = await newTask(space, [space.editor.userId, space.owner.userId]);
    expect(propertiesOf(created)).toMatchObject({ assignees: [space.editor.userId, space.owner.userId] });
    const cleared = await assign(space, created.id, []);
    expect(propertiesOf(cleared)).toMatchObject({ assignees: [] });
    const set = await assign(space, created.id, [space.otherEditor.userId]);
    expect(propertiesOf(set)).toMatchObject({ assignees: [space.otherEditor.userId] });
  });

  it("refuses a user who is not an active member and changes nothing", async () => {
    const space = await newSpace();
    const otherSpace = await newSpace();
    const stranger = await newPerson();
    const left = await newPerson();
    const removed = await newPerson();
    await runAsSystem("test", () =>
      withTransaction(pool, async (client) => {
        await activateMembership(client, space.id, left.userId, "editor");
        await activateMembership(client, space.id, removed.userId, "editor");
      }),
    );
    await runAsSystem("test", () => leaveSpace(pool, space.id, left.userId));
    await runAsSystem("test", () =>
      removeSpaceMember(pool, { spaceId: space.id, actorUserId: space.owner.userId, memberUserId: removed.userId }),
    );
    const task = await newTask(space, [space.editor.userId]);
    const before = await storedItem(task.id);
    const countBefore = (await runInTenant(space.id, () => chokePoint.listItems(space.tasksDatabaseId))).items.length;

    for (const userId of [
      stranger.userId,
      left.userId,
      removed.userId,
      otherSpace.editor.userId,
      randomUUID(),
      space.owner.tenantId,
    ]) {
      await expect(assign(space, task.id, [space.editor.userId, userId])).rejects.toMatchObject({
        status: 400,
        code: "validation_failed",
      });
      await expect(newTask(space, [userId])).rejects.toMatchObject({ status: 400, code: "validation_failed" });
    }
    await expect(assign(space, task.id, [space.editor.userId, space.editor.userId])).rejects.toMatchObject({
      status: 400,
    });
    await expect(assign(space, task.id, "not a list")).rejects.toMatchObject({ status: 400 });
    await expect(assign(space, task.id, [space.editor.userId.toUpperCase()])).rejects.toMatchObject({ status: 400 });

    expect(await storedItem(task.id)).toEqual(before);
    const items = (await runInTenant(space.id, () => chokePoint.listItems(space.tasksDatabaseId))).items;
    expect(items.length).toBe(countBefore);
    expect(propertiesOf(items.find((item) => item.id === task.id)!)).toMatchObject({
      assignees: [space.editor.userId],
    });
  });

  it("keeps a member assigned to a finished task after they leave and refuses to assign them again", async () => {
    const space = await newSpace();
    const task = await newTask(space, [space.otherEditor.userId]);
    await asEditor(space, space.editor, () =>
      chokePoint.updateItem({
        databaseId: space.tasksDatabaseId,
        itemId: task.id,
        propertiesPatch: { status: "done" },
      }),
    );
    await runAsSystem("test", () => leaveSpace(pool, space.id, space.otherEditor.userId));

    const read = await runInTenant(space.id, () => chokePoint.getItem(space.tasksDatabaseId, task.id));
    expect(propertiesOf(read!)).toMatchObject({ assignees: [space.otherEditor.userId] });
    await expect(assign(space, task.id, [space.otherEditor.userId])).rejects.toMatchObject({ status: 400 });
    await expect(
      asEditor(space, space.editor, () =>
        chokePoint.updateItem({
          databaseId: space.tasksDatabaseId,
          itemId: task.id,
          propertiesPatch: { name: "Unrelated edit" },
        }),
      ),
    ).resolves.toMatchObject({ properties: { name: "Unrelated edit", assignees: [space.otherEditor.userId] } });
  });

  it("filters by `in`, `is_empty` and `is_not_empty` and refuses every other condition", async () => {
    const space = await newSpace();
    const forEditor = await newTask(space, [space.editor.userId]);
    const forBoth = await newTask(space, [space.editor.userId, space.otherEditor.userId]);
    const forOwner = await newTask(space, [space.owner.userId]);
    const unassigned = await newTask(space);
    const cleared = await newTask(space, []);
    const idsFor = async (filter: unknown): Promise<string[]> => {
      const result = await runInTenant(space.id, () =>
        chokePoint.queryDatabaseItems(space.tasksDatabaseId, { filter }),
      );
      return result.items.map((item) => item.id).sort();
    };

    expect(await idsFor({ type: "in", property: "assignees", value: [space.editor.userId] })).toEqual(
      [forEditor.id, forBoth.id].sort(),
    );
    expect(
      await idsFor({ type: "in", property: "assignees", value: [space.otherEditor.userId, space.owner.userId] }),
    ).toEqual([forBoth.id, forOwner.id].sort());
    expect(await idsFor({ type: "is_empty", property: "assignees" })).toEqual([unassigned.id, cleared.id].sort());
    expect(await idsFor({ type: "is_not_empty", property: "assignees" })).toEqual(
      [forEditor.id, forBoth.id, forOwner.id].sort(),
    );

    for (const type of ["equals", "not_equals", "contains", "not_contains", "starts_with", "ends_with"] as const) {
      await expect(idsFor({ type, property: "assignees", value: space.editor.userId })).rejects.toMatchObject({
        status: 400,
      });
    }
  });

  it("is not sortable and has no facet", async () => {
    const space = await newSpace();
    await expect(
      runInTenant(space.id, () =>
        chokePoint.queryDatabaseItems(space.tasksDatabaseId, { sort: [{ property: "assignees", direction: "asc" }] }),
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      runInTenant(space.id, () =>
        chokePoint.getDatabaseFacets({ databaseId: space.tasksDatabaseId, facets: ["assignees"] }),
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("can be created like any non-relation type and is neither converted to nor from another type", async () => {
    const space = await newSpace();
    const database = await runInTenant(space.id, () => chokePoint.createDatabase({ name: "Own" }));
    const created = await runInTenant(space.id, () =>
      chokePoint.createProperty({ databaseId: database.id, key: "owners", name: "Owners", type: "member" }),
    );
    expect(created.type).toBe("member");
    const text = await runInTenant(space.id, () =>
      chokePoint.createProperty({ databaseId: database.id, key: "note", name: "Note", type: "text" }),
    );
    await expect(runInTenant(space.id, () => chokePoint.changePropertyType(created.id, "text"))).rejects.toMatchObject({
      status: 400,
    });
    await expect(runInTenant(space.id, () => chokePoint.changePropertyType(text.id, "member"))).rejects.toMatchObject({
      status: 400,
    });
  });
});
