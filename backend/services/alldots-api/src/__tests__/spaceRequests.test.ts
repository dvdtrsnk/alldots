import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import {
  createChokePoint,
  createUser,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  NotFoundError,
  provisionTenant,
  withTransaction,
  type ChokePoint,
  type PasswordResetMailer,
} from "@alldots/data";
import { createDispatcher } from "../app.js";
import { EXPECTING_WRITES, versionConflictBody } from "./expectingWrites.js";
import { describeWritesHeldThroughDemotion, type HeldWriteCase } from "./heldRequest.js";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// A request in a space reaches the space's rows through a membership read at the edge and again in every
// transaction; the rows of a user's personal tenant and of other spaces stay out of reach.

const PASSWORD = "s3cret-password";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

const errorBody = z.object({ error: z.object({ code: z.string() }) }).strict();
const databaseList = z.object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) });
const itemBody = z.object({ id: z.string(), version: z.string(), properties: z.record(z.string(), z.unknown()) });
const createdDatabase = z.object({ id: z.string() });
const relationList = z.object({ relations: z.array(z.object({ targetItemId: z.string() })) });

interface Caller {
  userId: string;
  tenantId: string;
  headers: Record<string, string>;
}

interface TestSpace {
  id: string;
  owner: Caller;
  editor: Caller;
  viewer: Caller;
  tasksDatabaseId: string;
  peopleDatabaseId: string;
}

