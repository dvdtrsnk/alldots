import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runAsSystem, runInSpace } from "@alldots/shared";
import { changeSpaceMemberRole } from "@alldots/data";
import { endShare, shareWithEditor } from "@alldots/data/testSupport/projectReturnFixtures";
import { runTransferStrictly } from "@alldots/data/testSupport/projectTransferFixtures";
import { findStrings } from "@alldots/data/testSupport/returnedContentFixtures";
import { enableAppModulesForTest, setAppModulesForTest } from "@alldots/data/testSupport";
import { createTranscriptRecord } from "@alldots/data/testSupport/transcriptFixtures";
import { itemBody, movedItemsHarness, type Person } from "./movedItemsHarness.js";

// What a late write does to links, to the parts of a moved project and to the input it was sent with.

describe("a late write to what moved", () => {
  const harness = movedItemsHarness();
  const { newPerson, call, newProject } = harness;

  const share = (owner: Person, projectId: string) =>
    shareWithEditor(harness.adminPool, harness.runtimePool, owner, projectId);

  const pointersOf = async (tenantId: string, itemId: string) =>
    (
      await harness.adminPool.query(
        "SELECT item_a, item_b FROM personal_space_links WHERE tenant_id = $1 AND $2 IN (item_a, item_b)",
        [tenantId, itemId],
      )
    ).rows;

  const newTask = (owner: Person) =>
    owner.world.run(() =>
      owner.world.cp.createItem({ databaseId: owner.world.databaseId("tasks"), properties: { name: "Call" } }),
    );

  it.each([
    ["cleared", "PUT", "", (projectId: string) => ({ targetItemId: null, expectedTargetItemId: projectId })],
    ["deleted", "DELETE", "/:target", () => undefined],
  ])("removes the pointer of a relation that is %s", async (_label, method, suffix, body) => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const task = await newTask(owner);
    await share(owner, project.id);
    const relation = `/api/items/${task.id}/relations/project`;
    expect((await call(owner, "PUT", relation, { targetItemId: project.id })).status).toBe(200);
    expect(await pointersOf(owner.tenantId, task.id)).toHaveLength(1);

    const path = `${relation}${suffix.replace(":target", project.id)}`;
    expect((await call(owner, method, path, body(project.id))).status).toBe(200);
    expect(await pointersOf(owner.tenantId, task.id)).toEqual([]);
  });

  it("makes a pointer for a link of a create that no container carries, and refuses one between two spaces", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const other = await newProject(owner);
    await share(owner, project.id);
    const second = await share(owner, other.id);
    const create = (prefix: string, tasks: string) =>
      call(owner, "POST", `${prefix}/api/databases/${tasks}/items`, {
        properties: { name: "Plan" },
        relations: [{ propertyKey: "subtasks", targetItemIds: [project.dig] }],
      });

    const made = await create("", project.tasks);
    expect(made.status).toBe(201);
    expect(await pointersOf(owner.tenantId, itemBody.parse(made.body).id)).toHaveLength(1);

    const space = `/api/spaces/${second.spaceId}`;
    const databases = z
      .object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) })
      .parse((await call(owner, "GET", `${space}/api/databases`)).body);
    const tasks = databases.databases.find((database) => database.key === "tasks")?.id;
    if (!tasks) throw new Error("The space has no tasks");
    expect(await create(space, tasks)).toMatchObject({
      status: 409,
      body: { error: { code: "item_link_elsewhere" } },
    });
  });

  it("makes no pointer for a target the relation does not lead to", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const task = await newTask(owner);
    await share(owner, project.id);
    const answer = await call(owner, "PUT", `/api/items/${task.id}/relations/project`, { targetItemId: project.dig });
    expect(answer).toMatchObject({ status: 400, body: { error: { code: "validation_failed" } } });
    expect(answer.status).toBeLessThan(500);
    expect(await pointersOf(owner.tenantId, task.id)).toEqual([]);
  });

  it("keeps the refusal, with no pointer, of a link that is stale or carries metadata", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const task = await newTask(owner);
    const other = await newProject(owner);
    await share(owner, project.id);
    const relation = `/api/items/${task.id}/relations/project`;
    // The relation was set anew after the late request saw it.
    expect((await call(owner, "PUT", relation, { targetItemId: other.id })).status).toBe(200);
    const stale = await call(owner, "PUT", relation, { targetItemId: project.id, expectedTargetItemId: project.dig });
    expect(stale).toMatchObject({ status: 409, body: { error: { code: "version_conflict" } } });
    const noted = await call(owner, "PUT", `${relation}/${project.id}`, { metadata: { note: "x" } });
    expect(noted).toMatchObject({ status: 400, body: { error: { code: "validation_failed" } } });
    expect(await pointersOf(owner.tenantId, task.id)).toEqual([]);
  });

  it("answers a list filtered by its query with where the named project is", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    await owner.world.run(() => enableAppModulesForTest(harness.runtimePool, "transcripts"));
    const shared = await share(owner, project.id);
    expect(await call(owner, "GET", `/api/transcripts?projectId=${project.id}`)).toMatchObject({
      status: 410,
      body: { error: { code: "item_moved", details: { itemId: project.id, spaceId: shared.spaceId } } },
    });
  });

  const takeBack = async (owner: Person, projectId: string) =>
    runTransferStrictly(harness.runtimePool, (await endShare(harness.runtimePool, owner, projectId)).id);

  /** A new option of one of the person's own select properties. */
  const ownOption = (person: Person, databaseId: string, propertyKey: string, label: string) =>
    person.world.run(async () => {
      const property = await person.world.cp.getPropertyByKey(databaseId, propertyKey);
      if (!property) throw new Error(`There is no property ${propertyKey}`);
      return (await person.world.cp.addPropertyOption(property.id, { label })).key;
    });

  const ownArea = (person: Person, label: string) => ownOption(person, person.world.projectsDatabaseId, "tags", label);

  const placeAreas = async (person: Person, projectId: string) =>
    (
      await harness.adminPool.query<{ areas: string[] }>(
        "SELECT areas FROM shared_project_places WHERE tenant_id = $1 AND project_item_id = $2",
        [person.tenantId, projectId],
      )
    ).rows[0]?.areas;

  const propertiesOf = async (person: Person, prefix: string, itemId: string) => {
    const answer = await call(person, "GET", `${prefix}/api/items/${itemId}`);
    return itemBody.extend({ properties: z.record(z.string(), z.unknown()) }).parse(answer.body);
  };

  /** A project with an area of its owner's, shared, and a second area that only a late write sets. */
  async function sharedWithAreas() {
    const owner = await newPerson();
    const project = await newProject(owner);
    const before = await ownArea(owner, "Area-held-before");
    const late = await ownArea(owner, "Area-set-late");
    await owner.world.run(() =>
      owner.world.cp.updateItem({
        databaseId: owner.world.projectsDatabaseId,
        itemId: project.id,
        propertiesPatch: { tags: [before] },
      }),
    );
    const { spaceId } = await share(owner, project.id);
    const space = `/api/spaces/${spaceId}`;
    const { version } = await propertiesOf(owner, space, project.id);
    const areaNames = () => findStrings(harness.adminPool, spaceId, ["Area-held-before", "Area-set-late"]);
    return { owner, project, before, late, spaceId, space, version, areaNames };
  }

  it.each(["current", "outdated"])(
    "tells the space nothing of an area set late with a version that is %s",
    async (kind) => {
      const { owner, project, before, late, space, version, areaNames } = await sharedWithAreas();

      const answer = await call(owner, "PATCH", `/api/items/${project.id}`, {
        properties: { tags: [late] },
        ifVersion: kind === "current" ? version : "999",
      });

      expect(answer.status).toBe(kind === "current" ? 200 : 409);
      expect(await areaNames()).toEqual([]);
      expect((await propertiesOf(owner, space, project.id)).version).toBe(version);
      const kept = kind === "current" ? [late] : [before];
      expect(await placeAreas(owner, project.id)).toEqual(kept);

      await takeBack(owner, project.id);
      expect((await propertiesOf(owner, "", project.id)).properties.tags).toEqual(kept);
    },
  );

  it("takes an empty list of areas set late", async () => {
    const { owner, project, version } = await sharedWithAreas();
    const answer = await call(owner, "PATCH", `/api/items/${project.id}`, {
      properties: { tags: [] },
      ifVersion: version,
    });
    expect(answer.status).toBe(200);
    expect(await placeAreas(owner, project.id)).toEqual([]);
  });

  it.each([
    ["changes the name in the space beside a late area", "late", "current", 200],
    ["changes neither for an area that does not exist", "unknown", "current", 400],
    ["changes neither for an outdated version", "late", "outdated", 409],
  ])("%s", async (_label, area, kind, status) => {
    const { owner, project, before, late, space, version, areaNames } = await sharedWithAreas();

    const answer = await call(owner, "PATCH", `/api/items/${project.id}`, {
      properties: { name: "Orchard", tags: [area === "late" ? late : "no-such-area"] },
      ifVersion: kind === "current" ? version : "999",
    });

    expect(answer.status).toBe(status);
    const done = status === 200;
    expect((await propertiesOf(owner, space, project.id)).properties.name).toBe(done ? "Orchard" : "Garden");
    expect(await placeAreas(owner, project.id)).toEqual(done ? [late] : [before]);
    expect(await areaNames()).toEqual([]);
  });

  it("makes a subproject created late without its area, which the person's place has", async () => {
    const { owner, project, late, space, spaceId, areaNames } = await sharedWithAreas();
    const create = (name: string, area: string) =>
      call(owner, "POST", `/api/databases/${owner.world.projectsDatabaseId}/items`, {
        properties: { name, tags: [area] },
        relations: [{ propertyKey: "parent", targetItemIds: [project.id] }],
      });

    const refused = await create("Shed", "no-such-area");
    expect(refused).toMatchObject({ status: 400, body: { error: { code: "validation_failed" } } });
    const made = await create("Pond", late);

    expect(made).toMatchObject({ status: 201, space: spaceId });
    const { id } = itemBody.parse(made.body);
    expect((await propertiesOf(owner, space, id)).properties.tags).toBeUndefined();
    expect(await placeAreas(owner, id)).toEqual([late]);
    expect(await areaNames()).toEqual([]);
    expect(await findStrings(harness.adminPool, spaceId, ["Shed"])).toEqual([]);
  });

  it("keeps areas chosen since when a late create is repeated", async () => {
    const { owner, project, before, late, areaNames } = await sharedWithAreas();
    const create = () =>
      call(
        owner,
        "POST",
        `/api/databases/${owner.world.projectsDatabaseId}/items`,
        {
          properties: { name: "Pond", tags: [late] },
          relations: [{ propertyKey: "parent", targetItemIds: [project.id] }],
        },
        { "Idempotency-Key": `pond-${project.id}` },
      );
    const { id } = itemBody.parse((await create()).body);
    expect((await call(owner, "PUT", `/api/shared-projects/${id}/place`, { areas: [before] })).status).toBe(200);

    expect(itemBody.parse((await create()).body).id).toBe(id);
    expect(await placeAreas(owner, id)).toEqual([before]);
    expect(await areaNames()).toEqual([]);
  });

  it.each(["current", "outdated"])(
    "brings an option of a task used late with a version that is %s only when it is current",
    async (kind) => {
      const owner = await newPerson();
      const project = await newProject(owner);
      const label = "Status-of-the-owner";
      const key = await ownOption(owner, owner.world.databaseId("tasks"), "status", label);
      const { spaceId } = await share(owner, project.id);
      expect(await findStrings(harness.adminPool, spaceId, [label])).toEqual([]);

      const answer = await call(owner, "PATCH", `/api/items/${project.dig}`, {
        properties: { status: key },
        ifVersion: kind === "current" ? project.versions.dig : "999",
      });

      expect(answer.status).toBe(kind === "current" ? 200 : 409);
      const found = await findStrings(harness.adminPool, spaceId, [label]);
      if (kind === "current") expect(found).not.toEqual([]);
      else expect(found).toEqual([]);
    },
  );

  it("lets a viewer set their own areas late and nothing else", async () => {
    const owner = await newPerson();
    const member = await newPerson();
    const project = await newProject(owner);
    const { spaceId } = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, project.id, member);
    const role = { spaceId, actorUserId: owner.userId, memberUserId: member.userId };
    await runAsSystem("test", () => changeSpaceMemberRole(harness.runtimePool, { ...role, role: "viewer" }));
    const area = await ownArea(member, "Area-of-the-viewer");
    const patch = (properties: Record<string, unknown>) =>
      call(member, "PATCH", `/api/items/${project.id}`, { properties });

    expect(await patch({ tags: [area], name: "Mine" })).toMatchObject({ status: 403 });
    expect(await placeAreas(member, project.id)).toBeUndefined();
    expect(await patch({ tags: [area] })).toMatchObject({ status: 200, space: spaceId });
    expect(await placeAreas(member, project.id)).toEqual([area]);
    // A tags-shaped write of what is no project needs the role to write.
    expect(await call(member, "PATCH", `/api/items/${project.dig}`, { properties: { tags: [area] } })).toMatchObject({
      status: 403,
    });
    expect(await findStrings(harness.adminPool, spaceId, ["Area-of-the-viewer"])).toEqual([]);
  });

  it("brings no area into the space for a late write of personal values, which stays refused", async () => {
    const { owner, project, late, areaNames } = await sharedWithAreas();
    const answer = await call(owner, "PUT", `/api/items/${project.id}/personal`, { values: { tags: [late] } });
    expect(answer).toMatchObject({ status: 400, body: { error: { code: "validation_failed" } } });
    expect(await areaNames()).toEqual([]);
  });

  it("keeps a late area of the address of an earlier sharing in the place of the current one", async () => {
    const { owner, project, late, spaceId: first } = await sharedWithAreas();
    await takeBack(owner, project.id);
    const { spaceId } = await share(owner, project.id);

    const answer = await call(owner, "PATCH", `/api/spaces/${first}/api/items/${project.id}`, {
      properties: { tags: [late] },
    });

    expect(answer).toMatchObject({ status: 200, space: spaceId });
    expect(await placeAreas(owner, project.id)).toEqual([late]);
    expect(await findStrings(harness.adminPool, spaceId, ["Area-set-late"])).toEqual([]);
  });

  it("adds no option to a shared project's schema for a viewer's late write", async () => {
    const owner = await newPerson();
    const member = await newPerson();
    const project = await newProject(owner);
    const shared = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, project.id, member);
    const role = { spaceId: shared.spaceId, actorUserId: owner.userId, memberUserId: member.userId };
    await runAsSystem("test", () => changeSpaceMemberRole(harness.runtimePool, { ...role, role: "viewer" }));
    const listed = z.object({
      properties: z.array(z.object({ id: z.string(), key: z.string(), config: z.unknown().optional() })),
    });
    const statusOf = async (person: Person, prefix: string, databaseId: string) => {
      const answer = await call(person, "GET", `${prefix}/api/databases/${databaseId}/properties`);
      const status = listed.parse(answer.body).properties.find((property) => property.key === "status");
      if (!status) throw new Error("A task has no status");
      return status;
    };
    const databases = z
      .object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) })
      .parse((await call(owner, "GET", `/api/spaces/${shared.spaceId}/api/databases`)).body);
    const spaceTasks = databases.databases.find((database) => database.key === "tasks")?.id;
    if (!spaceTasks) throw new Error("The space has no tasks");
    const spaceStatus = () => statusOf(owner, `/api/spaces/${shared.spaceId}`, spaceTasks);
    const before = (await spaceStatus()).config;
    const mine = await statusOf(member, "", member.world.databaseId("tasks"));
    expect((await call(member, "POST", `/api/properties/${mine.id}/options`, { label: "Waiting" })).status).toBe(201);

    const late = await call(member, "PUT", `/api/items/${project.dig}/personal`, { values: { status: "waiting" } });

    expect(late).toMatchObject({ status: 400, space: shared.spaceId, body: { error: { code: "validation_failed" } } });

    expect((await spaceStatus()).config).toEqual(before);
  });

  it("lets the owner alone link a shared item to an item of their own", async () => {
    const owner = await newPerson();
    const member = await newPerson();
    const project = await newProject(owner);
    await shareWithEditor(harness.adminPool, harness.runtimePool, owner, project.id, member);
    const set = async (person: Person) => {
      const own = await person.world.run(() =>
        person.world.cp.createItem({ databaseId: person.world.projectsDatabaseId, properties: { name: "Own" } }),
      );
      return call(person, "PUT", `/api/items/${project.dig}/relations/project`, { targetItemId: own.id });
    };
    const linked = async () =>
      (
        await harness.adminPool.query<{ tenant_id: string }>(
          "SELECT tenant_id FROM personal_space_links WHERE $1 IN (item_a, item_b)",
          [project.dig],
        )
      ).rows.map((row) => row.tenant_id);

    expect(await set(member)).toMatchObject({ status: 400, body: { error: { code: "validation_failed" } } });
    expect(await linked()).toEqual([]);

    expect((await set(owner)).status).toBe(200);
    expect(await linked()).toEqual([owner.tenantId]);
  });

  it("refuses a malformed request for a moved item as it would for any other", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);
    const page = `/api/items/${project.dig}/page.md`;
    const read = () => call(owner, "GET", `/api/spaces/${shared.spaceId}${page}`);
    const before = (await read()).body;

    const badText = await fetch(`${harness.baseUrl}${page}`, {
      method: "PUT",
      headers: { ...owner.headers, "Content-Type": "text/markdown; charset=utf-8", "If-Match": project.etag },
      body: new Uint8Array([0x61, 0xff, 0xfe]),
    });
    expect([badText.status, await badText.json()]).toMatchObject([400, { error: { code: "validation_failed" } }]);
    const badField = await call(owner, "POST", `/api/items/${project.dig}/page/insert`, {
      placement: "end",
      markdown: "x",
      nope: 1,
    });
    expect(badField).toMatchObject({ status: 400, body: { error: { code: "validation_failed" } } });
    expect((await read()).body).toBe(before);
  });

  it("answers an option key that cannot be decoded without failing", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);
    const space = `/api/spaces/${shared.spaceId}`;
    const databases = z
      .object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) })
      .parse((await call(owner, "GET", `${space}/api/databases`)).body);
    const tasks = databases.databases.find((database) => database.key === "tasks")?.id;
    const properties = z
      .object({ properties: z.array(z.object({ id: z.string(), key: z.string() })) })
      .parse((await call(owner, "GET", `${space}/api/databases/${tasks}/properties`)).body);
    const status = properties.properties.find((property) => property.key === "status")?.id;
    await runTransferStrictly(harness.runtimePool, (await endShare(harness.runtimePool, owner, project.id)).id);
    const answer = await call(owner, "PATCH", `${space}/api/properties/${status}/options/%E0%A4%A`, { label: "x" });
    expect(answer).toMatchObject({ status: 400, body: { error: { code: "validation_failed" } } });
    expect(answer.status).toBeLessThan(500);
  });

  it("follows a write to an inline database of the project", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const inline = await owner.world.run(async () => {
      const database = await owner.world.cp.createDatabase({ name: "Beds", parentItemId: project.id });
      await owner.world.cp.createProperty({ databaseId: database.id, key: "name", name: "Name", type: "title" });
      return database;
    });
    const shared = await share(owner, project.id);
    expect(await call(owner, "PATCH", `/api/databases/${inline.id}`, { name: "Borders" })).toMatchObject({
      status: 200,
      space: shared.spaceId,
    });
  });

  it("follows a new inline database and a recording of what moved, and tells a stranger nothing", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const event = await owner.world.newLinkedItem("events", "project", project.id, {
      name: "Meet the gardener",
      date: "2027-01-10",
    });
    await owner.world.run(() => enableAppModulesForTest(harness.runtimePool, "transcripts"));
    const shared = await share(owner, project.id);
    const database = { name: "Beds", parentItemId: project.id };
    const audio = (eventId: string) => ({
      "Content-Type": "audio/mp4",
      "X-Filename": "note.m4a",
      "X-Event-Id": eventId,
    });

    const stranger = await newPerson();
    await stranger.world.run(() => enableAppModulesForTest(harness.runtimePool, "transcripts"));
    expect((await call(stranger, "POST", "/api/recordings", "audio", audio(event))).status).toBe(404);
    expect((await call(stranger, "POST", "/api/databases", database)).space).toBeNull();
    expect(await call(owner, "POST", "/api/databases", database)).toMatchObject({ status: 201, space: shared.spaceId });
    expect(await call(owner, "POST", "/api/recordings", "audio", audio(event))).toMatchObject({
      status: 201,
      space: shared.spaceId,
    });
  });

  it("links a new item to the original of a person its offline device knew by a copy", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    await share(owner, project.id);
    const { rows } = await harness.adminPool.query<{ copy_id: string }>(
      "SELECT copy_id FROM project_transfer_copies WHERE tenant_id = $1 AND original_id = $2",
      [owner.tenantId, project.bob],
    );

    const made = await call(owner, "POST", `/api/databases/${project.tasks}/items`, {
      properties: { name: "Ask Bob" },
      relations: [{ propertyKey: "people", targetItemIds: [rows[0]?.copy_id] }],
    });

    expect(made.status).toBe(201);
    const id = (made.body as { id: string }).id;
    const edges = await harness.adminPool.query(
      "SELECT 1 FROM item_relations WHERE tenant_id = $1 AND item_a IN ($2, $3) AND item_b IN ($2, $3)",
      [owner.tenantId, id, project.bob],
    );
    expect(edges.rowCount).toBe(1);
    expect(await pointersOf(owner.tenantId, id)).toEqual([]);
  });

  it("sets the alarm of a moved series as the member's own on its current task", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const made = await call(owner, "PATCH", `/api/items/${project.dig}`, {
      properties: { date: "2027-01-10" },
      ifVersion: project.versions.dig,
    });
    expect(made.status).toBe(200);
    expect((await call(owner, "PUT", `/api/tasks/${project.dig}/recurrence`, { preset: "daily" })).status).toBe(200);
    const read = () => call(owner, "GET", `/api/items/${project.dig}`);
    const { seriesId } = (await read()).body as { properties: unknown } & { seriesId?: string };
    const series = seriesId ?? ((await read()).body as { properties: { seriesId: string } }).properties.seriesId;
    const shared = await share(owner, project.id);

    const late = await call(owner, "PATCH", `/api/tasks/series/${series}`, { name: "Dig daily", alarm: true });

    expect(late).toMatchObject({ status: 200, space: shared.spaceId, body: { seriesId: series } });
    const inSpace = await call(owner, "GET", `/api/spaces/${shared.spaceId}/api/items/${project.dig}`);
    expect(inSpace).toMatchObject({ body: { properties: { name: "Dig daily", alarm: true } } });
  });

  it("takes an upload and reads of the schema at the address of a project that came back", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);
    const space = `/api/spaces/${shared.spaceId}/api`;
    const listed = (await call(owner, "GET", `${space}/databases`)).body as {
      databases: { id: string; key: string }[];
    };
    const tasks = listed.databases.find((database) => database.key === "tasks");
    if (!tasks) throw new Error("The space has no tasks");
    const attached = await call(owner, "POST", `${space}/files`, "Planting plan", {
      "Content-Type": "text/plain",
      "X-Filename": "plan.txt",
      "X-Attach-To-Item": project.dig,
      "X-Attach-Relation": "tasks",
    });
    const { file } = itemBody.parse(attached.body).properties as { file: { blobId: string } };
    await runTransferStrictly(harness.runtimePool, (await endShare(harness.runtimePool, owner, project.id)).id);
    const upload = (person: Person) =>
      call(person, "POST", `${space}/files`, "Seeds", { "Content-Type": "text/plain", "X-Filename": "seeds.txt" });

    expect(await upload(owner)).toMatchObject({ status: 201, space: "personal" });
    expect(await upload(await newPerson())).toMatchObject({ status: 404, space: null });
    expect(await call(owner, "GET", `${space}/databases/${tasks.id}/properties`)).toMatchObject({
      status: 410,
      body: { error: { code: "item_moved" } },
    });
    const stranger = await newPerson();
    const reads = [
      ["GET", `${space}/blobs/${file.blobId}`, undefined, { status: 200, body: "Planting plan" }],
      ["GET", `${space}/schema`, undefined, { status: 200 }],
      ["POST", `${space}/blobs`, "%PDF-1.4 seed list", { status: 201 }],
    ] as const;
    for (const [method, path, body, answer] of reads) {
      const headers = { "Content-Type": "text/plain" };
      expect(await call(owner, method, path, body, headers)).toMatchObject({ ...answer, space: "personal" });
      expect(await call(stranger, method, path, body, headers)).toMatchObject({ status: 404, space: null });
    }
  });

  it.each([
    ["in the space", true],
    ["in the personal tenant", false],
  ])("refuses a stale version of a write of personal values alone %s", async (_label, shared) => {
    const owner = await newPerson();
    const project = await newProject(owner);
    if (shared) await share(owner, project.id);
    const patch = (ifVersion: string) =>
      call(owner, "PATCH", `/api/items/${project.dig}`, { properties: { manualOrder: 3 }, ifVersion });

    expect(await patch("0")).toMatchObject({ status: 409, body: { error: { code: "version_conflict" } } });
    if (shared) expect((await patch(project.versions.dig)).status).toBe(200);
  });

  /** A task of the owner outside any project, and an event of a project that is then shared. */
  async function taskAndMovedEvent() {
    const owner = await newPerson();
    const project = await newProject(owner);
    const event = await owner.world.newLinkedItem("events", "project", project.id, {
      name: "Meet the gardener",
      date: "2027-01-10",
    });
    const task = await newTask(owner);
    const shared = await share(owner, project.id);
    const pointers = async () =>
      (
        await harness.adminPool.query<{ relation_key: string }>(
          "SELECT relation_key FROM personal_space_links WHERE tenant_id = $1 AND $2 IN (item_a, item_b) ORDER BY 1",
          [owner.tenantId, task.id],
        )
      ).rows.map((row) => row.relation_key);
    return { owner, event, task: task.id, spaceId: shared.spaceId, pointers };
  }

  it.each([
    ["that event", (event: string) => `/host-events/${event}`],
    ["all events", () => "/host-events"],
  ])("keeps a late link of a task to a moved event as a pointer, removed with %s", async (_label, removal) => {
    const { owner, event, task, pointers } = await taskAndMovedEvent();

    expect(await call(owner, "PUT", `/api/tasks/${task}/host-events/${event}`)).toMatchObject({
      status: 200,
      body: { taskId: task, hostEvents: [] },
    });
    expect(await pointers()).toEqual(["hostEvents"]);

    expect((await call(owner, "DELETE", `/api/tasks/${task}${removal(event)}`, {})).status).toBe(200);
    expect(await pointers()).toEqual([]);
  });

  it.each(["hostEvents", "completedInEvent"])(
    "writes no pointer of %s, which the system owns, for a create",
    async (propertyKey) => {
      const { owner, event, task } = await taskAndMovedEvent();
      const { databaseId } = z
        .object({ databaseId: z.string() })
        .parse((await call(owner, "GET", `/api/items/${task}`)).body);
      const body = { properties: { name: "Plan" }, relations: [{ propertyKey, targetItemIds: [event] }] };

      const answer = await call(owner, "POST", `/api/databases/${databaseId}/items`, body, {
        "Idempotency-Key": `owned-${task}`,
      });

      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.status).toBeLessThan(500);
      const written = await harness.adminPool.query("SELECT 1 FROM personal_space_links WHERE tenant_id = $1", [
        owner.tenantId,
      ]);
      expect(written.rows).toEqual([]);
    },
  );

  it("refuses a keyed create whose link carries metadata, with no item and no pointer", async () => {
    const { owner, task, event } = await taskAndMovedEvent();
    const { databaseId } = z
      .object({ databaseId: z.string() })
      .parse((await call(owner, "GET", `/api/items/${task}`)).body);

    const answer = await call(
      owner,
      "POST",
      `/api/databases/${databaseId}/items`,
      { properties: { name: "Plan" }, relations: [{ propertyKey: "events", targetItemIds: [event], metadata: {} }] },
      { "Idempotency-Key": `noted-${task}` },
    );

    expect(answer).toMatchObject({ status: 400, body: { error: { code: "validation_failed" } } });
    const written = await harness.adminPool.query("SELECT 1 FROM personal_space_links WHERE tenant_id = $1", [
      owner.tenantId,
    ]);
    expect(written.rows).toEqual([]);
  });

  const edgesBetween = async (tenantId: string, first: string, second: string) =>
    (
      await harness.adminPool.query(
        "SELECT item_a, item_b FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
        [tenantId, first, second],
      )
    ).rows;

  it("restores no pointer as an edge that would close a cycle of tasks", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const task = await newTask(owner);
    const { spaceId } = await share(owner, project.id);
    const set = (prefix: string, child: string, parent: string) =>
      call(owner, "PUT", `${prefix}/api/items/${child}/relations/parent`, { targetItemId: parent });
    expect((await set("", task.id, project.dig)).status).toBe(200);
    expect((await set(`/api/spaces/${spaceId}`, project.dig, task.id)).status).toBe(200);

    await runTransferStrictly(harness.runtimePool, (await endShare(harness.runtimePool, owner, project.id)).id);

    expect(await edgesBetween(owner.tenantId, task.id, project.dig)).toHaveLength(1);
    expect(await pointersOf(owner.tenantId, task.id)).toHaveLength(1);
  });

  it("says where an item is that the stored filter of a queried view names", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const filter = { type: "relation_contains", property: "project", value: project.id };
    const made = await call(owner, "POST", `/api/databases/${owner.world.databaseId("tasks")}/views`, {
      name: "Of the garden",
      type: "table",
      config: { filter },
    });
    const view = `/api/views/${itemBody.pick({ id: true }).parse(made.body).id}/query`;
    expect((await call(owner, "POST", view, {})).status).toBe(200);
    const { spaceId } = await share(owner, project.id);

    expect(await call(owner, "POST", view, {})).toMatchObject({
      status: 410,
      body: { error: { code: "item_moved", details: { itemId: project.id, spaceId } } },
    });
    // A filter the request sends takes the stored one's place.
    const other = { type: "is_not_empty", property: "name" };
    expect((await call(owner, "POST", view, { filter: other })).status).toBe(200);
  });

  it("answers a view of a switched off app module as unknown, whatever its stored filter names", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const { world } = owner;
    await world.run(() => enableAppModulesForTest(harness.runtimePool, "transcripts"));
    const made = await call(owner, "POST", `/api/databases/${world.databaseId("transcripts")}/views`, {
      name: "Of the garden",
      type: "table",
      config: { filter: { type: "relation_contains", property: "project", value: project.id } },
    });
    const viewId = itemBody.pick({ id: true }).parse(made.body).id;
    await share(owner, project.id);
    expect((await call(owner, "POST", `/api/views/${viewId}/query`, {})).status).toBe(410);
    await world.run(() => setAppModulesForTest(harness.runtimePool, { transcripts: false }));

    const unknown = randomUUID();
    const closed = await call(owner, "POST", `/api/views/${viewId}/query`, {});
    const missing = await call(owner, "POST", `/api/views/${unknown}/query`, {});
    expect(closed.status).toBe(404);
    expect(JSON.stringify(closed.body).replaceAll(viewId, unknown)).toBe(JSON.stringify(missing.body));
  });

  it("says a column the return renamed by its new key, wherever a late write names one", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const other = await newProject(owner);
    const { spaceId } = await share(owner, project.id);
    const space = `/api/spaces/${spaceId}/api`;
    const { databases } = z
      .object({ databases: z.array(z.object({ id: z.uuid(), key: z.string().nullable() })) })
      .parse((await call(owner, "GET", `${space}/databases`)).body);
    const [tasks, projects] = ["tasks", "projects"].map(
      (key) => databases.find((database) => database.key === key)?.id,
    );
    if (!tasks || !projects) throw new Error("The space has no tasks or projects");
    await runTransferStrictly(harness.runtimePool, (await endShare(harness.runtimePool, owner, project.id)).id);
    // As the return records a column whose key the owner had taken: the space's key is `taken`, home's is `project`.
    await harness.adminPool.query(
      `INSERT INTO moved_ids (tenant_id, space_tenant_id, kind, scope, old_id, new_id)
       VALUES ($1, $2, 'propertyKey', $3, 'taken', 'project'), ($1, $2, 'propertyKey', $4, 'higher', 'parent')`,
      [owner.tenantId, spaceId, tasks, projects],
    );
    const item = `${space}/items/${project.dig}/relations/taken`;
    const linked = async (itemId: string) => (await edgesBetween(owner.tenantId, itemId, other.id)).length;

    const config = {
      groupBy: "taken",
      sort: [{ property: "taken", direction: "asc" }],
      filter: {
        type: "and",
        nodes: [
          { type: "not", node: { type: "relation_is_empty", property: "taken" } },
          // The second step is a column of the database the first one reaches.
          { type: "relation_path_contains", path: ["taken", "higher"], value: other.id },
        ],
      },
      propertyOrder: ["taken"],
      visibility: { taken: false },
      widths: { taken: 10 },
    };
    const renamed = JSON.stringify(config).replaceAll("taken", "project").replaceAll("higher", "parent");
    const writes: [string, () => Promise<void>][] = [
      [
        "a relation set",
        async () => {
          expect((await call(owner, "PUT", item, { targetItemId: other.id })).status).toBe(200);
          expect(await linked(project.dig)).toBe(1);
        },
      ],
      [
        "a relation removed",
        async () => {
          expect((await call(owner, "DELETE", `${item}/${other.id}`)).status).toBe(200);
          expect(await linked(project.dig)).toBe(0);
        },
      ],
      [
        "a relation added",
        async () => {
          expect((await call(owner, "PUT", `${item}/${other.id}`, {})).status).toBe(200);
          expect(await linked(project.dig)).toBe(1);
        },
      ],
      [
        "a relation of a new item",
        async () => {
          const made = await call(owner, "POST", `${space}/databases/${tasks}/items`, {
            properties: { name: "Plan" },
            relations: [{ propertyKey: "taken", targetItemIds: [other.id] }],
          });
          expect(made.status).toBe(201);
          expect(await linked(itemBody.parse(made.body).id)).toBe(1);
        },
      ],
      [
        "a view, made and changed",
        async () => {
          const view = z.object({ id: z.uuid(), config: z.unknown() });
          const made = await call(owner, "POST", `${space}/databases/${tasks}/views`, {
            name: "Mine",
            type: "table",
            config,
          });
          expect(made.status).toBe(201);
          const { id, config: stored } = view.parse(made.body);
          expect(stored).toEqual(JSON.parse(renamed));
          const changed = await call(owner, "PATCH", `${space}/views/${id}`, { config: { groupBy: "taken" } });
          expect(changed).toMatchObject({ status: 200, body: { config: { groupBy: "project" } } });
        },
      ],
    ];
    for (const [label, write] of writes) {
      await write().catch((error: unknown) => {
        throw new Error(label, { cause: error });
      });
    }
  });

  it("keeps the personal project a space's item was given when the project returns", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const home = await newProject(owner);
    const { spaceId } = await share(owner, project.id);
    const item = `/api/spaces/${spaceId}/api/items/${project.dig}`;
    expect((await call(owner, "PUT", `${item}/relations/project`, { targetItemId: home.id })).status).toBe(200);
    expect(await edgesBetween(spaceId, project.id, project.dig)).toHaveLength(1);

    await runTransferStrictly(harness.runtimePool, (await endShare(harness.runtimePool, owner, project.id)).id);

    expect(await edgesBetween(owner.tenantId, home.id, project.dig)).toHaveLength(1);
    expect(await edgesBetween(owner.tenantId, project.id, project.dig)).toEqual([]);
    expect(await pointersOf(owner.tenantId, project.dig)).toEqual([]);
    // The edge to the space's root that the pointer's took the room of is counted.
    const { rows } = await harness.adminPool.query<{ counts: Record<string, number> }>(
      "SELECT unrestored_counts AS counts FROM project_transfers WHERE personal_tenant_id = $1 AND direction = 'return'",
      [owner.tenantId],
    );
    expect(rows[0]?.counts).toMatchObject({ item_relations: 1 });
  });

  it("closes a task in a moved event it was put into", async () => {
    const { owner, event, task, pointers } = await taskAndMovedEvent();
    const complete = () => call(owner, "PUT", `/api/tasks/${task}/completed-in-event/${event}`, {});

    expect(await complete()).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    await call(owner, "PUT", `/api/tasks/${task}/host-events/${event}`);
    expect((await complete()).status).toBe(200);

    // A pointer is named by the property on the relation's first side, the Event's here.
    expect(await pointers()).toEqual(["completedTasks", "hostEvents"]);
    const read = await call(owner, "GET", `/api/items/${task}`);
    expect(read.body).toMatchObject({ properties: { status: "done" } });
  });

  /** Puts the task into an upcoming Event of the owner's own tenant; answers how many edges join the two. */
  async function hostLocally(owner: Person, task: string) {
    const local = await owner.world.run(() =>
      owner.world.cp.createItem({
        databaseId: owner.world.databaseId("events"),
        properties: { name: "Water the beds", date: "2027-01-11" },
      }),
    );
    expect((await call(owner, "PUT", `/api/tasks/${task}/host-events/${local.id}`)).status).toBe(200);
    const edges = async () =>
      (
        await harness.adminPool.query(
          "SELECT 1 FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
          [owner.tenantId, task, local.id],
        )
      ).rowCount;
    return { id: local.id, edges };
  }

  it("keeps one completion through closing in a moved event, reopening and closing in a local one", async () => {
    const { owner, event, task, pointers } = await taskAndMovedEvent();
    const local = await hostLocally(owner, task);
    await call(owner, "PUT", `/api/tasks/${task}/host-events/${event}`);
    const completeIn = (eventId: string) => call(owner, "PUT", `/api/tasks/${task}/completed-in-event/${eventId}`, {});
    const reopen = async () => {
      const { version } = itemBody.parse((await call(owner, "GET", `/api/items/${task}`)).body);
      return call(owner, "PATCH", `/api/items/${task}`, { properties: { status: "notDone" }, ifVersion: version });
    };

    expect((await completeIn(event)).status).toBe(200);
    // The hosting edge alone: the hook adds no completion in the upcoming local event.
    expect(await local.edges()).toBe(1);
    expect(await pointers()).toEqual(["completedTasks", "hostEvents"]);

    expect((await reopen()).status).toBe(200);
    expect(await pointers()).toEqual(["hostEvents"]);
    expect((await completeIn(event)).status).toBe(200);

    expect((await completeIn(local.id)).status).toBe(200);
    expect(await local.edges()).toBe(2);
    expect(await pointers()).toEqual(["hostEvents"]);

    expect((await completeIn(event)).status).toBe(200);
    expect(await local.edges()).toBe(1);
    expect(await pointers()).toEqual(["completedTasks", "hostEvents"]);
  });

  it("leaves a custom database's own completedTasks link alone when the task is reopened", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const task = await newTask(owner);
    const tasks = owner.world.databaseId("tasks");
    const database = z.object({ id: z.uuid() }).parse(
      (
        await call(owner, "POST", "/api/databases", {
          name: "Chores",
          parentItemId: project.id,
          properties: [
            {
              key: "completedTasks",
              name: "Done with",
              type: "relation",
              targetDatabaseId: tasks,
              cardinality: "many_to_many",
            },
          ],
        })
      ).body,
    );
    const row = itemBody.parse(
      (await call(owner, "POST", `/api/databases/${database.id}/items`, { properties: { name: "Weed" } })).body,
    );
    expect((await call(owner, "PUT", `/api/items/${row.id}/relations/completedTasks/${task.id}`, {})).status).toBe(200);
    const local = await hostLocally(owner, task.id);
    // The cut link of the custom database stays as a pointer of the same property name.
    await share(owner, project.id);
    const status = async (next: string) => {
      const { version } = itemBody.parse((await call(owner, "GET", `/api/items/${task.id}`)).body);
      return call(owner, "PATCH", `/api/items/${task.id}`, { properties: { status: next }, ifVersion: version });
    };

    expect((await status("done")).status).toBe(200);
    expect(await local.edges()).toBe(2);
    expect((await status("notDone")).status).toBe(200);
    expect(await local.edges()).toBe(1);
    expect(await pointersOf(owner.tenantId, task.id)).toHaveLength(1);
  });

  it.each([
    ["the task", false],
    ["the event", true],
  ])("writes no pointer and no status when %s was trashed", async (_label, targetTrashed) => {
    const { owner, event, task, spaceId, pointers } = await taskAndMovedEvent();
    expect((await call(owner, "PUT", `/api/tasks/${task}/host-events/${event}`)).status).toBe(200);
    const trashed = targetTrashed ? `/api/spaces/${spaceId}/api/items/${event}` : `/api/items/${task}`;
    expect((await call(owner, "DELETE", trashed)).status).toBeLessThan(300);
    const refused = { status: 404, body: { error: { code: "not_found" } } };

    expect(await call(owner, "PUT", `/api/tasks/${task}/completed-in-event/${event}`, {})).toMatchObject(refused);
    expect(await call(owner, "PUT", `/api/tasks/${task}/host-events/${event}`)).toMatchObject(refused);
    expect(await pointers()).toEqual(["hostEvents"]);
    const stored = await harness.adminPool.query<{ status: string }>(
      "SELECT properties->>'status' AS status FROM items WHERE tenant_id = $1 AND id = $2",
      [owner.tenantId, task],
    );
    expect(stored.rows[0]?.status).toBe("notDone");
  });

  it("refuses a new task of a moved project with a second project kept at home", async () => {
    const owner = await newPerson();
    const shared = await newProject(owner);
    await share(owner, shared.id);
    // Followed into the space, the create can only point at the project that stayed.
    const home = await newProject(owner);

    const answer = await call(owner, "POST", `/api/databases/${owner.world.databaseId("tasks")}/items`, {
      properties: { name: "Call" },
      relations: [{ propertyKey: "project", targetItemIds: [shared.id, home.id] }],
    });

    expect(answer.status).toBeGreaterThanOrEqual(400);
    const written = await harness.adminPool.query("SELECT 1 FROM personal_space_links WHERE tenant_id = $1", [
      owner.tenantId,
    ]);
    expect(written.rowCount).toBe(0);
  });

  it.each(["count", "query"])("tells a %s whose filter names a moved item where it is", async (read) => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);
    const databaseId = owner.world.databaseId("tasks");
    const filter = { type: "relation_contains", property: "project", value: project.id };

    const answer =
      read === "count"
        ? await call(owner, "POST", "/api/items/count", { items: [{ databaseId, filter }] })
        : await call(owner, "POST", `/api/databases/${databaseId}/query`, { filter });

    expect(answer).toMatchObject({
      status: 410,
      body: { error: { code: "item_moved", details: { itemId: project.id, spaceId: shared.spaceId } } },
    });
  });

  it("names the moved item, not its database, to a filtered query of a space that ended", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);
    const space = `/api/spaces/${shared.spaceId}/api`;
    const listed = (await call(owner, "GET", `${space}/databases`)).body as {
      databases: { id: string; key: string }[];
    };
    await runTransferStrictly(harness.runtimePool, (await endShare(harness.runtimePool, owner, project.id)).id);
    const filter = { type: "relation_contains", property: "project", value: project.id };

    // Every database, so that no order in which the ids are found answers this by chance.
    for (const database of listed.databases) {
      expect(await call(owner, "POST", `${space}/databases/${database.id}/query`, { filter })).toMatchObject({
        status: 410,
        body: { error: { code: "item_moved", details: { itemId: project.id, spaceId: null } } },
      });
    }
  });

  it("closes a space's task in an event of the owner's own tenant, for the owner alone", async () => {
    const owner = await newPerson();
    const member = await newPerson();
    const project = await newProject(owner);
    const eventsDatabaseId = owner.world.databaseId("events");
    const home = await owner.world.run(() =>
      owner.world.cp.createItem({
        databaseId: eventsDatabaseId,
        properties: { name: "At home", date: "2027-01-10" },
      }),
    );
    const spaceEvent = await owner.world.newLinkedItem("events", "project", project.id, {
      name: "Upcoming in the project",
      date: "2027-01-11",
    });
    const { spaceId } = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, project.id, member);
    const task = `/api/spaces/${spaceId}/api/tasks/${project.dig}`;
    expect((await call(owner, "PUT", `${task}/host-events/${spaceEvent}`)).status).toBe(200);
    expect((await call(owner, "PUT", `${task}/host-events/${home.id}`)).status).toBe(200);
    const complete = (person: Person) => call(person, "PUT", `${task}/completed-in-event/${home.id}`, {});

    expect(await complete(member)).toMatchObject({ status: 404 });
    for (const attempt of [await complete(owner), await complete(owner)]) expect(attempt.status).toBe(200);

    const pointers = await harness.adminPool.query<{ relation_key: string }>(
      "SELECT relation_key FROM personal_space_links WHERE tenant_id = $1 AND $2 IN (item_a, item_b) ORDER BY 1",
      [owner.tenantId, project.dig],
    );
    expect(pointers.rows.map((row) => row.relation_key)).toEqual(["completedTasks", "hostEvents"]);
    const read = await call(owner, "GET", `/api/spaces/${spaceId}/api/items/${project.dig}`);
    expect(read.body).toMatchObject({ properties: { status: "done" } });
    // The hosting edge alone: no completion in the upcoming event of the space.
    const edges = await harness.adminPool.query(
      "SELECT 1 FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
      [spaceId, project.dig, spaceEvent],
    );
    expect(edges.rowCount).toBe(1);
  });

  it.each([
    ["drops the completion of a space's task reopened before", "notDone", 1],
    ["keeps the completion of a space's task still done when", "done", 2],
  ])("%s the project returns", async (_label, status, edges) => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const home = await owner.world.run(() =>
      owner.world.cp.createItem({
        databaseId: owner.world.databaseId("events"),
        properties: { name: "At home", date: "2027-01-10" },
      }),
    );
    const { spaceId } = await share(owner, project.id);
    const item = `/api/spaces/${spaceId}/api/items/${project.dig}`;
    const task = `/api/spaces/${spaceId}/api/tasks/${project.dig}`;
    expect((await call(owner, "PUT", `${task}/host-events/${home.id}`)).status).toBe(200);
    expect((await call(owner, "PUT", `${task}/completed-in-event/${home.id}`, {})).status).toBe(200);
    if (status === "notDone") {
      const { version } = itemBody.parse((await call(owner, "GET", item)).body);
      expect((await call(owner, "PATCH", item, { properties: { status }, ifVersion: version })).status).toBe(200);
    }

    await runTransferStrictly(harness.runtimePool, (await endShare(harness.runtimePool, owner, project.id)).id);

    const joined = await harness.adminPool.query(
      "SELECT 1 FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
      [owner.tenantId, project.dig, home.id],
    );
    expect(joined.rowCount).toBe(edges);
    expect(await pointersOf(owner.tenantId, project.dig)).toEqual([]);
  });

  it("writes nothing for an event trashed while a space's task is closed in it", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const home = await owner.world.run(() =>
      owner.world.cp.createItem({
        databaseId: owner.world.databaseId("events"),
        properties: { name: "At home", date: "2027-01-10" },
      }),
    );
    const { spaceId } = await share(owner, project.id);
    const task = `/api/spaces/${spaceId}/api/tasks/${project.dig}`;
    expect((await call(owner, "PUT", `${task}/host-events/${home.id}`)).status).toBe(200);
    const other = await harness.adminPool.connect();
    try {
      await other.query("BEGIN");
      await other.query("UPDATE items SET deleted_at = now() WHERE id = $1", [home.id]);
      const closed = call(owner, "PUT", `${task}/completed-in-event/${home.id}`, {});
      await vi.waitFor(async () => {
        const waiting = await harness.adminPool.query("SELECT 1 FROM pg_locks WHERE NOT granted");
        expect(waiting.rowCount).toBeGreaterThan(0);
      });
      await other.query("COMMIT");

      expect(await closed).toMatchObject({ status: 404 });
    } finally {
      other.release();
    }
    const read = await call(owner, "GET", `/api/spaces/${spaceId}/api/items/${project.dig}`);
    expect(read.body).toMatchObject({ properties: { status: "notDone" } });
    expect(await pointersOf(owner.tenantId, project.dig)).toHaveLength(1);
  });

  it.each([
    ["a host event", "host-events", undefined],
    ["a completion", "completed-in-event", {}],
  ])("refuses %s between two shared projects", async (_label, route, body) => {
    const owner = await newPerson();
    const first = await newProject(owner);
    const second = await newProject(owner);
    const event = await owner.world.newLinkedItem("events", "project", second.id, {
      name: "Meet",
      date: "2027-01-10",
    });
    const { spaceId } = await share(owner, first.id);
    await share(owner, second.id);

    const answer = await call(owner, "PUT", `/api/spaces/${spaceId}/api/tasks/${first.dig}/${route}/${event}`, body);

    expect(answer).toMatchObject({ status: 409, body: { error: { code: "item_link_elsewhere" } } });
  });

  it("follows an upload that attaches to a moved item", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);
    const uploaded = await call(owner, "POST", "/api/files", "Seeds to buy", {
      "Content-Type": "text/plain",
      "X-Filename": "seeds.txt",
      "X-Attach-To-Item": project.dig,
      "X-Attach-Relation": "tasks",
    });
    expect(uploaded).toMatchObject({ status: 201, space: shared.spaceId });
  });

  it("follows an upload that attaches to an item of a project that came back", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);
    await runTransferStrictly(harness.runtimePool, (await endShare(harness.runtimePool, owner, project.id)).id);
    const uploaded = await call(owner, "POST", `/api/spaces/${shared.spaceId}/api/files`, "Seeds to sow", {
      "Content-Type": "text/plain",
      "X-Filename": "sow.txt",
      "X-Attach-To-Item": project.dig,
      "X-Attach-Relation": "tasks",
    });
    expect(uploaded).toMatchObject({ status: 201, space: "personal" });
  });

  it("answers with the item as stored when a personal value of a followed write is refused", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);

    const late = await call(owner, "PATCH", `/api/items/${project.dig}`, {
      properties: { name: "Late", manualOrder: "first" },
      ifVersion: project.versions.dig,
    });

    expect(late).toMatchObject({ status: 200, space: shared.spaceId, body: { properties: { name: "Late" } } });
  });

  it("follows a restore of a moved item that was trashed since", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await share(owner, project.id);
    const item = `/api/items/${project.dig}`;
    expect((await call(owner, "DELETE", item)).status).toBeLessThan(300);
    expect(await call(owner, "POST", "/api/trash/restore", { itemIds: [project.dig] })).toMatchObject({
      status: 200,
      space: shared.spaceId,
    });
    expect((await call(owner, "GET", `/api/spaces/${shared.spaceId}${item}`)).status).toBe(200);
  });

  it("writes and removes no pointer of an item a switched off app module hides", async () => {
    const owner = await newPerson();
    const [first, second] = [await newProject(owner), await newProject(owner)];
    const { world } = owner;
    await world.run(() => enableAppModulesForTest(harness.runtimePool, "transcripts"));
    const transcript = await world.run(() =>
      createTranscriptRecord(harness.runtimePool, world.databaseId("transcripts"), { name: "Call" }),
    );
    await share(owner, first.id);
    await share(owner, second.id);
    const relation = `/api/items/${transcript.id}/relations/project`;
    expect((await call(owner, "PUT", `${relation}/${first.id}`, {})).status).toBe(200);
    await world.run(() => setAppModulesForTest(harness.runtimePool, { transcripts: false }));
    for (const answer of [
      await call(owner, "DELETE", `${relation}/${first.id}`),
      await call(owner, "PUT", `${relation}/${second.id}`, {}),
      await call(owner, "PUT", relation, { targetItemId: second.id }),
    ]) {
      expect(answer.status).toBeGreaterThanOrEqual(400);
    }
    expect(await pointersOf(owner.tenantId, transcript.id)).toHaveLength(1);
  });

  it("says nothing of an item of an app module that is switched off", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const { world } = owner;
    await world.run(() => enableAppModulesForTest(harness.runtimePool, "transcripts"));
    const transcript = await world.run(() =>
      createTranscriptRecord(harness.runtimePool, world.databaseId("transcripts"), { name: "Call" }),
    );
    await world.link("projects", "transcripts", project.id, transcript.id);
    const shared = await share(owner, project.id);
    const item = `/api/items/${transcript.id}`;
    expect((await call(owner, "GET", item)).status).toBe(410);
    const member = { userId: owner.userId, role: "owner" as const };
    await runInSpace(shared.spaceId, member, () => setAppModulesForTest(harness.runtimePool, { transcripts: false }));
    expect((await call(owner, "GET", item)).status).toBe(404);
    const write = await call(owner, "PATCH", item, { properties: { name: "x" }, ifVersion: "1" });
    expect(write).toMatchObject({ status: 404, space: null });
  });
});
