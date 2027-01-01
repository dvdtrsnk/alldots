import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { runAsSystem, runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { setInvalidationHook, type InvalidationEvent } from "../realtimeHook.js";
import { CALENDARS_MODULE_ID } from "../seed/calendarsKeys.js";
import { EVENTS_MODULE_ID, PROJECTS_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { detachUsersFromSpaces } from "../tenancy/spaceMemberErasure.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { startTaskSeries } from "../testSupport/taskSeriesFixtures.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";

// A personal property keeps one value per member in a space, written through the personal route and read back as the
// reading member's own. Everything runs on the runtime role pool.

interface Member {
  userId: string;
  role: SpaceMemberRole;
}

interface Space {
  id: string;
  owner: Member;
  editor: Member;
  viewer: Member;
  projectsDatabaseId: string;
  tasksDatabaseId: string;
  eventsDatabaseId: string;
  calendarsDatabaseId: string;
}

let adminPool: Pool;
let pool: Pool;
let chokePoint: ChokePoint;
const events: InvalidationEvent[] = [];

async function newUser(): Promise<{ userId: string; tenantId: string }> {
  const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
  const user = await createUser(adminPool, {
    email: `${randomUUID()}@example.test`,
    passwordHash: await hashPassword("s3cret-password"),
    tenantId,
  });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, tenantId };
}

async function databaseIdOf(tenantId: string, moduleId: string): Promise<string> {
  const database = await runInTenant(tenantId, () =>
    withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId)),
  );
  if (!database) throw new Error(`The tenant has no ${moduleId} database`);
  return database.id;
}

async function newSpace(): Promise<Space> {
  const ownerId = (await newUser()).userId;
  const editorId = (await newUser()).userId;
  const viewerId = (await newUser()).userId;
  const id = await createSeededSpace(pool, { ownerUserId: ownerId, name: "Shared" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, id, editorId, "editor");
      await activateMembership(client, id, viewerId, "viewer");
    }),
  );
  return {
    id,
    owner: { userId: ownerId, role: "owner" },
    editor: { userId: editorId, role: "editor" },
    viewer: { userId: viewerId, role: "viewer" },
    projectsDatabaseId: await databaseIdOf(id, PROJECTS_MODULE_ID),
    tasksDatabaseId: await databaseIdOf(id, TASKS_MODULE_ID),
    eventsDatabaseId: await databaseIdOf(id, EVENTS_MODULE_ID),
    calendarsDatabaseId: await databaseIdOf(id, CALENDARS_MODULE_ID),
  };
}

const as = <T>(space: Space, member: Member, fn: () => Promise<T>): Promise<T> =>
  runInSpace(space.id, { userId: member.userId, role: member.role }, fn);

async function createProject(space: Space, name: string, extra: Record<string, unknown> = {}) {
  return as(space, space.editor, () =>
    chokePoint.createItem({ databaseId: space.projectsDatabaseId, properties: { name, ...extra } }),
  );
}

const setValues = (space: Space, member: Member, itemId: string, values: Record<string, unknown>) =>
  as(space, member, () =>
    chokePoint.setPersonalValues({ itemId, values }, member.userId, member.userId, { writerKind: "user" }),
  );

async function storedValueCount(tenantId: string): Promise<number> {
  const { rows } = await adminPool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM member_property_values WHERE tenant_id = $1",
    [tenantId],
  );
  return Number(rows[0]?.count);
}

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  chokePoint = createChokePoint(pool);
  setInvalidationHook((event) => events.push(event));
});

afterEach(() => {
  events.length = 0;
});

afterAll(async () => {
  setInvalidationHook(() => {});
  await pool?.end();
  await adminPool?.end();
});

