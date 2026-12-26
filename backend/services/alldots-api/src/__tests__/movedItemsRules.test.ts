import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runAsSystem, runInTenant } from "@alldots/shared";
import {
  endShare,
  purgeDeletedTenants,
  purgeTrashedItem,
  shareWithEditor,
} from "@alldots/data/testSupport/projectReturnFixtures";
import { runTransferStrictly, type ShareOwner } from "@alldots/data/testSupport/projectTransferFixtures";
import { changeSpaceMemberRole, mintMcpRunCredential, removeSpaceMember, withTransaction } from "@alldots/data";
import { FOLLOWING_ROUTES } from "../adapter/movedItems.js";
import { enableAppModulesForTest } from "@alldots/data/testSupport";
import { createTranscriptRecord } from "@alldots/data/testSupport/transcriptFixtures";
import { itemBody, movedItemsHarness, type Answer, type Person } from "./movedItemsHarness.js";

// Who a request for a moved item is followed for, where it ends up, and that it is applied once.

const idBody = z.object({ id: z.string() });
const schemaBody = z.object({
  databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })),
});

describe("the rules of following a moved item", () => {
  const harness = movedItemsHarness();
  const { newPerson, call, newProject } = harness;

  const share = (owner: Person, projectId: string, editor?: ShareOwner) =>
    shareWithEditor(harness.adminPool, harness.runtimePool, owner, projectId, editor);

  async function takeBack(owner: Person, projectId: string) {
    const transfer = await endShare(harness.runtimePool, owner, projectId);
    await runTransferStrictly(harness.runtimePool, transfer.id);
    return transfer;
  }

  const movedIds = async (tenantId: string) =>
    (
      await harness.adminPool.query(
        "SELECT space_tenant_id, kind, scope, old_id, new_id FROM moved_ids WHERE tenant_id = $1 ORDER BY 1, 2, 3, 4",
        [tenantId],
      )
    ).rows;

  const rename = (person: Person, prefix: string, itemId: string, name: string, version: string) =>
    call(person, "PATCH", `${prefix}/api/items/${itemId}`, { properties: { name }, ifVersion: version });

  /** The headers of an agent of `person` that may write items, run in the project given. */
  async function runCredential(person: Person, projectItemId: string) {
    const credential = await runInTenant(person.tenantId, () =>
      withTransaction(harness.runtimePool, (client) =>
        mintMcpRunCredential(client, { projectItemId, capabilities: ["core.item.write"], userId: person.userId }),
      ),
    );
    return { Authorization: `Bearer ${credential.token}` };
  }

  const versionOf = async (person: Person, prefix: string, itemId: string) =>
    itemBody.parse((await call(person, "GET", `${prefix}/api/items/${itemId}`)).body).version;

  it("follows from the address of an earlier sharing into the space the project is in now", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const first = await share(owner, project.id);
    await takeBack(owner, project.id);
    const second = await share(owner, project.id, first.editor);

    const fromFirstSpace = await rename(
      owner,
      `/api/spaces/${first.spaceId}`,
      project.dig,
      "Once",
      await versionOf(owner, `/api/spaces/${second.spaceId}`, project.dig),
    );
    expect(fromFirstSpace).toMatchObject({ status: 200, space: second.spaceId });
    const version = itemBody.parse(fromFirstSpace.body).version;
    expect(await rename(owner, "", project.dig, "Twice", version)).toMatchObject({
      status: 200,
      space: second.spaceId,
    });
  });

  it("answers a repeated create with the item made first, wherever that is now", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const create = () =>
      call(
        owner,
        "POST",
        `/api/databases/${project.tasks}/items`,
        { properties: { name: "Once" }, relations: [{ propertyKey: "project", targetItemIds: [project.id] }] },
        { "Idempotency-Key": `once-${project.id}` },
      );
    const first = idBody.parse((await create()).body);
    const shared = await share(owner, project.id);
    expect(await create()).toMatchObject({ status: 201, space: shared.spaceId, body: { id: first.id } });
    await takeBack(owner, project.id);
    expect(await create()).toMatchObject({ status: 201, body: { id: first.id } });
  });

  it("makes one item of a create that arrives while its project moves", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const create = () =>
      call(
        owner,
        "POST",
        `/api/databases/${project.tasks}/items`,
        { properties: { name: "Racing" }, relations: [{ propertyKey: "project", targetItemIds: [project.id] }] },
        { "Idempotency-Key": `racing-${project.id}` },
      );
    const [shared, ...answers] = await Promise.all([share(owner, project.id), create(), create(), create()]);
    answers.push(await create());
    const ids = answers.filter((answer) => answer.status === 201).map((answer) => idBody.parse(answer.body).id);
    expect(new Set(ids).size).toBe(1);
    const { rows } = await harness.adminPool.query<{ tenant_id: string }>("SELECT tenant_id FROM items WHERE id = $1", [
      ids[0],
    ]);
    expect(rows).toEqual([{ tenant_id: shared.spaceId }]);
  });

  it("does not repeat an action whose answer was lost, in either direction", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    /** A new subpage of the task and a copy of it, each under its own key. */
    const act = async (prefix: string, when: string) => {
      const items = `${prefix}/api/items`;
      const post = (path: string, body: unknown, key: string) =>
        call(owner, "POST", `${items}/${path}`, body, { "Idempotency-Key": `${when}-${key}-${project.id}` });
      const subpage = await post(`${project.dig}/page/subpages`, { title: "Notes" }, "subpage");
      const made = z.object({ pages: z.array(z.object({ pageItemId: z.string() })) }).parse(subpage.body);
      return [subpage, await post(`${made.pages[0]?.pageItemId}/page/duplicate`, {}, "duplicate")];
    };
    const answered = (answers: Answer[]) => answers.map(({ status, body }) => ({ status, body }));
    const items = async () =>
      (await harness.adminPool.query<{ rows: string }>("SELECT count(*) AS rows FROM items")).rows[0]?.rows;

    const before = await act("", "before");
    expect(before.map((answer) => answer.status)).toEqual([201, 201]);
    const shared = await share(owner, project.id);
    const afterMove = await items();
    expect(answered(await act("", "before"))).toEqual(answered(before));
    expect(await items()).toBe(afterMove);

    const space = `/api/spaces/${shared.spaceId}`;
    const during = await act(space, "during");
    expect(during.map((answer) => answer.status)).toEqual([201, 201]);
    await takeBack(owner, project.id);
    await purgeDeletedTenants(harness.runtimePool);
    const afterReturn = await items();
    expect(answered(await act(space, "during"))).toEqual(answered(during));
    expect(await items()).toBe(afterReturn);
    const again = await share(owner, project.id);
    const repeated = await act(space, "during");
    expect(answered(repeated)).toEqual(answered(during));
    expect(repeated.map((answer) => answer.space)).toEqual([again.spaceId, again.spaceId]);
  });

  it("does not make the task of an action item twice after the project moved, in either direction", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const { world } = owner;
    const actionItem = (text: string) => ({ text, ownerSpeaker: null, due: null, startsAt: null });
    await world.run(() => enableAppModulesForTest(harness.runtimePool, "transcripts"));
    const transcript = await world.run(() =>
      createTranscriptRecord(harness.runtimePool, world.databaseId("transcripts"), {
        name: "Call",
        meetingNotes: {
          title: "Call",
          summary: "",
          shortSummary: "",
          decisions: [],
          actionItems: [actionItem("Order seeds"), actionItem("Fix the hose")],
        },
      }),
    );
    await world.link("projects", "transcripts", project.id, transcript.id);
    const task = (prefix: string, index: number) =>
      call(owner, "POST", `${prefix}/api/transcripts/${transcript.id}/action-items/${index}/task`, {});

    const before = await task("", 0);
    expect(before.status).toBeLessThan(300);
    const { taskId } = z.object({ taskId: z.string() }).parse(before.body);
    const shared = await share(owner, project.id);
    const space = `/api/spaces/${shared.spaceId}`;
    // The task stayed outside the project, so the answer names no other tenant than the asked one.
    expect(await task("", 0)).toMatchObject({ space: null, body: { taskId } });

    const during = await task(space, 1);
    expect(during.status).toBeLessThan(300);
    const second = z.object({ taskId: z.string() }).parse(during.body).taskId;
    await takeBack(owner, project.id);
    expect(await task(space, 1)).toMatchObject({ space: "personal", body: { taskId: second } });
  });

  it("answers the repeated task of an action item whose task moved without its transcript", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const { world } = owner;
    await world.run(() => enableAppModulesForTest(harness.runtimePool, "transcripts"));
    const transcript = await world.run(() =>
      createTranscriptRecord(harness.runtimePool, world.databaseId("transcripts"), {
        name: "Call",
        meetingNotes: {
          title: "Call",
          summary: "",
          shortSummary: "",
          decisions: [],
          actionItems: [{ text: "Order seeds", ownerSpeaker: null, due: null, startsAt: null }],
        },
      }),
    );
    const task = () => call(owner, "POST", `/api/transcripts/${transcript.id}/action-items/0/task`, {});
    const { taskId } = z.object({ taskId: z.string() }).parse((await task()).body);
    await world.link("tasks", "project", taskId, project.id);
    const shared = await share(owner, project.id);

    expect(await task()).toMatchObject({ status: 200, space: shared.spaceId, body: { taskId } });
  });

  it("lands a late write on the option and the person the return renamed or folded", async () => {
    const owner = await newPerson();
    const member = await newPerson();
    const project = await newProject(owner);
    const other = await newProject(owner);
    const { world } = owner;
    // A file of two projects cannot move with one of them, so the space gets a copy.
    const file = await world.newLinkedItem("files", "projects", project.id, { name: "Plan" });
    await world.link("files", "projects", file, other.id);
    const shared = await share(owner, project.id, member);
    const copy = await harness.adminPool.query<{ copy_id: string }>(
      "SELECT copy_id FROM project_transfer_copies WHERE tenant_id = $1 AND original_id = $2",
      [owner.tenantId, file],
    );
    const spaceFile = copy.rows[0]?.copy_id;
    if (!spaceFile) throw new Error("The file was not copied");
    const space = `/api/spaces/${shared.spaceId}`;
    const listed = async (prefix: string) =>
      schemaBody.parse((await call(owner, "GET", `${prefix}/api/databases`)).body).databases;
    const spaceTasks = (await listed(space)).find((database) => database.key === "tasks")?.id;
    const spacePeople = (await listed(space)).find((database) => database.key === "people")?.id;
    if (!spaceTasks || !spacePeople) throw new Error("The space lacks a system database");
    const people = await call(owner, "POST", `${space}/api/databases/${spacePeople}/query`, {});
    const spaceAda = z
      .object({ items: z.array(z.object({ id: z.string(), properties: z.record(z.string(), z.unknown()) })) })
      .parse(people.body)
      .items.find((item) => item.properties.name === "Ada")?.id;
    if (!spaceAda) throw new Error("Ada was not copied");

    // The owner and the space each add an option that gets the same key.
    const statusOf = async (prefix: string, databaseId: string) => {
      const answer = await call(owner, "GET", `${prefix}/api/databases/${databaseId}/properties`);
      const listed = z
        .object({ properties: z.array(z.object({ id: z.string(), key: z.string() })) })
        .parse(answer.body);
      const status = listed.properties.find((property) => property.key === "status");
      if (!status) throw new Error("A task has no status");
      return `${prefix}/api/properties/${status.id}/options`;
    };
    const mine = await statusOf("", project.tasks);
    expect((await call(owner, "POST", mine, { label: "Waiting" })).status).toBe(201);
    expect((await call(owner, "PATCH", `${mine}/waiting`, { label: "Parked" })).status).toBe(200);
    const theirs = await statusOf(space, spaceTasks);
    expect((await call(owner, "POST", theirs, { label: "Waiting" })).status).toBe(201);
    const transfer = await takeBack(owner, project.id);
    const kept = await movedIds(owner.tenantId);
    // No write reaches a deleting space, so the late row is planted; the purge runs the return again for it.
    const planted = randomUUID();
    await harness.adminPool.query(
      `INSERT INTO items (tenant_id, id, database_id, properties)
       SELECT $1, $2, id, '{"name": "Late"}' FROM databases WHERE tenant_id = $1 AND owner_module_id = 'tasks'`,
      [shared.spaceId, planted],
    );
    await purgeDeletedTenants(harness.runtimePool);
    expect((await call(owner, "GET", `/api/items/${planted}`)).status).toBe(200);
    await purgeDeletedTenants(harness.runtimePool);
    await runTransferStrictly(harness.runtimePool, transfer.id);
    expect(await movedIds(owner.tenantId)).toEqual(expect.arrayContaining(kept));
    expect((await movedIds(owner.tenantId)).length).toBeGreaterThanOrEqual(kept.length);

    const late = await call(owner, "PATCH", `${space}/api/items/${project.dig}`, {
      properties: { status: "waiting" },
      ifVersion: await versionOf(owner, "", project.dig),
    });
    expect(late).toMatchObject({ status: 200, space: "personal", body: { properties: { status: "waiting2" } } });
    const assigned = await call(owner, "PUT", `${space}/api/items/${project.dig}/relations/people/${spaceAda}`, {});
    expect(assigned).toMatchObject({ status: 200, body: { itemB: project.ada } });

    const recolored = await call(owner, "PATCH", `${theirs}/waiting`, { label: "Waiting for seeds" });
    expect(recolored).toMatchObject({ status: 200, body: { key: "waiting2", label: "Waiting for seeds" } });

    expect(await rename(owner, space, spaceFile, "Plan B", await versionOf(owner, "", file))).toMatchObject({
      status: 200,
      body: { id: file, properties: { name: "Plan B" } },
    });

    // One id of each kind: every id of a kind is looked up the same way, and there are hundreds.
    const oneOfEach = new Map(
      z
        .array(z.object({ kind: z.string(), old_id: z.string() }))
        .parse(kept)
        .filter((row) => row.kind !== "optionKey" && row.kind !== "propertyKey")
        .map((row) => [row.kind, row.old_id]),
    );
    const ids = [...oneOfEach.values()];
    expect(ids.length).toBeGreaterThan(0);
    const stranger = await newPerson();
    for (const caller of [member, stranger]) {
      for (const id of ids) {
        const statuses = [];
        for (const prefix of ["", space]) {
          statuses.push((await call(caller, "GET", `${prefix}/api/items/${id}`)).status);
          statuses.push(
            (await call(caller, "PATCH", `${prefix}/api/items/${id}`, { properties: { name: "x" }, ifVersion: "1" }))
              .status,
          );
          statuses.push((await call(caller, "GET", `${prefix}/api/databases/${id}/properties`)).status);
          statuses.push(
            (await call(caller, "POST", `${prefix}/api/properties/${id}/options`, { label: "Theirs" })).status,
          );
        }
        expect([id, statuses]).toEqual([id, statuses.map(() => 404)]);
      }
    }
  });

  it("refuses a viewer as a viewer and a removed member as a stranger", async () => {
    const owner = await newPerson();
    const member = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id, member);
    const space = `/api/spaces/${shared.spaceId}`;
    const role = { spaceId: shared.spaceId, actorUserId: owner.userId, memberUserId: member.userId };
    await runAsSystem("test", () => changeSpaceMemberRole(harness.runtimePool, { ...role, role: "viewer" }));
    const version = await versionOf(owner, space, project.dig);
    expect(await rename(member, "", project.dig, "Mine", version)).toMatchObject({
      status: 403,
      body: { error: { code: "space_read_only" } },
    });
    await runAsSystem("test", () => removeSpaceMember(harness.runtimePool, role));
    expect(await rename(member, "", project.dig, "Mine", version)).toMatchObject({
      status: 404,
      body: { error: { code: "not_found" } },
    });
    expect(await call(member, "GET", `/api/items/${project.dig}`)).toMatchObject({
      status: 404,
      body: { error: { code: "not_found" } },
    });
    await takeBack(owner, project.id);
    expect(await rename(member, space, project.dig, "Mine", version)).toMatchObject({
      status: 404,
      body: { error: { code: "not_found" } },
    });
  });

  it("answers a stranger like for an id that does not exist, on every route that follows", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);
    const stranger = await newPerson();
    // A refusal may echo the ids of its own request, so they are taken out before two answers are compared.
    const without = (ids: string, answer: Answer) => {
      let body = JSON.stringify(answer.body);
      for (const id of ids.match(/[0-9a-f-]{36}/g) ?? []) body = body.replaceAll(id, "<id>");
      return { status: answer.status, headers: answer.headers, body };
    };
    const told = async (method: string, path: string) =>
      without(path, await call(stranger, method, path, method === "GET" ? undefined : {}));
    const routes = [
      ...FOLLOWING_ROUTES,
      "GET /api/items/:id",
      "GET /api/items/:id/page.md",
      "POST /api/items/:id/page/insert",
    ];
    for (const route of routes) {
      const [method = "", template = ""] = route.split(" ");
      const path = (id: string) =>
        template
          .replaceAll(/:(id|seriesId|targetItemId|eventId|personId|actionItemId)\b/g, id)
          .replaceAll(":propertyKey", "project")
          .replaceAll(":date", "2026-01-01")
          .replaceAll(":day", "2026-01-01")
          .replaceAll(":speaker", "A")
          .replaceAll(":key", "a");
      const unknown = await told(method, path(randomUUID()));
      expect([route, await told(method, path(project.dig))]).toEqual([route, unknown]);
      expect([route, await told(method, `/api/spaces/${shared.spaceId}${path(project.dig)}`)]).toEqual([
        route,
        await told(method, `/api/spaces/${randomUUID()}${path(randomUUID())}`),
      ]);
    }

    const credential = await runCredential(stranger, (await newProject(stranger)).id);
    const tools = (itemId: string): [string, Record<string, unknown>][] => [
      ["alldots.item.get", { itemId }],
      ["alldots.item.patch", { itemId, properties: { name: "Theirs" } }],
      ["alldots.page.insert", { itemId, placement: "end", markdown: "x" }],
    ];
    for (const headers of [{}, credential]) {
      const asked = async (itemId: string) => {
        const answers = [];
        for (const [name, args] of tools(itemId)) {
          const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
          const accept = { ...headers, Accept: "application/json, text/event-stream" };
          answers.push(without(itemId, await call(stranger, "POST", "/mcp", body, accept)));
        }
        return answers;
      };
      expect(await asked(project.dig)).toEqual(await asked(randomUUID()));
    }
    const agent = async (itemId: string) =>
      without(itemId, await call(stranger, "PATCH", `/api/items/${itemId}`, { properties: { name: "x" } }, credential));
    expect(await agent(project.dig)).toEqual(await agent(randomUUID()));
  });

  it("does not follow for a run credential", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const staying = await newProject(owner);
    await share(owner, project.id);
    const headers = await runCredential(owner, staying.id);
    const insert = (itemId: string) =>
      call(owner, "POST", `/api/items/${itemId}/page/insert`, { placement: "end", markdown: "x" }, headers);
    const moved = await insert(project.dig);
    expect(moved.space).toBeNull();
    expect(moved.status).toBe((await insert(randomUUID())).status);
  });

  it("answers a filter that names a moved item with where it is, never with an empty list", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);
    const listed = await call(owner, "POST", `/api/databases/${project.tasks}/query`, {
      filters: { op: "and", conditions: [{ propertyKey: "project", operator: "contains", value: [project.id] }] },
    });
    expect(listed).toMatchObject({
      status: 410,
      body: { error: { code: "item_moved", details: { itemId: project.id, spaceId: shared.spaceId } } },
    });
  });

  it("refuses a link to a target that is no uuid as a request that is not valid", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const item = `/api/items/${project.dig}`;
    const refused = [
      await call(owner, "PUT", `${item}/relations/project`, { targetItemId: "nope" }),
      await call(owner, "PUT", `${item}/relations/people/nope`, {}),
      await call(owner, "POST", `/api/databases/${project.tasks}/items`, {
        properties: { name: "Plant" },
        relations: [{ propertyKey: "project", targetItemIds: ["nope"] }],
      }),
    ];
    for (const answer of refused)
      expect(answer).toMatchObject({ status: 400, body: { error: { code: "validation_failed" } } });
  });

  it("keeps a link made offline to a project that was shared since, as an edge after the return", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const { world } = owner;
    const call_ = await world.run(() =>
      world.cp.createItem({ databaseId: world.databaseId("tasks"), properties: { name: "Call the nursery" } }),
    );
    const other = await newProject(owner);
    const shared = await share(owner, project.id);
    const link = await call(owner, "PUT", `/api/items/${call_.id}/relations/project`, { targetItemId: project.id });
    expect(link.status).toBe(200);

    const second = await share(owner, other.id);
    const edges = async () =>
      (
        await harness.adminPool.query("SELECT id FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b)", [
          second.spaceId,
          other.dig,
        ])
      ).rows;
    const before = await edges();
    expect(before.length).toBeGreaterThan(0);
    // Refused whole: the single-valued edge the item has is not cleared.
    const between = await call(owner, "PUT", `/api/spaces/${second.spaceId}/api/items/${other.dig}/relations/project`, {
      targetItemId: project.id,
    });
    expect(between).toMatchObject({ status: 409, body: { error: { code: "item_link_elsewhere" } } });
    expect(await edges()).toEqual(before);

    await takeBack(owner, project.id);
    const { rows } = await harness.adminPool.query(
      "SELECT 1 FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
      [owner.tenantId, call_.id, project.id],
    );
    expect(rows).toHaveLength(1);
    expect(shared.spaceId).not.toBe(second.spaceId);
  });

  it("links what is made in the space to the copy of a person the member brought there", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);
    const { world } = owner;
    const friend = await world.run(() =>
      world.cp.createItem({ databaseId: world.databaseId("people"), properties: { name: "Friend" } }),
    );
    const brought = await call(owner, "POST", `/api/shared-projects/${project.id}/copies`, { itemId: friend.id });
    const { copy } = z.object({ copy: z.object({ itemId: z.string() }) }).parse(brought.body);

    const space = `/api/spaces/${shared.spaceId}`;
    const listed = schemaBody.parse((await call(owner, "GET", `${space}/api/databases`)).body).databases;
    const tasks = listed.find((database) => database.key === "tasks")?.id;
    const made = await call(owner, "POST", `${space}/api/databases/${tasks}/items`, {
      properties: { name: "Ring the friend" },
      relations: [
        { propertyKey: "project", targetItemIds: [project.id] },
        { propertyKey: "people", targetItemIds: [friend.id] },
      ],
    });
    expect(made.status).toBe(201);
    const task = z.object({ id: z.string() }).parse(made.body).id;

    const { rows } = await harness.adminPool.query(
      "SELECT 1 FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
      [shared.spaceId, task, copy.itemId],
    );
    expect(rows).toHaveLength(1);
    const pointers = await harness.adminPool.query("SELECT 1 FROM personal_space_links WHERE tenant_id = $1", [
      owner.tenantId,
    ]);
    expect(pointers.rows).toHaveLength(0);

    // With the copy gone from the space, the link is kept as a pointer to the original.
    const trashed = await call(owner, "DELETE", `${space}/api/items/${copy.itemId}`);
    expect(trashed.status).toBe(200);
    const later = await call(owner, "POST", `${space}/api/databases/${tasks}/items`, {
      properties: { name: "Write to the friend" },
      relations: [
        { propertyKey: "project", targetItemIds: [project.id] },
        { propertyKey: "people", targetItemIds: [friend.id] },
      ],
    });
    expect(later.status).toBe(201);
    const kept = await harness.adminPool.query("SELECT 1 FROM personal_space_links WHERE tenant_id = $1", [
      owner.tenantId,
    ]);
    expect(kept.rows).toHaveLength(1);
  });

  // What a create links to when it names one end of a copy, by the state of the two:
  //   named    | both ends live | other end trashed or purged  | named end trashed or purged
  //   original | the copy       | the person's link to it      | refused
  //   copy     | the original   | the person's link to it      | refused
  const createCases = (["original", "copy"] as const).flatMap((named) =>
    [
      { original: "live", copy: "live" },
      { original: "live", copy: "trashed" },
      { original: "live", copy: "purged" },
      { original: "trashed", copy: "live" },
      { original: "purged", copy: "live" },
    ].map((states) => ({ named, ...states })),
  );

  it.each(createCases)("creates with the $named named: original $original, copy $copy", async (states) => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);
    const { world } = owner;
    const friend = await world.run(() =>
      world.cp.createItem({ databaseId: world.databaseId("people"), properties: { name: "Friend" } }),
    );
    const brought = await call(owner, "POST", `/api/shared-projects/${project.id}/copies`, { itemId: friend.id });
    const { copy } = z.object({ copy: z.object({ itemId: z.string() }) }).parse(brought.body);
    const space = `/api/spaces/${shared.spaceId}`;
    const ends = [
      { state: states.original, path: `/api/items/${friend.id}`, tenantId: owner.tenantId, id: friend.id },
      { state: states.copy, path: `${space}/api/items/${copy.itemId}`, tenantId: shared.spaceId, id: copy.itemId },
    ];
    for (const end of ends) {
      if (end.state === "live") continue;
      expect((await call(owner, "DELETE", end.path)).status).toBe(200);
      if (end.state === "trashed") continue;
      await runInTenant(end.tenantId, () => purgeTrashedItem(harness.runtimePool, end.id), owner.userId);
    }

    // The original is named from the space, the copy from the owner's own tenant.
    const named = states.named === "original" ? friend.id : copy.itemId;
    const namedState = states.named === "original" ? states.original : states.copy;
    const tenant = states.named === "original" ? space : "";
    const listed = schemaBody.parse((await call(owner, "GET", `${tenant}/api/databases`)).body).databases;
    const tasks = listed.find((database) => database.key === "tasks")?.id;
    const made = await call(owner, "POST", `${tenant}/api/databases/${tasks}/items`, {
      properties: { name: "Ring" },
      relations: [
        ...(states.named === "original" ? [{ propertyKey: "project", targetItemIds: [project.id] }] : []),
        { propertyKey: "people", targetItemIds: [named] },
      ],
    });
    const pointers = await harness.adminPool.query<{ item_a: string; item_b: string }>(
      "SELECT item_a, item_b FROM personal_space_links WHERE tenant_id = $1",
      [owner.tenantId],
    );
    const pointed = pointers.rows.flatMap((row) => [row.item_a, row.item_b]);
    if (namedState !== "live") {
      expect(made.status).toBeGreaterThanOrEqual(400);
      expect(pointed).toHaveLength(0);
      return;
    }
    expect(made.status).toBe(201);
    const task = z.object({ id: z.string() }).parse(made.body).id;
    if (states.original === "live" && states.copy === "live") {
      const other = states.named === "original" ? copy.itemId : friend.id;
      const { rows } = await harness.adminPool.query(
        "SELECT 1 FROM item_relations WHERE $1 IN (item_a, item_b) AND $2 IN (item_a, item_b)",
        [task, other],
      );
      expect(rows).toHaveLength(1);
      expect(pointed).toHaveLength(0);
    } else {
      expect(pointed).toContain(named);
    }
  });
});
