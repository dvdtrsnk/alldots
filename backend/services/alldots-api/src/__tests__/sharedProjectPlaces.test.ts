import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CardinalityViolationError,
  createCollectionMetadataResolver,
  type DatabaseReader,
  ensureJournalPeriodDoc,
  loadFullModuleRegistry,
  PERSON_READER,
  setRelationWithClient,
  withTransaction,
} from "@alldots/data";
import {
  asEditor,
  endShare,
  shareWithEditor,
  spaceWorld,
  type SharedProject,
} from "@alldots/data/testSupport/projectReturnFixtures";
import { createFullProject } from "@alldots/data/testSupport/projectMoveFixtures";
import { runTransferStrictly } from "@alldots/data/testSupport/projectTransferFixtures";
import { movedItemsHarness, type Person } from "./movedItemsHarness.js";

const places = z.object({
  places: z.array(
    z.object({
      projectId: z.uuid(),
      spaceId: z.uuid(),
      areas: z.array(z.string()),
      parentProjectId: z.uuid().nullable(),
    }),
  ),
});
const copies = z.object({
  copies: z.array(z.object({ kind: z.string(), originalId: z.uuid(), copyId: z.uuid() })),
});
const links = z.object({
  links: z.array(
    z.object({ databaseKey: z.string().nullable(), count: z.number(), items: z.array(z.object({ id: z.uuid() })) }),
  ),
});