describe("each member's own values of a shared item", () => {
  it("are read back by the member who set them on the detail, the list, a database query and a view query", async () => {
    const space = await newSpace();
    const project = await createProject(space, "Garden");
    await setValues(space, space.editor, project.id, { pinned: true, privateNote: "editor's note" });
    await setValues(space, space.viewer, project.id, { pinned: true, pinnedOrder: 7, privateNote: "viewer's note" });
    const view = await as(space, space.editor, () =>
      chokePoint.createView({ databaseId: space.projectsDatabaseId, type: "table", name: "All projects" }),
    );

    const own = async (member: Member) => {
      const detail = await as(space, member, () => chokePoint.getItem(space.projectsDatabaseId, project.id));
      const listed = await as(space, member, () => chokePoint.listItems(space.projectsDatabaseId));
      const queried = await as(space, member, () =>
        chokePoint.queryDatabaseItems(space.projectsDatabaseId, { includeCount: true }),
      );
      const viewed = await as(space, member, () => chokePoint.queryViewItems(view.id, {}));
      const rows = [
        detail,
        listed.items.find((item) => item.id === project.id),
        queried.items.find((item) => item.id === project.id),
        viewed.items.find((item) => item.id === project.id),
      ];
      return rows.map((row) => [row?.properties.pinned, row?.properties.pinnedOrder, row?.properties.privateNote]);
    };

    const editorView = [true, 1, "editor's note"];
    const viewerView = [true, 7, "viewer's note"];
    expect(await own(space.editor)).toEqual([editorView, editorView, editorView, editorView]);
    expect(await own(space.viewer)).toEqual([viewerView, viewerView, viewerView, viewerView]);
    const none = [undefined, undefined, undefined];
    expect(await own(space.owner)).toEqual([none, none, none, none]);
  });

  it("read the property's default for a member who set none, and a member's own value over it", async () => {
    const space = await newSpace();
    const calendar = (await as(space, space.owner, () => chokePoint.listItems(space.calendarsDatabaseId))).items[0];
    if (!calendar) throw new Error("The space has no calendar");

    await setValues(space, space.viewer, calendar.id, { notify: false });

    const notifyOf = async (member: Member) =>
      (await as(space, member, () => chokePoint.getItem(space.calendarsDatabaseId, calendar.id)))?.properties.notify;
    expect(await notifyOf(space.editor)).toBe(true);
    expect(await notifyOf(space.viewer)).toBe(false);
    await setValues(space, space.viewer, calendar.id, { notify: null });
    expect(await notifyOf(space.viewer)).toBe(true);
  });

  it("are not read in a scope without a member, and are not in the shared item", async () => {
    const space = await newSpace();
    const project = await createProject(space, "Garden");
    await setValues(space, space.editor, project.id, { pinned: true });

    const read = await runInTenant(space.id, () => chokePoint.getItem(space.projectsDatabaseId, project.id));
    expect(read?.properties.pinned).toBeUndefined();
    const { rows } = await adminPool.query<{ properties: Record<string, unknown> }>(
      "SELECT properties FROM items WHERE id = $1",
      [project.id],
    );
    expect(rows[0]?.properties).not.toHaveProperty("pinned");
  });

  it("are left out of the facets of the database", async () => {
    const space = await newSpace();
    const project = await createProject(space, "Garden");
    await setValues(space, space.editor, project.id, { pinned: true });

    const facets = await as(space, space.editor, () =>
      chokePoint.getDatabaseFacets({ databaseId: space.projectsDatabaseId, facets: ["pinned", "status"] }),
    );
    expect(facets.map((facet) => ("property" in facet ? facet.property : facet.path.join(".")))).toEqual(["status"]);
  });

  it("filter and sort a database query by the reading member's own pins", async () => {
    const space = await newSpace();
    const [first, second, third, unpinned] = [
      await createProject(space, "First"),
      await createProject(space, "Second"),
      await createProject(space, "Third"),
      await createProject(space, "Unpinned"),
    ];
    for (const project of [first, second, third]) await setValues(space, space.editor, project.id, { pinned: true });
    await setValues(space, space.editor, first.id, { pinnedOrder: 10 });
    await setValues(space, space.owner, third.id, { pinned: true });
    await setValues(space, space.owner, unpinned.id, { pinned: false });

    const pinnedBy = async (member: Member): Promise<string[]> => {
      const page = await as(space, member, () =>
        chokePoint.queryDatabaseItems(space.projectsDatabaseId, {
          filter: { type: "equals", property: "pinned", value: true },
          sort: [{ property: "pinnedOrder", direction: "asc" }],
          limit: 2,
        }),
      );
      const names = page.items.map((item) => String(item.properties.name));
      if (page.nextCursor === null) return names;
      const rest = await as(space, member, () =>
        chokePoint.queryDatabaseItems(space.projectsDatabaseId, {
          filter: { type: "equals", property: "pinned", value: true },
          sort: [{ property: "pinnedOrder", direction: "asc" }],
          limit: 2,
          cursor: page.nextCursor,
        }),
      );
      return [...names, ...rest.items.map((item) => String(item.properties.name))];
    };

    expect(await pinnedBy(space.editor)).toEqual(["Second", "Third", "First"]);
    expect(await pinnedBy(space.owner)).toEqual(["Third"]);
    expect(await pinnedBy(space.viewer)).toEqual([]);
    const view = await as(space, space.editor, () =>
      chokePoint.createView({
        databaseId: space.projectsDatabaseId,
        type: "table",
        name: "Pinned",
        config: {
          filter: { type: "equals", property: "pinned", value: true },
          sort: [{ property: "pinnedOrder", direction: "asc" }],
        },
      }),
    );
    const viewed = await as(space, space.editor, () => chokePoint.queryViewItems(view.id, {}));
    expect(viewed.items.map((item) => item.properties.name)).toEqual(["Second", "Third", "First"]);
  });
});

