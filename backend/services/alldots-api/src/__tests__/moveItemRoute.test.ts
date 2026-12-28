// `POST /api/items/:id/move-to-project` through the real dispatcher: the shapes of its answers, and what a device that
// still knows the old address is told. The job of a transfer is run by hand.
import { describe, expect, it } from "vitest";
import { shareWithEditor } from "@alldots/data/testSupport/projectReturnFixtures";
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