describe("a shared project in a person's own list", () => {
  const harness = movedItemsHarness();

  const make = async (who: Person, database: string, properties: Record<string, unknown>) =>
    (await who.world.run(() => who.world.cp.createItem({ databaseId: who.world.databaseId(database), properties }))).id;

  async function diaryDay(who: Person, day: string): Promise<string> {
    const { world } = who;
    return world.run(() =>
      withTransaction(harness.runtimePool, async (client) => (await ensureJournalPeriodDoc(client, "day", day)).itemId),
    );
  }

  async function areaOf(who: Person, label: string): Promise<string> {
    const { world } = who;
    return world.run(async () => {
      const property = await world.cp.getPropertyByKey(world.projectsDatabaseId, "tags");
      if (!property) throw new Error("Projects has no areas");
      return (await world.cp.addPropertyOption(property.id, { label })).key;
    });
  }

  /** A project with two areas, a subproject and a parent of the owner's own, shared with an editor. */
  async function shared() {
    const [owner, editor] = [await harness.newPerson(), await harness.newPerson()];
    const project = await harness.newProject(owner);
    const areas = [await areaOf(owner, "Home"), await areaOf(owner, "Hobby")];
    const parent = await make(owner, "projects", { name: "Life" });
    const child = await make(owner, "projects", { name: "Beds" });
    await owner.world.setParent(child, project.id);
    await owner.world.setParent(project.id, parent);
    await owner.world.run(() =>
      owner.world.cp.updateItem({
        databaseId: owner.world.projectsDatabaseId,
        itemId: project.id,
        propertiesPatch: { tags: areas },
      }),
    );
    const share = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, project.id, editor);
    const read = async (who: Person) =>
      places.parse((await harness.call(who, "GET", "/api/shared-projects/places")).body).places;
    return { owner, editor, project, areas, parent, child, spaceId: share.spaceId, read };
  }

  const groupCounts = async (who: Person, projectId: string, query = "") => {
    const answer = await harness.call(who, "GET", `/api/projects/${projectId}/personal-links${query}`);
    expect(answer.status).toBe(200);
    return Object.fromEntries(links.parse(answer.body).links.map((group) => [group.databaseKey, group.count]));
  };

  it("keeps the owner's areas and parent through the move and gives them back at the return", async () => {
    const { owner, editor, project, areas, parent, child, spaceId, read } = await shared();

    const own = await read(owner);
    expect(own.find((place) => place.projectId === project.id)).toEqual({
      projectId: project.id,
      spaceId,
      areas,
      parentProjectId: parent,
    });
    expect(own.find((place) => place.projectId === child)).toMatchObject({ areas: [], parentProjectId: null });
    expect(await read(editor)).toEqual([]);

    const transfer = await endShare(harness.runtimePool, owner, project.id);
    await runTransferStrictly(harness.runtimePool, transfer.id);

    const returned = await owner.world.run(() => owner.world.cp.getItem(owner.world.projectsDatabaseId, project.id));
    expect(returned?.properties.tags).toEqual(areas);
    const relation = await owner.world.run(() =>
      owner.world.cp.getPropertyByKey(owner.world.projectsDatabaseId, "subprojects"),
    );
    const { rows } = await harness.adminPool.query(
      "SELECT item_a FROM item_relations WHERE tenant_id = $1 AND item_b = $2 AND relation_definition_id IN " +
        "(SELECT id FROM relation_definitions WHERE tenant_id = $1 AND property_id_a = $3)",
      [owner.tenantId, project.id, relation?.id],
    );
    expect(rows).toEqual([{ item_a: parent }]);
    expect(await read(owner)).toEqual([]);
  });

  it("lets each member set their own place, seen by nobody else", async () => {
    const { owner, editor, project, parent, child, read } = await shared();
    const area = await areaOf(editor, "Mine");
    const mine = await make(editor, "projects", { name: "Editor's" });
    const put = (who: Person, id: string, body: Record<string, unknown>) =>
      harness.call(who, "PUT", `/api/shared-projects/${id}/place`, body);
    const before = await read(owner);

    expect((await put(editor, project.id, { areas: [area], parentProjectId: mine })).status).toBe(200);
    expect(await read(editor)).toMatchObject([{ projectId: project.id, areas: [area], parentProjectId: mine }]);
    expect(await read(owner)).toEqual(before);

    expect((await put(editor, child, { parentProjectId: mine })).status).toBe(400);
    expect((await put(editor, project.id, { parentProjectId: parent })).status).toBe(400);
    expect((await put(editor, project.id, { areas: ["nothing"] })).status).toBe(400);
    const stranger = await harness.newPerson();
    expect((await put(stranger, project.id, { areas: [] })).status).toBe(404);
    expect((await harness.call(stranger, "GET", `/api/projects/${project.id}/personal-links`)).status).toBe(404);
    expect(await read(stranger)).toEqual([]);
  });

  it("answers the owner's pairs of originals and copies, and the invited person none", async () => {
    const { owner, editor, project } = await shared();
    const read = async (who: Person) =>
      copies.parse((await harness.call(who, "GET", "/api/shared-projects/copies")).body).copies;

    const own = await read(owner);
    expect(
      own
        .filter((copy) => copy.kind === "person")
        .map((copy) => copy.originalId)
        .sort(),
    ).toEqual([project.ada, project.bob].sort());
    expect(await read(editor)).toEqual([]);
    expect(await read(await harness.newPerson())).toEqual([]);

    await owner.world.run(() => owner.world.cp.softDeleteItem(owner.world.databaseId("people"), project.ada));
    expect((await read(owner)).map((copy) => copy.originalId)).not.toContain(project.ada);

    const transfer = await endShare(harness.runtimePool, owner, project.id);
    await runTransferStrictly(harness.runtimePool, transfer.id);
    expect(await read(owner)).toEqual([]);
  });

  it("links personal records to the shared project, lists them to their author and returns them as edges", async () => {
    const { owner, editor, project } = await shared();
    const relation = (item: string, key: string, target: string) => `/api/items/${item}/relations/${key}/${target}`;
    const entry = await diaryDay(owner, "2027-01-04");
    const record = await make(owner, "healthRecords", { name: "Checkup" });
    const task = await make(owner, "tasks", { name: "Mine" });

    expect((await harness.call(owner, "PUT", relation(entry, "project", project.id), {})).status).toBe(200);
    expect((await harness.call(owner, "PUT", relation(record, "tasks", project.dig), {})).status).toBe(200);
    expect(
      (await harness.call(owner, "PUT", `/api/items/${task}/relations/project`, { targetItemId: project.id })).status,
    ).toBe(200);

    expect(await groupCounts(owner, project.id)).toMatchObject({ journal: 1, healthRecords: 1, tasks: 1 });
    expect(await groupCounts(editor, project.id)).toEqual({});

    const editorEntry = await diaryDay(editor, "2027-01-05");
    expect((await harness.call(editor, "PUT", relation(editorEntry, "project", project.id), {})).status).toBe(200);
    expect(await groupCounts(editor, project.id)).toEqual({ journal: 1 });
    expect(await groupCounts(owner, project.id)).toMatchObject({ journal: 1 });

    const stranger = await harness.newPerson();
    const strangerEntry = await diaryDay(stranger, "2027-01-06");
    // A project the stranger has no part in is refused exactly like one that does not exist.
    const refusal = async (target: string) => {
      const answer = await harness.call(stranger, "PUT", relation(strangerEntry, "project", target), {});
      return { status: answer.status, body: JSON.stringify(answer.body).replaceAll(target, "<target>") };
    };
    const refused = await refusal(project.id);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused).toEqual(await refusal(randomUUID()));

    expect((await harness.call(owner, "DELETE", relation(record, "tasks", project.dig))).status).toBe(200);
    expect(
      (await harness.call(owner, "PUT", `/api/items/${task}/relations/project`, { targetItemId: null })).status,
    ).toBe(200);
    expect(await groupCounts(owner, project.id)).toEqual({ journal: 1 });

    const transfer = await endShare(harness.runtimePool, owner, project.id);
    await runTransferStrictly(harness.runtimePool, transfer.id);
    const { rows } = await harness.adminPool.query(
      "SELECT 1 FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
      [owner.tenantId, entry, project.id],
    );
    expect(rows).toHaveLength(1);
  });

  it("gives a whole project its places, links and copies, and its areas back at the return", async () => {
    const [owner, editor] = [await harness.newPerson(), await harness.newPerson()];
    const full = await createFullProject(harness.runtimePool, owner.world);
    const { root, sub, deep, parent } = full.projects;
    const { cp, projectsDatabaseId: projects } = owner.world;
    const areas = [await areaOf(owner, "Home"), await areaOf(owner, "Hobby"), await areaOf(owner, "Work")];
    const setAreas = (itemId: string, tags: string[]) =>
      owner.world.run(() => cp.updateItem({ databaseId: projects, itemId, propertiesPatch: { tags } }));
    await setAreas(root, areas.slice(0, 2));
    await setAreas(sub, areas.slice(2));
    await owner.world.link("journal", "project", await diaryDay(owner, "2027-02-01"), sub);
    const file = await make(owner, "files", { name: "Plan" });
    await owner.world.link("tasks", "files", full.tasks.task, file);
    await owner.world.link("tasks", "files", full.tasks.foreignTask, file);

    const shared: SharedProject = {
      ...(await shareWithEditor(harness.adminPool, harness.runtimePool, owner, root, editor)),
      editor,
    };
    const own = places.parse((await harness.call(owner, "GET", "/api/shared-projects/places")).body).places;
    expect(own).toEqual(
      expect.arrayContaining([
        { projectId: root, spaceId: shared.spaceId, areas: areas.slice(0, 2), parentProjectId: parent },
        { projectId: sub, spaceId: shared.spaceId, areas: areas.slice(2), parentProjectId: null },
        { projectId: deep, spaceId: shared.spaceId, areas: [], parentProjectId: null },
      ]),
    );

    const answer = await harness.call(owner, "GET", "/api/shared-projects/copies");
    expect(new Set(copies.parse(answer.body).copies.map((copy) => copy.kind))).toEqual(
      new Set(["person", "company", "file"]),
    );

    const counts = await groupCounts(owner, root, "?subprojects=true");
    expect(counts).toMatchObject({ journal: 2, healthRecords: 1 });
    expect(Object.keys(counts)).not.toContain("threads");
    expect(Object.keys(counts)).not.toContain("emails");
    expect(await groupCounts(owner, root)).toMatchObject({ journal: 1 });
    expect(await groupCounts(editor, root, "?subprojects=true")).toEqual({});
    const entry = await diaryDay(editor, "2027-02-02");
    expect((await harness.call(editor, "PUT", `/api/items/${entry}/relations/project/${root}`, {})).status).toBe(200);
    expect(await groupCounts(editor, root, "?subprojects=true")).toEqual({ journal: 1 });

    const space = await spaceWorld(harness.runtimePool, shared);
    const made = await asEditor(shared, async () => {
      const databaseId = space.databaseId("projects");
      const project = await space.cp.createItem({ databaseId, properties: { name: "Made meanwhile" } });
      const relation = await space.cp.getPropertyByKey(databaseId, "subprojects");
      if (!relation) throw new Error("Projects has no subprojects");
      await space.cp.createRelation({ relationPropertyId: relation.id, callerItemId: sub, targetItemId: project.id });
      return project.id;
    });
    const transfer = await endShare(harness.runtimePool, owner, root);
    await runTransferStrictly(harness.runtimePool, transfer.id);

    const tagsOf = async (itemId: string) =>
      (await owner.world.run(() => cp.getItem(projects, itemId)))?.properties.tags ?? [];
    expect(await tagsOf(root)).toEqual(areas.slice(0, 2));
    expect(await tagsOf(sub)).toEqual(areas.slice(2));
    expect(await tagsOf(deep)).toEqual([]);
    expect(await tagsOf(made)).toEqual(areas.slice(2));
  });

  it("holds one value over pointers, and keeps them from agents and external clients", async () => {
    const { owner, project, child } = await shared();
    const { world } = owner;
    const task = await make(owner, "tasks", { name: "Mine" });
    const tasks = world.databaseId("tasks");

    const statuses = await Promise.all(
      [project.id, child].map(
        async (target) =>
          (await harness.call(owner, "PUT", `/api/items/${task}/relations/project/${target}`, {})).status,
      ),
    );
    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    const { rows } = await harness.adminPool.query<{ target: string }>(
      "SELECT item_a AS target FROM personal_space_links WHERE tenant_id = $1 AND item_b = $2",
      [owner.tenantId, task],
    );
    expect(rows).toHaveLength(1);

    const relation = await world.run(() => world.cp.getPropertyByKey(tasks, "project"));
    if (!relation) throw new Error("Tasks has no project");
    const cleared = world.run(() =>
      withTransaction(harness.runtimePool, (client) =>
        setRelationWithClient(
          client,
          { relationPropertyId: relation.id, callerItemId: task, targetItemId: null },
          world.agentWriter(child),
        ),
      ),
    );
    await expect(cleared).rejects.toThrow(CardinalityViolationError);

    const resolver = await createCollectionMetadataResolver(await loadFullModuleRegistry());
    const seenBy = (reader: DatabaseReader) =>
      world.run(() => world.cp.getItem(tasks, task, { relations: { project: [] }, resolver }, reader));
    expect(await seenBy(PERSON_READER)).toMatchObject({
      relations: { project: [{ id: rows[0]?.target, spaceId: expect.any(String) }] },
    });
    expect(await seenBy({ externalClient: true })).toMatchObject({ relations: { project: [] } });
  });
});