describe("the personal route", () => {
  it("lets a viewer write their own values while their item write of the same property is refused", async () => {
    const space = await newSpace();
    const project = await createProject(space, "Garden");

    await expect(setValues(space, space.viewer, project.id, { pinned: true })).resolves.toMatchObject({
      properties: { pinned: true },
    });
    await expect(
      as(space, space.viewer, () =>
        chokePoint.updateItem({
          databaseId: space.projectsDatabaseId,
          itemId: project.id,
          propertiesPatch: { pinned: true },
        }),
      ),
    ).rejects.toMatchObject({ status: 403, code: "space_read_only" });
  });

  it.each([
    ["a property that is not personal", { name: "Renamed" }],
    ["an unknown key", { nothingLikeThis: true }],
    ["a value of the wrong type", { pinned: "yes" }],
    ["an empty write", {}],
  ])("refuses %s with 400 and writes nothing", async (_label, values) => {
    const space = await newSpace();
    const project = await createProject(space, "Garden");
    events.length = 0;

    await expect(setValues(space, space.editor, project.id, values)).rejects.toMatchObject({
      code: "validation_failed",
    });
    expect(await storedValueCount(space.id)).toBe(0);
    expect(events).toEqual([]);
  });

  it("refuses a value outside the reminder range of an Event and takes one inside it", async () => {
    const space = await newSpace();
    const event = await as(space, space.editor, () =>
      chokePoint.createItem({
        databaseId: space.eventsDatabaseId,
        properties: { name: "Standup", date: "2026-12-20" },
      }),
    );

    await expect(setValues(space, space.editor, event.id, { alertMinutes: 99_999 })).rejects.toMatchObject({
      code: "validation_failed",
    });
    expect(await storedValueCount(space.id)).toBe(0);
    await expect(setValues(space, space.editor, event.id, { alertMinutes: 15 })).resolves.toMatchObject({
      properties: { alertMinutes: 15 },
    });
  });

  it("takes an Event answer from its options and refuses another", async () => {
    const space = await newSpace();
    const event = await as(space, space.editor, () =>
      chokePoint.createItem({
        databaseId: space.eventsDatabaseId,
        properties: { name: "Standup", date: "2026-12-20" },
      }),
    );

    await expect(setValues(space, space.viewer, event.id, { response: "declined" })).resolves.toMatchObject({
      properties: { response: "declined" },
    });
    await expect(setValues(space, space.viewer, event.id, { response: "maybe" })).rejects.toMatchObject({
      code: "validation_failed",
    });
  });

  it("announces the write to the member alone and publishes no shared item invalidation", async () => {
    const space = await newSpace();
    const project = await createProject(space, "Garden");
    events.length = 0;

    await setValues(space, space.editor, project.id, { pinned: true });

    expect(events).toEqual([
      expect.objectContaining({
        scope: "item",
        itemId: project.id,
        databaseId: space.projectsDatabaseId,
        userId: space.editor.userId,
      }),
    ]);
  });

  it("does not announce a refused write", async () => {
    const space = await newSpace();
    const project = await createProject(space, "Garden");
    events.length = 0;

    await expect(setValues(space, space.editor, project.id, { pinned: "yes" })).rejects.toBeDefined();
    expect(events).toEqual([]);
  });

  it("answers an item of another tenant like an unknown id", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const foreign = await createProject(other, "Elsewhere");

    const refused = await setValues(space, space.editor, foreign.id, { pinned: true }).catch((error: unknown) => error);
    const unknown = await setValues(space, space.editor, randomUUID(), { pinned: true }).catch(
      (error: unknown) => error,
    );
    expect(refused).toMatchObject({ code: "not_found" });
    expect(unknown).toMatchObject({ code: "not_found" });
    expect(await storedValueCount(other.id)).toBe(0);
  });
});

