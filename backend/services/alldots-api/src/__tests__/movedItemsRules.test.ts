import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { endShare, purgeDeletedTenants, shareWithEditor } from "@alldots/data/testSupport/projectReturnFixtures";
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
      project.versions.dig,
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
    const subpage = (prefix: string, key: string) =>
      call(
        owner,
        "POST",
        `${prefix}/api/items/${project.dig}/page/subpages`,
        { title: "Notes" },
        {
          "Idempotency-Key": key,
        },
      );
    const before = await subpage("", `before-${project.id}`);
    expect(before.status).toBe(201);
    const shared = await share(owner, project.id);
    expect(await subpage("", `before-${project.id}`)).toMatchObject({ status: 201, body: before.body });

    const space = `/api/spaces/${shared.spaceId}`;
    const during = await subpage(space, `during-${project.id}`);
    expect(during.status).toBe(201);
    await takeBack(owner, project.id);
    expect(await subpage(space, `during-${project.id}`)).toMatchObject({ status: 201, body: during.body });
    const again = await share(owner, project.id);
    expect(await subpage(space, `during-${project.id}`)).toMatchObject({
      status: 201,
      space: again.spaceId,
      body: during.body,
    });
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
    expect(await task("", 0)).toMatchObject({ space: shared.spaceId, body: { taskId } });

    const during = await task(space, 1);
    expect(during.status).toBeLessThan(300);
    const second = z.object({ taskId: z.string() }).parse(during.body).taskId;
    await takeBack(owner, project.id);
    expect(await task(space, 1)).toMatchObject({ space: "personal", body: { taskId: second } });
  });

  it("lands a late write on the option and the person the return renamed or folded", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);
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
    await purgeDeletedTenants(harness.runtimePool);
    const kept = await movedIds(owner.tenantId);
    await runTransferStrictly(harness.runtimePool, transfer.id);
    expect(await movedIds(owner.tenantId)).toEqual(kept);

    const late = await call(owner, "PATCH", `${space}/api/items/${project.dig}`, {
      properties: { status: "waiting" },
      ifVersion: await versionOf(owner, "", project.dig),
    });
    expect(late).toMatchObject({ status: 200, space: "personal", body: { properties: { status: "waiting2" } } });
    const assigned = await call(owner, "PUT", `${space}/api/items/${project.dig}/relations/people/${spaceAda}`, {});
    expect(assigned).toMatchObject({ status: 200, body: { itemB: project.ada } });

    const recolored = await call(owner, "PATCH", `${theirs}/waiting`, { label: "Waiting for seeds" });
    expect(recolored).toMatchObject({ status: 200, body: { key: "waiting2", label: "Waiting for seeds" } });

    const stranger = await newPerson();
    const person = `${space}/api/items/${project.dig}/relations/people/${spaceAda}`;
    expect((await call(stranger, "GET", `${space}/api/items/${project.dig}`)).status).toBe(404);
    expect((await call(stranger, "PUT", person, {})).status).toBe(404);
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
    expect((await rename(member, "", project.dig, "Mine", version)).status).toBe(404);
    expect((await call(member, "GET", `/api/items/${project.dig}`)).status).toBe(404);
    await takeBack(owner, project.id);
    expect((await rename(member, space, project.dig, "Mine", version)).status).toBe(404);
  });

  it("answers a stranger like for an id that does not exist, on every route that follows", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);
    const stranger = await newPerson();
    // A refusal may echo the ids of its own request, so they are taken out before two answers are compared.
    const told = async (method: string, path: string): Promise<Omit<Answer, "etag">> => {
      const answer = await call(stranger, method, path, method === "GET" ? undefined : {});
      let body = JSON.stringify(answer.body);
      for (const id of path.match(/[0-9a-f-]{36}/g) ?? []) body = body.replaceAll(id, "<id>");
      return { status: answer.status, space: answer.space, body };
    };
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
  });

  it("does not follow for a run credential", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const staying = await newProject(owner);
    await share(owner, project.id);
    const credential = await runInTenant(owner.tenantId, () =>
      withTransaction(harness.runtimePool, (client) =>
        mintMcpRunCredential(client, {
          projectItemId: staying.id,
          capabilities: ["core.item.write"],
          userId: owner.userId,
        }),
      ),
    );
    const headers = { Authorization: `Bearer ${credential.token}` };
    const insert = (itemId: string) =>
      call(owner, "POST", `/api/items/${itemId}/page/insert`, { placement: { at: "end" }, markdown: "x" }, headers);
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
});
