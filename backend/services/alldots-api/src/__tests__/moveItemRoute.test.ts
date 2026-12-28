// `POST /api/items/:id/move-to-project` through the real dispatcher: the shapes of its answers, and what a device that
// still knows the old address is told. The job of a transfer is run by hand.
import { describe, expect, it } from "vitest";
import { endShare, shareWithEditor } from "@alldots/data/testSupport/projectReturnFixtures";
import { runTransferStrictly } from "@alldots/data/testSupport/projectTransferFixtures";
import { itemBody, movedItemsHarness, type Person } from "./movedItemsHarness.js";

describe("the move of an item to a project", () => {
  const harness = movedItemsHarness();
  const { newPerson, call } = harness;

  const task = async (owner: Person, name: string): Promise<string> => {
    const { world } = owner;
    return (await world.run(() => world.cp.createItem({ databaseId: world.databaseId("tasks"), properties: { name } })))
      .id;
  };

  async function shared() {
    const owner = await newPerson();
    const root = await owner.world.newProject({ name: "Garden" });
    const editor = await newPerson();
    const { spaceId } = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, root, editor);
    return { owner, editor, root, spaceId };
  }

  const path = (itemId: string, spaceId?: string) =>
    `${spaceId === undefined ? "" : `/api/spaces/${spaceId}`}/api/items/${itemId}/move-to-project`;

  it("answers a dry run, a move done at once with the space's header and a later write to the old address", async () => {
    const { editor, root, spaceId } = await shared();
    const id = await task(editor, "Sow");

    const preview = await call(editor, "POST", path(id), { projectId: root, dryRun: true });
    expect(preview).toMatchObject({
      status: 200,
      space: null,
      body: { preview: { changesAudience: true, contents: { shared: { tasks: 1 } } } },
    });

    const moved = await call(editor, "POST", path(id), { projectId: root });
    expect(moved).toMatchObject({ status: 200, space: spaceId, body: { item: { id, properties: { name: "Sow" } } } });

    // A device that was offline changes the task at the version it read, at the address it knows.
    const { version } = itemBody.parse((moved.body as { item: unknown }).item);
    const changed = await call(editor, "PATCH", `/api/items/${id}`, {
      properties: { name: "Sow early" },
      ifVersion: version,
    });
    expect(changed).toMatchObject({ status: 200, space: spaceId, body: { properties: { name: "Sow early" } } });
  });

  it("answers 202 for an item that has to be prepared, which stays until then", async () => {
    const { editor, root, spaceId } = await shared();
    const id = await task(editor, "Prune");
    const text = { placement: "end", markdown: "Before winter" };
    expect((await call(editor, "POST", `/api/items/${id}/page/insert`, text)).status).toBe(200);
    const before = itemBody.parse((await call(editor, "GET", `/api/items/${id}`)).body);

    const started = await call(editor, "POST", path(id), { projectId: root });
    expect(started).toMatchObject({ status: 202, body: { transfer: { state: "preparing" } } });
    expect((await call(editor, "GET", `/api/items/${id}`)).status).toBe(200);

    const { rows } = await harness.adminPool.query<{ id: string }>(
      "SELECT id FROM project_transfers WHERE project_item_id = $1",
      [id],
    );
    await runTransferStrictly(harness.runtimePool, rows[0]!.id);

    expect(await call(editor, "GET", `/api/items/${id}`)).toMatchObject({
      status: 410,
      body: { error: { code: "item_moved", details: { spaceId } } },
    });
    const changed = await call(editor, "PATCH", `/api/items/${id}`, {
      properties: { name: "Prune late" },
      ifVersion: before.version,
    });
    expect(changed.space).toBe(spaceId);
  });

  it("changes the project within a space, and lets only the owner move an item out of it", async () => {
    const { owner, editor, root, spaceId } = await shared();
    const id = await task(editor, "Rake");
    expect((await call(editor, "POST", path(id), { projectId: root })).status).toBe(200);

    const within = await call(editor, "POST", path(id, spaceId), { projectId: root });
    expect(within).toMatchObject({ status: 200, space: null, body: { item: { id } } });
    expect(await call(editor, "POST", path(id, spaceId), { projectId: null })).toMatchObject({
      status: 403,
      body: { error: { code: "space_owner_required" } },
    });
    expect(await call(owner, "POST", path(id, spaceId), { projectId: null, dryRun: true })).toMatchObject({
      status: 200,
      body: { preview: { changesAudience: true, contents: { shared: { tasks: 1 } } } },
    });
    const { version } = itemBody.parse((await call(owner, "GET", `/api/spaces/${spaceId}/api/items/${id}`)).body);

    const moved = await call(owner, "POST", path(id, spaceId), { projectId: null });
    expect(moved).toMatchObject({
      status: 200,
      space: "personal",
      body: { item: { id, properties: { name: "Rake" } } },
    });

    // A change made offline before the move, sent to the address the device knows.
    const rename = (ifVersion: string) =>
      call(owner, "PATCH", `/api/spaces/${spaceId}/api/items/${id}`, {
        properties: { name: "Rake the leaves" },
        ifVersion,
      });
    // Leaving the project is a change of the item, so the device is shown it and writes again, as for any other.
    const stale = await rename(version);
    expect(stale).toMatchObject({ status: 409, space: "personal", body: { error: { code: "version_conflict" } } });
    const changed = await rename(itemBody.parse((moved.body as { item: unknown }).item).version);
    expect(changed).toMatchObject({
      status: 200,
      space: "personal",
      body: { properties: { name: "Rake the leaves" } },
    });
  });

  it("moves between two shared projects, and a late write and a repeated create find the item in the second", async () => {
    const { owner, root, spaceId } = await shared();
    const orchard = await owner.world.newProject({ name: "Orchard" });
    const second = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, orchard, await newPerson());
    const { world } = owner;
    const databaseId = world.databaseId("tasks");
    const create = () =>
      call(
        owner,
        "POST",
        `/api/databases/${databaseId}/items`,
        { properties: { name: "Graft" } },
        {
          "Idempotency-Key": "graft",
        },
      );
    const { id } = itemBody.parse((await create()).body);
    expect((await call(owner, "POST", path(id), { projectId: root })).status).toBe(200);
    const before = itemBody.parse((await call(owner, "GET", `/api/spaces/${spaceId}/api/items/${id}`)).body);

    expect(await call(owner, "POST", path(id, spaceId), { projectId: orchard, dryRun: true })).toMatchObject({
      status: 200,
      body: { preview: { changesAudience: true, contents: { shared: { tasks: 1 } } } },
    });
    const moved = await call(owner, "POST", path(id, spaceId), { projectId: orchard });
    expect(moved).toMatchObject({ status: 200, space: second.spaceId, body: { item: { id } } });

    expect(await create()).toMatchObject({ space: second.spaceId, body: { id } });
    const rename = (ifVersion: string) =>
      call(owner, "PATCH", `/api/spaces/${spaceId}/api/items/${id}`, { properties: { name: "Graft late" }, ifVersion });
    const stale = await rename(before.version);
    expect(stale).toMatchObject({ status: 409, space: second.spaceId, body: { error: { code: "version_conflict" } } });
    const changed = await rename(itemBody.parse((moved.body as { item: unknown }).item).version);
    expect(changed).toMatchObject({ status: 200, space: second.spaceId, body: { properties: { name: "Graft late" } } });
  });

  it("says a person and an option of a late change in the second project, also after the first has ended", async () => {
    const owner = await newPerson();
    const { world } = owner;
    const root = await world.newProject({ name: "Garden" });
    const orchard = await world.newProject({ name: "Orchard" });
    const person = await world.run(async () => {
      const properties = { name: "Petra" };
      return (await world.cp.createItem({ databaseId: world.databaseId("people"), properties })).id;
    });
    await world.link("projects", "people", root, person);
    await world.link("projects", "people", orchard, person);
    const option = await world.run(async () => {
      const ofTasks = await world.cp.listProperties(world.databaseId("tasks"));
      const property = ofTasks.find((candidate) => candidate.key === "status");
      if (!property) throw new Error("A task has no status");
      return (await world.cp.addPropertyOption(property.id, { label: "Urgent" })).key;
    });
    const first = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, root, await newPerson());
    const second = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, orchard, await newPerson());
    const id = await task(owner, "Call");
    await world.run(() =>
      world.cp.updateItem({ databaseId: world.databaseId("tasks"), itemId: id, propertiesPatch: { status: option } }),
    );
    expect((await call(owner, "POST", path(id), { projectId: root })).status).toBe(200);
    expect((await call(owner, "POST", path(id, first.spaceId), { projectId: orchard })).status).toBe(200);
    const copyIn = async (spaceId: string) => {
      const { rows } = await harness.adminPool.query<{ copy_id: string }>(
        "SELECT copy_id FROM project_transfer_copies WHERE space_tenant_id = $1 AND original_id = $2",
        [spaceId, person],
      );
      return rows[0]!.copy_id;
    };
    const [old, there] = [await copyIn(first.spaceId), await copyIn(second.spaceId)];
    const link = () => call(owner, "PUT", `/api/spaces/${first.spaceId}/api/items/${id}/relations/people/${old}`, {});
    const linked = async () =>
      (
        await harness.adminPool.query(
          "SELECT 1 FROM item_relations WHERE tenant_id = $1 AND (item_a, item_b) IN (($2, $3), ($3, $2))",
          [second.spaceId, id, there],
        )
      ).rowCount;

    // A status is written over the version the device saw, which is that of the second project.
    const tag = async () => {
      const { version } = itemBody.parse(
        (await call(owner, "GET", `/api/spaces/${second.spaceId}/api/items/${id}`)).body,
      );
      const write = { properties: { status: option }, ifVersion: version };
      return call(owner, "PATCH", `/api/spaces/${first.spaceId}/api/items/${id}`, write);
    };

    expect(await link()).toMatchObject({ status: 200, space: second.spaceId });
    expect(await linked()).toBe(1);
    expect(await tag()).toMatchObject({ status: 200, space: second.spaceId, body: { properties: { status: option } } });

    const end = await endShare(harness.runtimePool, owner, root);
    await runTransferStrictly(harness.runtimePool, end.id);
    expect(await link()).toMatchObject({ status: 200, space: second.spaceId });
    expect(await linked()).toBe(1);
    expect(await tag()).toMatchObject({ status: 200, space: second.spaceId, body: { properties: { status: option } } });
  });

  it.each([
    ["no project at all", {}],
    ["a project that is no id", { projectId: "garden" }],
    ["a dry run that is no boolean", { projectId: null, dryRun: "yes" }],
    ["a field it does not know", { projectId: null, keep: true }],
  ])("refuses a body with %s", async (_what, body) => {
    const owner = await newPerson();
    const id = await task(owner, "Mow");

    expect(await call(owner, "POST", path(id), body)).toMatchObject({
      status: 400,
      body: { error: { code: "validation_failed" } },
    });
  });
});