describe("a pin", () => {
  const orderOf = async (space: Space, member: Member, itemId: string) =>
    (await as(space, member, () => chokePoint.getItem(space.projectsDatabaseId, itemId)))?.properties.pinnedOrder;

  it("goes last among the member's own pins, whoever else pinned", async () => {
    const space = await newSpace();
    const first = await createProject(space, "First");
    const second = await createProject(space, "Second");

    await setValues(space, space.editor, first.id, { pinned: true });
    await setValues(space, space.editor, second.id, { pinned: true });
    await setValues(space, space.owner, second.id, { pinned: true });

    expect([await orderOf(space, space.editor, first.id), await orderOf(space, space.editor, second.id)]).toEqual([
      1, 2,
    ]);
    expect(await orderOf(space, space.owner, second.id)).toBe(1);
  });

  it("loses its order when the member unpins and takes the next one when they pin again", async () => {
    const space = await newSpace();
    const first = await createProject(space, "First");
    const second = await createProject(space, "Second");
    await setValues(space, space.editor, first.id, { pinned: true });
    await setValues(space, space.editor, second.id, { pinned: true });

    await setValues(space, space.editor, first.id, { pinned: false });
    expect(await orderOf(space, space.editor, first.id)).toBeUndefined();
    await setValues(space, space.editor, first.id, { pinned: true });
    expect(await orderOf(space, space.editor, first.id)).toBe(3);
  });

  it("is refused for a finished project, and every member's pin goes when the project is finished", async () => {
    const space = await newSpace();
    const done = await createProject(space, "Done", { status: "done" });
    const project = await createProject(space, "Garden");

    await expect(setValues(space, space.editor, done.id, { pinned: true })).rejects.toMatchObject({
      code: "validation_failed",
    });
    for (const member of [space.editor, space.viewer, space.owner]) {
      await setValues(space, member, project.id, { pinned: true });
    }
    expect(await storedValueCount(space.id)).toBe(6);

    await as(space, space.editor, () =>
      chokePoint.updateItem({
        databaseId: space.projectsDatabaseId,
        itemId: project.id,
        propertiesPatch: { status: "done" },
      }),
    );

    expect(await storedValueCount(space.id)).toBe(0);
    expect(await orderOf(space, space.owner, project.id)).toBeUndefined();
  });
});

