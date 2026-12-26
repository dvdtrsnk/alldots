import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { writePointerEdge } from "@alldots/data";
import { shareWithEditor } from "@alldots/data/testSupport/projectReturnFixtures";
import { movedItemsHarness, type Person } from "./movedItemsHarness.js";

// The writes of a pointer a late relation write makes, in every order they can meet.

vi.mock("@alldots/data", async (importOriginal) => {
  const original = await importOriginal<typeof import("@alldots/data")>();
  return { ...original, writePointerEdge: vi.fn(original.writePointerEdge) };
});

// Each case shares two projects before it starts.
describe("the pointer of a late relation write", { timeout: 180_000 }, () => {
  const harness = movedItemsHarness();
  const { newPerson, call, newProject } = harness;
  let write: typeof writePointerEdge;
  beforeAll(async () => {
    write = (await vi.importActual<typeof import("@alldots/data")>("@alldots/data")).writePointerEdge;
  });

  const share = (owner: Person, projectId: string) =>
    shareWithEditor(harness.adminPool, harness.runtimePool, owner, projectId);

  /** The items the pointers of `itemId` lead to, and those its own edges lead to. */
  async function linksOf(owner: Person, itemId: string) {
    const other = async (table: "item_relations" | "personal_space_links") =>
      (
        await harness.adminPool.query<{ id: string }>(
          // The table name comes only from the literal union of the parameter.
          `SELECT CASE WHEN item_a = $2 THEN item_b ELSE item_a END AS id FROM ${table}
            WHERE tenant_id = $1 AND $2 IN (item_a, item_b) ORDER BY 1`,
          [owner.tenantId, itemId],
        )
      ).rows.map((row) => row.id);
    return { edges: await other("item_relations"), pointers: await other("personal_space_links") };
  }

  /** A task of the owner in the project `home`, and two other projects that have moved to spaces of their own. */
  async function world() {
    const owner = await newPerson();
    const [home, third, first, second] = [
      await newProject(owner),
      await newProject(owner),
      await newProject(owner),
      await newProject(owner),
    ];
    const task = await owner.world.newLinkedItem("tasks", "project", home.id, { name: "Call" });
    await share(owner, first.id);
    const { spaceId } = await share(owner, second.id);
    const secondPlace = { tenantId: spaceId, member: { userId: owner.userId, role: "owner" as const } };
    const relation = `/api/items/${task}/relations/project`;
    const set = (targetItemId: string | null, expectedTargetItemId?: string | null) =>
      call(owner, "PUT", relation, {
        targetItemId,
        ...(expectedTargetItemId === undefined ? {} : { expectedTargetItemId }),
      });
    /** An edge inside the personal tenant, by the route that leaves pointers alone. */
    const link = (projectId: string) => call(owner, "PUT", `${relation}/${projectId}`, {});
    const unlink = (projectId: string) => call(owner, "DELETE", `${relation}/${projectId}`);
    const links = () => linksOf(owner, task);
    /** An edge another write of the personal tenant makes, which a route would refuse beside a pointer. */
    const stored = (projectId: string) => owner.world.link("tasks", "project", task, projectId);
    return {
      stored,
      secondPlace,
      owner,
      task,
      set,
      link,
      unlink,
      links,
      home: home.id,
      third: third.id,
      first: first.id,
      second: second.id,
    };
  }

  it("replaces the edge, then the pointer, and repeats without a second one", async () => {
    const { set, links, home, first, second } = await world();
    expect((await set(first, home)).status).toBe(200);
    expect(await links()).toEqual({ edges: [], pointers: [first] });
    expect((await set(first, home)).status).toBe(200);
    expect(await links()).toEqual({ edges: [], pointers: [first] });
    expect((await set(second, first)).status).toBe(200);
    expect(await links()).toEqual({ edges: [], pointers: [second] });
    expect((await set(null, second)).status).toBe(200);
    expect(await links()).toEqual({ edges: [], pointers: [] });
  });

  it("takes back its own pointer alone when the clear is refused", async () => {
    const { set, stored, unlink, links, secondPlace, home, third, first, second } = await world();
    vi.mocked(writePointerEdge).mockImplementationOnce(async (pool, user, request, metadata, admit) => {
      const written = await write(pool, user, request, metadata, admit);
      // Meanwhile the relation was set anew, and another request wrote a pointer of its own.
      await write(pool, user, { ...request, targetId: second, target: secondPlace }, {});
      await unlink(home);
      await stored(third);
      return written;
    });

    expect(await set(first, home)).toMatchObject({ status: 409, body: { error: { code: "version_conflict" } } });
    expect(await links()).toEqual({ edges: [third], pointers: [second] });
  });

  it("leaves the edge when the target vanishes before the pointer is written", async () => {
    const { set, links, home, first } = await world();
    vi.mocked(writePointerEdge).mockResolvedValueOnce(null);

    const answer = await set(first, home);

    expect(answer).toMatchObject({ status: 400, body: { error: { code: "validation_failed" } } });
    expect(await links()).toEqual({ edges: [home], pointers: [] });
  });

  it("shows the old edge alone when stopped between the writes, and the repeat finishes", async () => {
    const { owner, task, set, stored, links, home, first } = await world();
    expect((await set(first, home)).status).toBe(200);
    await stored(home);
    expect(await links()).toEqual({ edges: [home], pointers: [first] });
    const read = await call(owner, "GET", `/api/items/${task}`);
    expect(JSON.stringify(read.body)).not.toContain(first);

    expect((await set(first, home)).status).toBe(200);
    expect(await links()).toEqual({ edges: [], pointers: [first] });
  });

  it.each([
    ["no pointer", false, "moved"],
    ["a pointer", true, "moved"],
    ["a pointer, clearing", true, "nothing"],
    ["a pointer, setting a project at home", true, "home"],
  ] as const)("refuses a stale precondition with %s", async (_label, pointed, asked) => {
    const { set, links, home, third, first, second } = await world();
    if (pointed) expect((await set(first, home)).status).toBe(200);
    const before = await links();

    const target = { moved: second, nothing: null, home }[asked];
    expect(await set(target, third)).toMatchObject({ status: 409, body: { error: { code: "version_conflict" } } });
    expect(await links()).toEqual(before);
  });

  it("replaces an edge and a pointer when the pointer meets the precondition, the edge first", async () => {
    const { set, stored, links, home, third, first } = await world();
    expect((await set(first, home)).status).toBe(200);
    await stored(third);

    expect((await set(home, first)).status).toBe(200);
    expect(await links()).toEqual({ edges: [home], pointers: [] });
  });

  it("refuses a set whose precondition another pointer write overtook", async () => {
    const { set, links, secondPlace, home, first, second } = await world();
    vi.mocked(writePointerEdge).mockImplementationOnce(async (pool, user, request, metadata, admit) => {
      // Another request wrote its pointer after this one checked the precondition.
      await write(pool, user, { ...request, targetId: second, target: secondPlace }, {});
      return write(pool, user, request, metadata, admit);
    });

    expect(await set(first, home)).toMatchObject({ status: 409, body: { error: { code: "version_conflict" } } });
    expect(await links()).toEqual({ edges: [home], pointers: [second] });
  });

  it("takes the place of a pointer another write made meanwhile", async () => {
    const { set, links, secondPlace, first, second } = await world();
    vi.mocked(writePointerEdge).mockImplementationOnce(async (pool, user, request, metadata, admit) => {
      await write(pool, user, { ...request, targetId: second, target: secondPlace }, {});
      return write(pool, user, request, metadata, admit);
    });

    expect((await set(first)).status).toBe(200);
    expect(await links()).toEqual({ edges: [], pointers: [first] });
  });

  it("adds no second pointer to a relation that holds one item", async () => {
    const { set, link, links, home, first, second } = await world();
    expect((await set(first, home)).status).toBe(200);

    expect(await link(second)).toMatchObject({ status: 409, body: { error: { code: "cardinality_violation" } } });
    expect((await link(first)).status).toBe(200);
    expect(await links()).toEqual({ edges: [], pointers: [first] });
  });

  it("adds no edge beside the pointer of a relation that holds one item, from either side", async () => {
    const { set, link, links, owner, task, home, third, first } = await world();
    expect((await set(first, home)).status).toBe(200);

    const refused = { status: 409, body: { error: { code: "cardinality_violation" } } };
    expect(await link(third)).toMatchObject(refused);
    expect(await call(owner, "PUT", `/api/items/${third}/relations/tasks/${task}`, {})).toMatchObject(refused);
    expect(await links()).toEqual({ edges: [], pointers: [first] });
  });

  it("gives a target that is held by one item no second holder by a pointer", async () => {
    const { owner, task, home, first, second, links } = await world();
    const hold = (projectId: string, itemId: string) =>
      call(owner, "PUT", `/api/items/${projectId}/relations/tasks/${itemId}`, {});
    const refused = { status: 409, body: { error: { code: "cardinality_violation" } } };

    // The task has its project at home, and the space's task has one in its space.
    expect(await hold(first, task)).toMatchObject(refused);
    const { rows } = await harness.adminPool.query<{ id: string }>(
      `SELECT i.id FROM items i JOIN item_relations r ON r.tenant_id = i.tenant_id AND i.id IN (r.item_a, r.item_b)
        WHERE $1 IN (r.item_a, r.item_b) AND i.id <> $1 LIMIT 1`,
      [second],
    );
    expect(await hold(home, rows[0]?.id ?? "")).toMatchObject(refused);
    expect(await links()).toEqual({ edges: [home], pointers: [] });

    expect((await call(owner, "DELETE", `/api/items/${task}/relations/project/${home}`)).status).toBe(200);
    expect((await hold(first, task)).status).toBe(200);
    expect(await hold(second, task)).toMatchObject(refused);
    expect(await links()).toEqual({ edges: [], pointers: [first] });
  });

  it("removes a pointer whose target was trashed since", async () => {
    const { owner, task, first, links } = await world();
    const { rows } = await harness.adminPool.query<{ id: string }>(
      `SELECT i.id FROM items i JOIN item_relations r ON r.tenant_id = i.tenant_id AND i.id IN (r.item_a, r.item_b)
        WHERE $1 IN (r.item_a, r.item_b) AND i.id <> $1 LIMIT 1`,
      [first],
    );
    const relation = `/api/items/${task}/relations/subtasks/${rows[0]?.id}`;
    expect((await call(owner, "PUT", relation, {})).status).toBe(200);
    expect((await call(owner, "DELETE", `/api/items/${rows[0]?.id}`)).status).toBeLessThan(300);

    expect((await call(owner, "DELETE", relation)).status).toBe(200);
    expect((await links()).pointers).toEqual([]);
  });

  it("keeps one pointer and no edge when two late writes meet", async () => {
    const { set, links, first, second } = await world();

    const answers = await Promise.all([set(first), set(second)]);

    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    const after = await links();
    expect(after.edges).toEqual([]);
    expect(after.pointers).toHaveLength(1);
  });

  it("adds no pointer beside the edge of a relation that holds one item", async () => {
    const { home, first, link, links } = await world();

    expect(await link(first)).toMatchObject({ status: 409, body: { error: { code: "cardinality_violation" } } });
    expect(await links()).toEqual({ edges: [home], pointers: [] });
  });

  /** Waits until a statement of another connection waits for a lock. */
  const waitForBlocked = () =>
    vi.waitFor(async () => {
      const { rowCount } = await harness.adminPool.query("SELECT 1 FROM pg_locks WHERE NOT granted");
      expect(rowCount).toBeGreaterThan(0);
    });

  it("waits for an edge being added beside its pointer, and refuses the pointer", async () => {
    const { owner, home, third, first } = await world();
    const task = await owner.world.run(() =>
      owner.world.cp.createItem({ databaseId: owner.world.databaseId("tasks"), properties: { name: "Loose" } }),
    );
    const other = await harness.adminPool.connect();
    try {
      await other.query("BEGIN");
      // The edge of another write, not committed yet: the relation is the one the home task has its project by.
      await other.query(
        `INSERT INTO item_relations (tenant_id, relation_definition_id, item_a, item_b)
         SELECT tenant_id, relation_definition_id, $3, $4 FROM item_relations
          WHERE tenant_id = $1 AND item_a = $2 LIMIT 1`,
        [owner.tenantId, home, third, task.id],
      );
      const added = call(owner, "PUT", `/api/items/${task.id}/relations/project/${first}`, {});
      await waitForBlocked();
      await other.query("COMMIT");

      expect(await added).toMatchObject({ status: 409, body: { error: { code: "cardinality_violation" } } });
    } finally {
      other.release();
    }
    expect(await linksOf(owner, task.id)).toEqual({ edges: [third], pointers: [] });
  });

  it("refuses an edge when a pointer appears between its first read and its write", async () => {
    const { owner, task, home, first, links } = await world();
    const unlinked = await call(owner, "DELETE", `/api/items/${task}/relations/project/${home}`);
    expect(unlinked.status).toBe(200);
    const other = await harness.adminPool.connect();
    try {
      await other.query("BEGIN");
      const definition = await other.query<{ id: string }>(
        "SELECT relation_definition_id AS id FROM item_relations WHERE tenant_id = $1 AND item_a = $2 LIMIT 1",
        [owner.tenantId, home],
      );
      const fallback = await other.query<{ id: string }>(
        `SELECT rd.id FROM relation_definitions rd
           JOIN properties p ON p.tenant_id = rd.tenant_id AND p.id = rd.property_id_a
           JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id
          WHERE rd.tenant_id = $1 AND d.owner_module_id = 'projects' AND p.key = 'tasks'`,
        [owner.tenantId],
      );
      // A pointer write of another request: it holds the relation's lock and has not committed.
      await other.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
        definition.rows[0]?.id ?? fallback.rows[0]?.id,
      ]);
      await other.query(
        `INSERT INTO personal_space_links
           (tenant_id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata)
         SELECT $1, 'projects', 'tasks', tenant_id, id, $1, $3, '{}' FROM items WHERE id = $2`,
        [owner.tenantId, first, task],
      );
      const added = call(owner, "PUT", `/api/items/${task}/relations/project/${home}`, {});
      await waitForBlocked();
      await other.query("COMMIT");

      expect(await added).toMatchObject({ status: 409, body: { error: { code: "cardinality_violation" } } });
    } finally {
      other.release();
    }
    expect(await links()).toEqual({ edges: [], pointers: [first] });
  });

  it("takes its pointer back when an edge of a space's item appeared before it was written", async () => {
    const { owner } = await world();
    const project = await newProject(owner);
    const own = await owner.world.run(() =>
      owner.world.cp.createItem({ databaseId: owner.world.databaseId("tasks"), properties: { name: "At home" } }),
    );
    const { spaceId } = await share(owner, project.id);
    const parent = `/api/spaces/${spaceId}/api/items/${project.dig}/relations/parent`;
    const other = await harness.adminPool.connect();
    try {
      await other.query("BEGIN");
      // Holds the pointer's transaction between the read of the space's edge and the write.
      await other.query("LOCK TABLE personal_space_links IN EXCLUSIVE MODE");
      const added = call(owner, "PUT", `${parent}/${own.id}`, {});
      await waitForBlocked();
      expect((await call(owner, "PUT", `${parent}/${project.water}`, {})).status).toBe(200);
      await other.query("COMMIT");

      expect(await added).toMatchObject({ status: 409, body: { error: { code: "cardinality_violation" } } });
    } finally {
      other.release();
    }
    expect((await linksOf(owner, own.id)).pointers).toEqual([]);
  });

  it("takes an id in capitals for the same id, at every entry", async () => {
    const { owner, task, links, home, first, second } = await world();
    const upper = (id: string) => id.toUpperCase();
    const relation = `/api/items/${upper(task)}/relations/project`;

    expect(
      (await call(owner, "PUT", relation, { targetItemId: upper(first), expectedTargetItemId: upper(home) })).status,
    ).toBe(200);
    expect((await call(owner, "PUT", relation, { targetItemId: upper(first) })).status).toBe(200);
    expect((await call(owner, "DELETE", `${relation}/${upper(first)}`)).status).toBe(200);
    expect((await call(owner, "PUT", `${relation}/${upper(second)}`, {})).status).toBe(200);
    expect(await links()).toEqual({ edges: [], pointers: [second] });

    const tasks = (await call(owner, "GET", `/api/items/${task}`)).body as { databaseId: string };
    const made = await call(owner, "POST", `/api/databases/${upper(tasks.databaseId)}/items`, {
      properties: { name: "Plan" },
      relations: [
        { propertyKey: "people", targetItemIds: [] },
        { propertyKey: "subtasks", targetItemIds: [] },
      ],
    });
    expect(made.status).toBe(201);
    for (const path of [`/api/items/${upper(first)}`, `/api/items/${upper(first)}/page.md`]) {
      expect([path, (await call(owner, "GET", path)).status]).toEqual([path, 410]);
    }
    expect((await call(owner, "GET", `/api/transcripts?projectId=${upper(first)}`)).status).toBe(410);
    const insert = { placement: "end", markdown: "x" };
    expect(await call(owner, "POST", `/api/items/${upper(first)}/page/insert`, insert)).toMatchObject({ status: 200 });
    const patch = await call(owner, "PATCH", `/api/items/${upper(first)}`, {
      properties: { name: "x" },
      ifVersion: "1",
    });
    expect(patch.space).not.toBeNull();
  });

  it("refuses a create whose target leaves before its pointer is written, and keeps no item", async () => {
    const { owner, task, first, second, links } = await world();
    const tasks = (await call(owner, "GET", `/api/items/${task}`)).body as { databaseId: string };
    const count = async () =>
      (
        await harness.adminPool.query<{ n: string }>(
          "SELECT count(*) AS n FROM items WHERE tenant_id = $1 AND database_id = $2 AND deleted_at IS NULL",
          [owner.tenantId, tasks.databaseId],
        )
      ).rows[0]?.n;
    const before = await count();
    const taskOf = async (projectId: string) => {
      const { rows } = await harness.adminPool.query<{ id: string }>(
        `SELECT i.id FROM items i JOIN item_relations r ON r.tenant_id = i.tenant_id AND $1 IN (r.item_a, r.item_b)
           AND i.id IN (r.item_a, r.item_b) AND i.id <> $1 LIMIT 1`,
        [projectId],
      );
      if (!rows[0]) throw new Error("The moved project has no task");
      return rows[0].id;
    };
    const targetItemIds = [await taskOf(first), await taskOf(second)];
    // The first target's pointer is written, the second target is gone by then.
    vi.mocked(writePointerEdge).mockImplementationOnce(write).mockResolvedValueOnce(null);

    const answer = await call(owner, "POST", `/api/databases/${tasks.databaseId}/items`, {
      properties: { name: "Plan" },
      relations: [{ propertyKey: "subtasks", targetItemIds }],
    });

    expect(answer).toMatchObject({ status: 400, body: { error: { code: "validation_failed" } } });
    expect(await count()).toBe(before);
    const { rows } = await harness.adminPool.query("SELECT 1 FROM personal_space_links WHERE tenant_id = $1", [
      owner.tenantId,
    ]);
    expect(rows).toEqual([]);
    expect((await links()).pointers).toEqual([]);
  });

  it("keeps one item of a keyed create whose pointer write failed, and finishes its pointers with the repeat", async () => {
    const { owner, task, first, second } = await world();
    const tasks = (await call(owner, "GET", `/api/items/${task}`)).body as { databaseId: string };
    const taskOf = async (projectId: string) => {
      const { rows } = await harness.adminPool.query<{ id: string }>(
        `SELECT i.id FROM items i JOIN item_relations r ON r.tenant_id = i.tenant_id AND i.id IN (r.item_a, r.item_b)
          WHERE $1 IN (r.item_a, r.item_b) AND i.id <> $1 LIMIT 1`,
        [projectId],
      );
      return rows[0]?.id;
    };
    const body = {
      properties: { name: "Plan" },
      relations: [{ propertyKey: "subtasks", targetItemIds: [await taskOf(first), await taskOf(second)] }],
    };
    const create = () =>
      call(owner, "POST", `/api/databases/${tasks.databaseId}/items`, body, { "Idempotency-Key": `plan-${task}` });
    vi.mocked(writePointerEdge).mockImplementationOnce(write).mockRejectedValueOnce(new Error("connection lost"));

    expect((await create()).status).toBe(500);
    const repeated = await create();

    expect(repeated.status).toBe(201);
    const made = (repeated.body as { id: string }).id;
    expect((await linksOf(owner, made)).pointers).toHaveLength(2);
    const { rows } = await harness.adminPool.query<{ n: string }>(
      "SELECT count(*) AS n FROM items WHERE tenant_id = $1 AND properties->>'name' = 'Plan' AND deleted_at IS NULL",
      [owner.tenantId],
    );
    expect(rows[0]?.n).toBe("1");
  });

  it("finishes the pointers with a repeat of a create put under a moved project, and leaves a trashed item", async () => {
    const { owner, task, first, home } = await world();
    const tasks = (await call(owner, "GET", `/api/items/${task}`)).body as { databaseId: string };
    const create = (key: string) =>
      call(
        owner,
        "POST",
        `/api/databases/${tasks.databaseId}/items`,
        {
          properties: { name: "Plan" },
          relations: [
            { propertyKey: "project", targetItemIds: [first] },
            { propertyKey: "subtasks", targetItemIds: [task] },
          ],
        },
        { "Idempotency-Key": key },
      );
    expect(home).toBeDefined();
    const lost = () => vi.mocked(writePointerEdge).mockRejectedValueOnce(new Error("connection lost"));

    lost();
    expect((await create(`under-${task}`)).status).toBe(500);
    const repeated = await create(`under-${task}`);
    expect(repeated.status).toBe(201);
    const made = (repeated.body as { id: string }).id;
    const written = async () =>
      (await harness.adminPool.query("SELECT 1 FROM personal_space_links WHERE $1 IN (item_a, item_b)", [made]))
        .rowCount;
    expect(await written()).toBe(1);

    await harness.adminPool.query("DELETE FROM personal_space_links WHERE $1 IN (item_a, item_b)", [made]);
    await harness.adminPool.query("UPDATE items SET deleted_at = now() WHERE id = $1", [made]);
    expect((await create(`under-${task}`)).status).toBe(201);
    expect(await written()).toBe(0);
  });

  it("answers an id inside a longer string as it answers one of nothing", async () => {
    const { owner, task, home, first } = await world();
    const item = (id: string) => `/api/items/${id}`;
    const relation = `${item(task)}/relations/project`;
    const create = (await call(owner, "GET", item(task))).body;
    const tasks = (create as { databaseId: string }).databaseId;
    const requests: [string, (id: string) => [string, string, unknown]][] = [
      ["a path id", (id) => ["PATCH", item(id), { properties: { name: "x" }, ifVersion: "1" }]],
      ["a path id with personal values", (id) => ["PUT", `${item(id)}/personal`, { values: { manualOrder: 1 } }]],
      ["a subject path id", (id) => ["PUT", `${item(id)}/relations/project`, { targetItemId: home }]],
      ["a target path id", (id) => ["PUT", `${relation}/${id}`, {}]],
      ["a removed target path id", (id) => ["DELETE", `${relation}/${id}`, undefined]],
      ["a target in the body", (id) => ["PUT", relation, { targetItemId: id }]],
      ["a precondition", (id) => ["PUT", relation, { targetItemId: home, expectedTargetItemId: id }]],
      [
        "a target of a create",
        (id) => [
          "POST",
          `/api/databases/${tasks}/items`,
          { relations: [{ propertyKey: "project", targetItemIds: [id] }] },
        ],
      ],
      ["a query", (id) => ["GET", `/api/transcripts?projectId=${id}`, undefined]],
      [
        "a filter value",
        (id) => [
          "POST",
          `/api/databases/${tasks}/query`,
          { filters: { op: "and", conditions: [{ propertyKey: "project", operator: "contains", value: [id] }] } },
        ],
      ],
      ["a restored id", (id) => ["POST", "/api/trash/restore", { itemIds: [id] }]],
    ];
    for (const [label, request] of requests) {
      const told = async (id: string) => {
        const [method, path, body] = request(`x${id}`);
        const answer = await call(owner, method, path, body);
        return { status: answer.status, space: answer.space };
      };
      const answer = await told(first);
      expect([label, answer]).toEqual([label, await told(randomUUID())]);
      expect([label, answer.status < 500]).toEqual([label, true]);
    }
  });
});