describe("requests in a space", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let chokePoint: ChokePoint;
  let server: Server;
  let baseUrl: string;
  let space: TestSpace;
  let stranger: Caller;

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    await resetDatabase(adminPool);
    chokePoint = createChokePoint(runtimePool);
    const dispatch = await createDispatcher(runtimePool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-blobs-${randomUUID()}`)),
      maxFileSizeBytes: 10 * 1024 * 1024,
    });
    server = createServer(dispatch);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    baseUrl = `http://127.0.0.1:${address.port}`;
    stranger = await newCaller();
    space = await newSpace();
  }, 180_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await runtimePool?.end();
  });

  /** A signed-in user of a provisioned personal tenant. */
  async function newCaller(): Promise<Caller> {
    const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
    const email = `${randomUUID()}@example.test`;
    const user = await createUser(adminPool, {
      tenantId,
      email,
      passwordHash: await hashPassword(PASSWORD),
      locale: "en",
    });
    await provisionTenant(runtimePool, tenantId);
    const { token } = await runInTenant(tenantId, () =>
      login(adminPool, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
    );
    return {
      userId: user.id,
      tenantId,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    };
  }

  /** Raw SQL: the membership writers belong to a later issue. */
  async function addMember(spaceId: string, user: Caller, role: SpaceMemberRole, state = "active"): Promise<void> {
    await adminPool.query("INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, $3, $4)", [
      spaceId,
      user.userId,
      role,
      state,
    ]);
  }

  async function setMembership(spaceId: string, user: Caller, role: SpaceMemberRole, state = "active") {
    await adminPool.query("UPDATE tenant_memberships SET role = $3, state = $4 WHERE tenant_id = $1 AND user_id = $2", [
      spaceId,
      user.userId,
      role,
      state,
    ]);
  }

  async function newSpace(): Promise<TestSpace> {
    const owner = await newCaller();
    const editor = await newCaller();
    const viewer = await newCaller();
    const id = await createSeededSpace(runtimePool, { ownerUserId: owner.userId, name: "Shared" });
    await addMember(id, editor, "editor");
    await addMember(id, viewer, "viewer");
    const databases = databaseList.parse(
      await (await fetch(`${baseUrl}/api/spaces/${id}/api/databases`, { headers: owner.headers })).json(),
    ).databases;
    const databaseId = (key: string): string => {
      const found = databases.find((database) => database.key === key);
      if (!found) throw new Error(`The space has no ${key} database`);
      return found.id;
    };
    return { id, owner, editor, viewer, tasksDatabaseId: databaseId("tasks"), peopleDatabaseId: databaseId("people") };
  }

  const spaceUrl = (spaceId: string, path: string): string => `${baseUrl}/api/spaces/${spaceId}${path}`;
  const call = (url: string, caller: Caller, method = "GET", body?: unknown): Promise<Response> =>
    fetch(url, {
      method,
      headers: caller.headers,
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
  const inSpace = (caller: Caller, method: string, path: string, body?: unknown, spaceId = space.id) =>
    call(spaceUrl(spaceId, `/api${path}`), caller, method, body);

  async function createTask(caller: Caller, name: string): Promise<z.infer<typeof itemBody>> {
    const response = await inSpace(caller, "POST", `/databases/${space.tasksDatabaseId}/items`, {
      properties: { name },
    });
    expect(response.status).toBe(201);
    return itemBody.parse(await response.json());
  }

  async function createPerson(caller: Caller, name: string): Promise<z.infer<typeof itemBody>> {
    const response = await inSpace(caller, "POST", `/databases/${space.peopleDatabaseId}/items`, {
      properties: { name },
    });
    expect(response.status).toBe(201);
    return itemBody.parse(await response.json());
  }

  const tenantOfItem = async (itemId: string): Promise<string | undefined> =>
    (await adminPool.query<{ tenant_id: string }>("SELECT tenant_id FROM items WHERE id = $1", [itemId])).rows[0]
      ?.tenant_id;

  describe("an editor", () => {
    it("reads and writes items and relations of the space, and the rows land in the space tenant only", async () => {
      const task = await createTask(space.editor, "Pack the tent");
      const person = await createPerson(space.editor, "Ann");

      expect(await tenantOfItem(task.id)).toBe(space.id);
      expect(await tenantOfItem(person.id)).toBe(space.id);

      const read = await inSpace(space.editor, "GET", `/items/${task.id}`);
      expect(read.status).toBe(200);
      expect(itemBody.parse(await read.json()).properties.name).toBe("Pack the tent");

      const patched = await inSpace(space.editor, "PATCH", `/items/${task.id}`, {
        properties: { name: "Pack the big tent" },
        ifVersion: task.version,
      });
      expect(patched.status).toBe(200);

      expect((await inSpace(space.editor, "PUT", `/items/${task.id}/relations/people/${person.id}`)).status).toBe(200);
      const relations = await inSpace(space.owner, "GET", `/items/${task.id}/relations`);
      expect(relationList.parse(await relations.json()).relations.map((edge) => edge.targetItemId)).toEqual([
        person.id,
      ]);
      expect((await inSpace(space.editor, "DELETE", `/items/${task.id}/relations/people/${person.id}`)).status).toBe(
        200,
      );

      expect((await inSpace(space.editor, "DELETE", `/items/${task.id}`)).status).toBe(200);
      expect((await inSpace(space.editor, "POST", `/items/${task.id}/restore`)).status).toBe(200);

      const personal = await call(`${baseUrl}/api/items/${task.id}`, space.editor);
      expect(personal.status).toBe(410);
      expect((await call(`${baseUrl}/api/items/${task.id}`, stranger)).status).toBe(404);
      const query = await inSpace(space.editor, "POST", `/databases/${space.tasksDatabaseId}/query`, {});
      expect(query.status).toBe(200);
    });

    it.each(EXPECTING_WRITES)(
      "is refused a $title over what another member wrote with 409 and the current item, and may write on that",
      async ({ prepare }) => {
        const { itemId, stale, current, write } = await prepare((method, path, body) =>
          call(spaceUrl(space.id, path), space.editor, method, body),
        );

        const refused = await write(stale);

        expect(refused.status).toBe(409);
        expect(versionConflictBody.parse(await refused.json()).error.details.currentItem.id).toBe(itemId);
        expect((await write(current)).status).toBe(200);
      },
    );

    it("keeps the query string of a space-scoped path", async () => {
      const task = await createTask(space.editor, "Query string task");

      const found = await inSpace(space.editor, "GET", "/search?q=Query%20string");

      expect(found.status).toBe(200);
      expect(JSON.stringify(await found.json())).toContain(task.id);
    });

    it("does not see the rows of another space or of their personal tenant", async () => {
      const other = await newSpace();
      const task = await createTask(space.editor, "Only in the first space");

      const response = await inSpace(other.owner, "GET", `/items/${task.id}`, undefined, other.id);

      expect(response.status).toBe(404);
    });
  });

  describe("a viewer", () => {
    const writes: [string, string, string][] = [
      ["create item", "POST", "/databases/:tasks/items"],
      ["update item", "PATCH", "/items/:task"],
      ["trash item", "DELETE", "/items/:task"],
      ["restore item", "POST", "/items/:task/restore"],
      ["set relation", "PUT", "/items/:task/relations/people"],
      ["put relation", "PUT", `/items/:task/relations/people/${randomUUID()}`],
      ["delete relation", "DELETE", `/items/:task/relations/people/${randomUUID()}`],
    ];

    it("reads the routes an editor reads", async () => {
      const task = await createTask(space.editor, "Visible to viewers");

      expect((await inSpace(space.viewer, "GET", `/items/${task.id}`)).status).toBe(200);
      expect((await inSpace(space.viewer, "GET", "/databases")).status).toBe(200);
      expect((await inSpace(space.viewer, "POST", `/databases/${space.tasksDatabaseId}/query`, {})).status).toBe(200);
      expect((await inSpace(space.viewer, "GET", "/search?q=Visible")).status).toBe(200);
    });

    it.each(writes)("is refused %s with 403 space_read_only before the body is read", async (_label, method, path) => {
      const task = await createTask(space.editor, "Untouched by viewers");
      const before = await adminPool.query("SELECT version, deleted_at FROM items WHERE id = $1", [task.id]);

      const response = await inSpace(
        space.viewer,
        method,
        path.replace(":tasks", space.tasksDatabaseId).replace(":task", task.id),
        // Not JSON: a route that read the body first would answer 400.
        "{ not json",
      );

      expect(response.status).toBe(403);
      expect(errorBody.parse(await response.json()).error.code).toBe("space_read_only");
      const after = await adminPool.query("SELECT version, deleted_at FROM items WHERE id = $1", [task.id]);
      expect(after.rows).toEqual(before.rows);
    });

    it("is refused by the choke point on every write path, route or not", async () => {
      const task = await createTask(space.editor, "Choke point target");
      const person = await createPerson(space.editor, "Choke person");
      const asViewer = <T>(fn: () => Promise<T>): Promise<T> =>
        runInSpace(space.id, { userId: space.viewer.userId, role: "viewer" }, fn);
      const peopleProperty = (
        await adminPool.query<{ id: string }>(
          "SELECT id FROM properties WHERE tenant_id = $1 AND database_id = $2 AND key = 'people'",
          [space.id, space.tasksDatabaseId],
        )
      ).rows[0]!.id;
      const refused = { status: 403, code: "space_read_only" };

      await expect(
        asViewer(() => chokePoint.createItem({ databaseId: space.tasksDatabaseId, properties: { name: "n" } })),
      ).rejects.toMatchObject(refused);
      await expect(
        asViewer(() =>
          chokePoint.updateItem({ databaseId: space.tasksDatabaseId, itemId: task.id, propertiesPatch: { name: "n" } }),
        ),
      ).rejects.toMatchObject(refused);
      await expect(asViewer(() => chokePoint.softDeleteItem(space.tasksDatabaseId, task.id))).rejects.toMatchObject(
        refused,
      );
      await expect(asViewer(() => chokePoint.restoreItem(space.tasksDatabaseId, task.id))).rejects.toMatchObject(
        refused,
      );
      await expect(
        asViewer(() =>
          chokePoint.createRelation({
            relationPropertyId: peopleProperty,
            callerItemId: task.id,
            targetItemId: person.id,
          }),
        ),
      ).rejects.toMatchObject(refused);
      await expect(
        asViewer(() =>
          chokePoint.setRelation({ relationPropertyId: peopleProperty, callerItemId: task.id, targetItemId: null }),
        ),
      ).rejects.toMatchObject(refused);
      await expect(
        asViewer(() => chokePoint.purgeExpiredTrashSubtree(task.id, new Date(Date.now() + 86_400_000))),
      ).rejects.toMatchObject(refused);

      expect(await tenantOfItem(task.id)).toBe(space.id);
      const stored = await adminPool.query<{ properties: { name: string }; deleted_at: Date | null }>(
        "SELECT properties, deleted_at FROM items WHERE id = $1",
        [task.id],
      );
      expect(stored.rows[0]).toMatchObject({ properties: { name: "Choke point target" }, deleted_at: null });
    });

    it("lets the same choke point writes through for an editor scope", async () => {
      const task = await createTask(space.editor, "Editor choke point");

      const updated = await runInSpace(space.id, { userId: space.editor.userId, role: "editor" }, () =>
        chokePoint.updateItem({
          databaseId: space.tasksDatabaseId,
          itemId: task.id,
          propertiesPatch: { name: "Renamed" },
        }),
      );

      expect(updated).toMatchObject({ properties: { name: "Renamed" } });
    });
  });

  describe("a caller without access", () => {
    const readPath = (itemId: string) => `/items/${itemId}`;

    async function expectSameNotFound(responses: Response[]): Promise<void> {
      const bodies: unknown[] = [];
      for (const response of responses) {
        expect(response.status).toBe(404);
        bodies.push(await response.json());
      }
      expect(errorBody.parse(bodies[0]).error.code).toBe("not_found");
      for (const body of bodies) expect(body).toEqual(bodies[0]);
    }

    it("gets one 404 not_found whatever the reason, on a read route and on a write route", async () => {
      const task = await createTask(space.editor, "Hidden task");
      const removed = await newCaller();
      const left = await newCaller();
      const recreated = await newCaller();
      await addMember(space.id, removed, "editor", "removed");
      await addMember(space.id, left, "viewer", "left");
      await addMember(space.id, recreated, "editor");
      await setMembership(space.id, recreated, "editor", "removed");
      const malformed = "not-a-uuid";

      const read = (caller: Caller, spaceId: string): Promise<Response> =>
        inSpace(caller, "GET", readPath(task.id), undefined, spaceId);
      const write = (caller: Caller, spaceId: string): Promise<Response> =>
        inSpace(caller, "PATCH", readPath(task.id), "{ not json", spaceId);
      const reasons: [Caller, string][] = [
        [stranger, space.id],
        [removed, space.id],
        [left, space.id],
        [recreated, space.id],
        [space.editor, randomUUID()],
        [space.editor, space.editor.tenantId],
        [space.editor, malformed],
      ];

      await expectSameNotFound(await Promise.all(reasons.map(([caller, spaceId]) => read(caller, spaceId))));
      await expectSameNotFound(await Promise.all(reasons.map(([caller, spaceId]) => write(caller, spaceId))));
    });

    it("is answered 401 without a session, before anything about the space is known", async () => {
      const response = await fetch(spaceUrl(space.id, "/api/databases"));

      expect(response.status).toBe(401);
    });
  });

  describe("a space-scoped path to a route that does not serve spaces", () => {
    const personalOnly: [string, string, string][] = [
      ["the account profile", "GET", "/account/profile"],
      ["the space list", "GET", "/spaces"],
      ["the notifications listener", "GET", "/notifications"],
      ["an unknown path", "GET", "/nothing-here"],
    ];

    it.each(personalOnly)("answers 404 not_found to the owner for %s", async (_label, method, path) => {
      const response = await inSpace(space.owner, method, path);

      expect(response.status).toBe(404);
      expect(errorBody.parse(await response.json()).error.code).toBe("not_found");
    });

    it("answers 404 for a prefix with nothing after it", async () => {
      const response = await call(spaceUrl(space.id, "/api"), space.owner);

      expect(response.status).toBe(404);
    });
  });

  describe("the membership in every transaction", () => {
    const member = (user: Caller, role: SpaceMemberRole) => ({ userId: user.userId, role });

    it("fails the next transaction with 404 once the membership is removed, for each way of opening one", async () => {
      const user = await newCaller();
      await addMember(space.id, user, "editor");

      await runInSpace(space.id, member(user, "editor"), async () => {
        await withTransaction(runtimePool, (client) => client.query("SELECT 1"));
        await setMembership(space.id, user, "editor", "removed");

        await expect(withTransaction(runtimePool, (client) => client.query("SELECT 1"))).rejects.toBeInstanceOf(
          NotFoundError,
        );
        await expect(runtimePool.query("SELECT 1")).rejects.toBeInstanceOf(NotFoundError);
        await expect(runtimePool.connect()).rejects.toBeInstanceOf(NotFoundError);
      });
    });

    it("lets a request in a scope with no member open transactions as before", async () => {
      const user = await newCaller();

      await runInTenant(user.tenantId, async () => {
        await withTransaction(runtimePool, (client) => client.query("SELECT 1"));
        await runtimePool.query("SELECT 1");
      });
    });

    it("makes a removal that runs while a write transaction is open wait for its commit", async () => {
      const user = await newCaller();
      await addMember(space.id, user, "editor");
      let removalSettled = false;
      let removal: Promise<unknown> | undefined;

      await runInSpace(space.id, member(user, "editor"), () =>
        withTransaction(runtimePool, async (client) => {
          await client.query("SELECT 1");
          removal = setMembership(space.id, user, "editor", "removed").then(() => {
            removalSettled = true;
          });
          await new Promise((resolve) => setTimeout(resolve, 400));
          expect(removalSettled).toBe(false);
        }),
      );

      await removal;
      expect(removalSettled).toBe(true);
    });

    it("fails the next write transaction with 403 when the role became viewer, and still reads", async () => {
      const user = await newCaller();
      await addMember(space.id, user, "editor");
      const task = await createTask(space.editor, "Demotion target");

      await runInSpace(space.id, member(user, "editor"), async () => {
        await chokePoint.updateItem({
          databaseId: space.tasksDatabaseId,
          itemId: task.id,
          propertiesPatch: { name: "Before demotion" },
        });
        await setMembership(space.id, user, "viewer");

        await expect(
          chokePoint.updateItem({
            databaseId: space.tasksDatabaseId,
            itemId: task.id,
            propertiesPatch: { name: "After demotion" },
          }),
        ).rejects.toMatchObject({ status: 403, code: "space_read_only" });
        await withTransaction(runtimePool, (client) => client.query("SELECT 1"));
      });

      const stored = await adminPool.query<{ properties: { name: string } }>(
        "SELECT properties FROM items WHERE id = $1",
        [task.id],
      );
      expect(stored.rows[0]?.properties.name).toBe("Before demotion");
    });
  });

  async function archivedDatabase(): Promise<string> {
    const created = await inSpace(space.editor, "POST", "/databases", { name: "Packing lists" });
    expect(created.status).toBe(201);
    const { id } = createdDatabase.parse(await created.json());
    expect((await inSpace(space.editor, "DELETE", `/databases/${id}`)).status).toBe(200);
    return id;
  }

  async function trashedTask(): Promise<string> {
    const task = await createTask(space.editor, "Trashed task");
    expect((await inSpace(space.editor, "DELETE", `/items/${task.id}`)).status).toBe(200);
    return task.id;
  }

  const isArchived = async (databaseId: string): Promise<boolean | undefined> =>
    (
      await adminPool.query<{ archived: boolean }>(
        "SELECT archived_at IS NOT NULL AS archived FROM databases WHERE tenant_id = $1 AND id = $2",
        [space.id, databaseId],
      )
    ).rows[0]?.archived;

  const isTrashed = async (itemId: string): Promise<boolean | undefined> =>
    (
      await adminPool.query<{ trashed: boolean }>(
        "SELECT deleted_at IS NOT NULL AS trashed FROM items WHERE tenant_id = $1 AND id = $2",
        [space.id, itemId],
      )
    ).rows[0]?.trashed;

  /** A series that ended with its only occurrence, which is done, so an edit of it writes the template alone. */
  async function endedTaskSeries(): Promise<string> {
    const created = await inSpace(space.editor, "POST", `/databases/${space.tasksDatabaseId}/items`, {
      properties: { name: "Water the plants", date: "2026-10-22" },
    });
    expect(created.status).toBe(201);
    const task = itemBody.parse(await created.json());
    const repeated = await inSpace(space.editor, "PUT", `/tasks/${task.id}/recurrence`, {
      mode: "fixed",
      rule: { kind: "days", interval: 1, count: 1 },
    });
    expect(repeated.status).toBe(200);
    const current = itemBody.parse(await repeated.json());
    const done = await inSpace(space.editor, "PATCH", `/items/${task.id}`, {
      properties: { status: "done" },
      ifVersion: current.version,
    });
    expect(done.status).toBe(200);
    return z.string().parse(current.properties.seriesId);
  }

  const templateNames = async (seriesId: string): Promise<(string | null)[]> =>
    (
      await adminPool.query<{ name: string | null }>(
        "SELECT template->>'name' AS name FROM task_recurrence WHERE tenant_id = $1 AND series_id = $2",
        [space.id, seriesId],
      )
    ).rows.map((row) => row.name);

  const WRITES: readonly HeldWriteCase[] = [
    {
      title: "restores a database from the Trash",
      status: 200,
      arrange: async () => {
        const databaseId = await archivedDatabase();
        return {
          method: "POST",
          path: "/trash/restore",
          json: { databaseIds: [databaseId] },
          stored: () => isArchived(databaseId),
        };
      },
    },
    {
      title: "restores a database and an item from the Trash",
      status: 200,
      arrange: async () => {
        const databaseId = await archivedDatabase();
        const itemId = await trashedTask();
        return {
          method: "POST",
          path: "/trash/restore",
          json: { databaseIds: [databaseId], itemIds: [itemId] },
          stored: async () => [await isArchived(databaseId), await isTrashed(itemId)],
        };
      },
    },
    {
      title: "edits a task series with no open occurrence",
      status: 200,
      arrange: async () => {
        const seriesId = await endedTaskSeries();
        return {
          method: "PATCH",
          path: `/tasks/series/${seriesId}`,
          json: { name: "Water the garden" },
          stored: () => templateNames(seriesId),
        };
      },
    },
  ];

  describeWritesHeldThroughDemotion(
    () => ({ server, spaceId: space.id, owner: space.owner, editor: space.editor }),
    WRITES,
  );
});