describe("an item write in a space", () => {
  it("is refused with 400 when it names a personal property, and changes nothing", async () => {
    const space = await newSpace();
    const project = await createProject(space, "Garden");
    const before = await runInTenant(space.id, () => chokePoint.getItem(space.projectsDatabaseId, project.id));

    await expect(
      as(space, space.editor, () =>
        chokePoint.updateItem({
          databaseId: space.projectsDatabaseId,
          itemId: project.id,
          propertiesPatch: { name: "Renamed", pinned: true },
        }),
      ),
    ).rejects.toMatchObject({ code: "validation_failed" });
    await expect(
      as(space, space.editor, () =>
        chokePoint.createItem({
          databaseId: space.projectsDatabaseId,
          properties: { name: "Created", privateNote: "mine" },
        }),
      ),
    ).rejects.toMatchObject({ code: "validation_failed" });

    expect(await runInTenant(space.id, () => chokePoint.getItem(space.projectsDatabaseId, project.id))).toEqual(before);
    const projects = await runInTenant(space.id, () => chokePoint.listItems(space.projectsDatabaseId));
    expect(projects.items.map((item) => item.properties.name)).not.toContain("Created");
    expect(await storedValueCount(space.id)).toBe(0);
  });

  it("is refused for the system writer too", async () => {
    const space = await newSpace();
    const project = await createProject(space, "Garden");

    await expect(
      runInTenant(space.id, () =>
        chokePoint.updateItem({
          databaseId: space.projectsDatabaseId,
          itemId: project.id,
          propertiesPatch: { pinned: true },
        }),
      ),
    ).rejects.toMatchObject({ code: "validation_failed" });
  });

  it("copies no personal value into the next occurrence of a task series", async () => {
    const space = await newSpace();
    const task = await as(space, space.editor, () =>
      chokePoint.createItem({
        databaseId: space.tasksDatabaseId,
        properties: { name: "Stretch", date: "2026-12-20" },
      }),
    );
    await runInTenant(space.id, () =>
      startTaskSeries(pool, {
        databaseId: space.tasksDatabaseId,
        itemId: task.id,
        mode: "fixed",
        rule: { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] },
        template: { notifications: true, alarm: true },
      }),
    );

    await as(space, space.editor, () =>
      chokePoint.updateItem({
        databaseId: space.tasksDatabaseId,
        itemId: task.id,
        propertiesPatch: { status: "done" },
      }),
    );

    const tasks = await runInTenant(space.id, () => chokePoint.listItems(space.tasksDatabaseId));
    const occurrences = tasks.items.filter((item) => item.properties.seriesId !== undefined);
    expect(occurrences).toHaveLength(2);
    for (const occurrence of occurrences) {
      expect(occurrence.properties).not.toHaveProperty("notifications");
      expect(occurrence.properties).not.toHaveProperty("alarm");
    }
    expect(await storedValueCount(space.id)).toBe(0);
  });
});

describe("a personal tenant", () => {
  it("keeps a personal property as an ordinary value that the item write and the personal route both set", async () => {
    const { tenantId } = await newUser();
    const projectsDatabaseId = await databaseIdOf(tenantId, PROJECTS_MODULE_ID);
    const project = await runInTenant(tenantId, () =>
      chokePoint.createItem({ databaseId: projectsDatabaseId, properties: { name: "Garden", pinned: true } }),
    );
    expect(project.properties.pinned).toBe(true);

    const viaRoute = await runInTenant(tenantId, () =>
      chokePoint.setPersonalValues({ itemId: project.id, values: { pinned: false } }),
    );
    expect(viaRoute.properties.pinned).toBe(false);
    const { rows } = await adminPool.query<{ properties: Record<string, unknown> }>(
      "SELECT properties FROM items WHERE id = $1",
      [project.id],
    );
    expect(rows[0]?.properties.pinned).toBe(false);
    expect(await storedValueCount(tenantId)).toBe(0);
  });
});

describe("the purge of a member", () => {
  it("deletes every value of theirs and keeps the others'", async () => {
    const space = await newSpace();
    const project = await createProject(space, "Garden");
    await setValues(space, space.editor, project.id, { pinned: true, privateNote: "editor's" });
    await setValues(space, space.owner, project.id, { pinned: true });

    await runAsSystem("test", () => detachUsersFromSpaces(pool, [space.editor.userId]));

    const { rows } = await adminPool.query<{ user_id: string }>(
      "SELECT DISTINCT user_id FROM member_property_values WHERE tenant_id = $1",
      [space.id],
    );
    expect(rows.map((row) => row.user_id)).toEqual([space.owner.userId]);
  });
});
