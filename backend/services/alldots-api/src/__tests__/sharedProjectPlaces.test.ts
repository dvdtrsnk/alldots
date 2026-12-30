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
  purgeSpace,
  purgeSpaceTrash,
  runQueuedSharedProjectJobs,
  shareWithEditor,
  spaceWorld,
  writeDiaryLinks,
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
  copies: z.array(
    z.object({
      spaceId: z.uuid(),
      kind: z.string(),
      originalId: z.uuid(),
      copyId: z.uuid(),
      projects: z.array(z.object({ id: z.uuid(), name: z.string(), color: z.string().nullable() })),
    }),
  ),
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
  async function shared(fill?: (owner: Person, projectId: string) => Promise<void>) {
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
    await fill?.(owner, project.id);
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
    expect(await keptParents(owner, project.id)).toEqual({ pointers: [parent], column: null });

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

  it.each([
    ["another project", true],
    ["none", false],
  ])("returns the shared project below the parent the owner set meanwhile: %s", async (_label, moved) => {
    const { owner, project } = await shared();
    const other = moved ? await make(owner, "projects", { name: "Elsewhere" }) : null;
    const put = await harness.call(owner, "PUT", `/api/shared-projects/${project.id}/place`, {
      parentProjectId: other,
    });
    expect(put.status).toBe(200);

    const transfer = await endShare(harness.runtimePool, owner, project.id);
    await runTransferStrictly(harness.runtimePool, transfer.id);

    const { rows } = await harness.adminPool.query<{ item_a: string }>(
      `SELECT edge.item_a FROM item_relations edge
         JOIN relation_definitions rd ON rd.tenant_id = edge.tenant_id AND rd.id = edge.relation_definition_id
         JOIN properties p ON p.tenant_id = rd.tenant_id AND p.id = rd.property_id_a AND p.key = 'subprojects'
        WHERE edge.tenant_id = $1 AND edge.item_b = $2`,
      [owner.tenantId, project.id],
    );
    expect(rows).toEqual(other === null ? [] : [{ item_a: other }]);
  });

  it("takes a parent unlinked by the relation route out of the place and the return", async () => {
    const { owner, project, parent, read } = await shared();
    const unlinked = await harness.call(owner, "DELETE", `/api/items/${parent}/relations/subprojects/${project.id}`);
    expect(unlinked.status).toBe(200);
    const root = (await read(owner)).find((place) => place.projectId === project.id);
    expect(root?.parentProjectId).toBeNull();

    const transfer = await endShare(harness.runtimePool, owner, project.id);
    await runTransferStrictly(harness.runtimePool, transfer.id);

    const { rowCount } = await harness.adminPool.query(
      "SELECT 1 FROM item_relations WHERE tenant_id = $1 AND item_a = $2 AND item_b = $3",
      [owner.tenantId, parent, project.id],
    );
    expect(rowCount).toBe(0);
  });

  /** Where the person's parent of the shared project is kept. */
  async function keptParents(who: Person, projectId: string) {
    const pointers = await harness.adminPool.query<{ item_a: string }>(
      `SELECT item_a FROM personal_space_links
        WHERE tenant_id = $1 AND item_b = $2 AND database_key = 'projects' AND relation_key = 'subprojects'`,
      [who.tenantId, projectId],
    );
    const row = await harness.adminPool.query<{ parent_project_id: string | null }>(
      "SELECT parent_project_id FROM shared_project_places WHERE tenant_id = $1 AND project_item_id = $2",
      [who.tenantId, projectId],
    );
    return { pointers: pointers.rows.map((each) => each.item_a), column: row.rows[0]?.parent_project_id ?? null };
  }

  /** `shared`, with an area and two projects of the editor's own, and a parent the owner holds. */
  async function placedByEditor() {
    const world = await shared();
    const { editor, project, read } = world;
    const area = await areaOf(editor, "Mine");
    const first = await make(editor, "projects", { name: "First" });
    const second = await make(editor, "projects", { name: "Second" });
    const put = async (body: Record<string, unknown>, who: Person = editor) => {
      const answer = await harness.call(who, "PUT", `/api/shared-projects/${project.id}/place`, body);
      expect(answer.status).toBe(200);
    };
    const rootOf = async (who: Person) => (await read(who)).find((place) => place.projectId === project.id);
    const handover = async (from: Person, to: Person) => {
      const answer = await harness.call(from, "POST", `/api/spaces/${world.spaceId}/ownership`, { userId: to.userId });
      expect(answer.status).toBe(200);
    };
    // The shared project holds one parent, so from its side the link is the value of its `parent`.
    const link = async (method: "PUT" | "DELETE", from: "parent" | "child") => {
      const toChild = `/api/items/${second}/relations/subprojects/${project.id}`;
      const toParent = `/api/items/${project.id}/relations/parent`;
      const answer =
        from === "parent"
          ? await harness.call(editor, method, toChild, method === "PUT" ? {} : undefined)
          : method === "PUT"
            ? await harness.call(editor, method, toParent, { targetItemId: second })
            : await harness.call(editor, method, `${toParent}/${second}`);
      expect(answer.status).toBe(200);
    };
    return { ...world, area, first, second, put, rootOf, handover, link };
  }

  const otherMember = async (who: Person, projectId: string, read: (who: Person) => Promise<unknown>) => ({
    places: await read(who),
    kept: await keptParents(who, projectId),
  });

  it.each([
    ["from the parent's side", "parent", "never"],
    ["from the shared project's side, open to the owner alone", "child", "before the link"],
    ["by a member who became the owner before the link", "parent", "before the link"],
    ["by a member who became the owner after the unlink", "parent", "after the unlink"],
  ] as const)("shows no earlier parent of a place after a link and an unlink %s", async (_label, from, handed) => {
    const { owner, editor, project, read, area, first, second, put, rootOf, handover, link } = await placedByEditor();
    await put({ areas: [area], parentProjectId: first });
    if (handed === "before the link") await handover(owner, editor);
    const others = await otherMember(owner, project.id, read);

    await link("PUT", from);
    expect(await rootOf(editor)).toMatchObject({ areas: [area], parentProjectId: second });
    expect(await keptParents(editor, project.id)).toEqual({ pointers: [second], column: null });
    await link("DELETE", from);
    expect(await rootOf(editor)).toMatchObject({ areas: [area], parentProjectId: null });
    expect(await otherMember(owner, project.id, read)).toEqual(others);

    if (handed === "never") return;
    if (handed === "after the unlink") await handover(owner, editor);
    const transfer = await endShare(harness.runtimePool, editor, project.id);
    await runTransferStrictly(harness.runtimePool, transfer.id);
    expect(await parentsOf(editor, project.id)).toEqual([]);
  });

  it.each([
    ["after unlinking it", false],
    ["after writing the areas alone and unlinking it", true],
  ])("shows the owner who shared the project no parent once they handed it over %s", async (_label, areasAlone) => {
    const { owner, editor, project, parent, areas, read, first, put, rootOf, handover } = await placedByEditor();
    await put({ parentProjectId: first });
    const others = await otherMember(editor, project.id, read);
    expect(await rootOf(owner)).toMatchObject({ parentProjectId: parent });

    if (areasAlone) await put({ areas }, owner);
    const unlinked = await harness.call(owner, "DELETE", `/api/items/${parent}/relations/subprojects/${project.id}`);
    expect(unlinked.status).toBe(200);
    await handover(owner, editor);

    expect(await rootOf(owner)).toMatchObject({ areas, parentProjectId: null });
    expect(await otherMember(editor, project.id, read)).toEqual(others);
  });

  it.each(["place", "link"] as const)(
    "keeps a member's parent set by a %s when areas alone are written",
    async (by) => {
      const { owner, editor, project, read, area, second, put, rootOf, link } = await placedByEditor();
      const others = await otherMember(owner, project.id, read);
      if (by === "place") await put({ parentProjectId: second });
      else await link("PUT", "parent");
      const kept = await keptParents(editor, project.id);

      await put({ areas: [area] });

      expect(await rootOf(editor)).toMatchObject({ areas: [area], parentProjectId: second });
      expect(await keptParents(editor, project.id)).toEqual(kept);
      expect(await otherMember(owner, project.id, read)).toEqual(others);
    },
  );

  /** Runs `second` while `first` is inside its transaction, held there after the statement the trigger names. */
  async function atOnce(after: "DELETE" | "INSERT", first: () => Promise<void>, second: () => Promise<void>) {
    await harness.adminPool.query(
      "CREATE FUNCTION pause_write() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN PERFORM pg_sleep(1); RETURN NULL; END'",
    );
    try {
      // `after` is one of two literals; a trigger's event takes no bind parameter.
      await harness.adminPool.query(
        `CREATE TRIGGER zz_pause AFTER ${after} ON personal_space_links EXECUTE FUNCTION pause_write()`,
      );
      const running = first();
      await expect
        .poll(async () => {
          const { rowCount } = await harness.adminPool.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'PgSleep'",
          );
          return rowCount;
        })
        .toBe(1);
      await Promise.all([running, second()]);
    } finally {
      await harness.adminPool.query("DROP FUNCTION pause_write() CASCADE");
    }
  }

  it.each(["place", "link"] as const)("leaves one parent when a place and a link meet, the %s first", async (ahead) => {
    const { owner, editor, project, read, first, second, put, rootOf, link } = await placedByEditor();
    const others = await otherMember(owner, project.id, read);
    const place = () => put({ parentProjectId: first });
    const relate = () => link("PUT", "parent");

    // A member's place deletes their pointers, a link inserts one.
    if (ahead === "place") await atOnce("DELETE", place, relate);
    else await atOnce("INSERT", relate, place);

    const kept = await keptParents(editor, project.id);
    expect(kept).toEqual(ahead === "place" ? { pointers: [second], column: null } : { pointers: [], column: first });
    expect((await rootOf(editor))?.parentProjectId).toBe(ahead === "place" ? second : first);
    expect(await otherMember(owner, project.id, read)).toEqual(others);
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

  const targetsOf = async (who: Person, item: string) => {
    const resolver = await createCollectionMetadataResolver(await loadFullModuleRegistry());
    const found = await who.world.run(() =>
      who.world.cp.getItem(
        who.world.databaseId("tasks"),
        item,
        { relations: { project: [] }, resolver },
        PERSON_READER,
      ),
    );
    return found;
  };
  const holds = (target: string) => ({ relations: { project: [{ id: target }] } });
  const setProject = (who: Person, item: string, body: Record<string, unknown>) =>
    harness.call(who, "PUT", `/api/items/${item}/relations/project`, body);

  /** Runs `work` while every insert into the table fails. */
  async function whileInsertsFail(table: "item_relations" | "personal_space_links", work: () => Promise<void>) {
    await harness.adminPool.query(
      "CREATE FUNCTION fail_insert() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''injected''; END'",
    );
    try {
      await harness.adminPool.query(
        table === "item_relations"
          ? "CREATE TRIGGER zz_fail_insert BEFORE INSERT ON item_relations FOR EACH ROW EXECUTE FUNCTION fail_insert()"
          : "CREATE TRIGGER zz_fail_insert BEFORE INSERT ON personal_space_links FOR EACH ROW EXECUTE FUNCTION fail_insert()",
      );
      await work();
    } finally {
      await harness.adminPool.query("DROP FUNCTION fail_insert() CASCADE");
    }
  }

  it("moves a single value between an own and a shared project in one write", async () => {
    const { owner, project } = await shared();
    const task = await make(owner, "tasks", { name: "Mine" });
    const own = await make(owner, "projects", { name: "Own" });
    const set = async (target: string) => (await setProject(owner, task, { targetItemId: target })).status;

    expect(await set(own)).toBe(200);
    const unmet = { targetItemId: project.id, expectedTargetItemId: task };
    expect((await setProject(owner, task, unmet)).status).toBe(409);
    expect(await targetsOf(owner, task)).toMatchObject(holds(own));
    await whileInsertsFail("personal_space_links", async () => {
      expect(await set(project.id)).toBe(500);
    });
    expect(await targetsOf(owner, task)).toMatchObject(holds(own));
    expect(await set(project.id)).toBe(200);
    expect(await targetsOf(owner, task)).toMatchObject(holds(project.id));

    await whileInsertsFail("item_relations", async () => {
      expect(await set(own)).toBe(500);
    });
    expect(await targetsOf(owner, task)).toMatchObject(holds(project.id));
    const stale = await setProject(owner, task, { targetItemId: own, expectedTargetItemId: null });
    expect(stale.status).toBe(409);
    expect(await targetsOf(owner, task)).toMatchObject(holds(project.id));
    expect(await set(own)).toBe(200);
    expect(await targetsOf(owner, task)).toMatchObject(holds(own));

    const record = await make(owner, "healthRecords", { name: "Checkup" });
    const many = await harness.call(owner, "PUT", `/api/items/${record}/relations/projects`, {
      targetItemId: project.id,
    });
    expect(many.status).toBe(400);
  });

  it("does not let the value of a lost membership hold a single-valued relation", async () => {
    const { owner, editor, project, spaceId } = await shared();
    const task = await make(editor, "tasks", { name: "Theirs" });
    const own = await make(editor, "projects", { name: "Own" });
    expect((await setProject(editor, task, { targetItemId: project.id })).status).toBe(200);
    const removal = `/api/spaces/${spaceId}/members/${editor.userId}/remove`;
    expect((await harness.call(owner, "POST", removal)).status).toBe(200);

    expect((await harness.call(editor, "PUT", `/api/items/${task}/relations/project/${own}`, {})).status).toBe(200);
    const { rows } = await harness.adminPool.query(
      "SELECT 1 FROM personal_space_links WHERE tenant_id = $1 AND item_b = $2",
      [editor.tenantId, task],
    );
    expect(rows).toEqual([]);
    expect(await targetsOf(editor, task)).toMatchObject(holds(own));
  });

  const runJobs = (who: Person) => runQueuedSharedProjectJobs(harness.adminPool, harness.runtimePool, who.tenantId);
  const rowsOf = async (who: Person) => {
    const { rows } = await harness.adminPool.query<{ project: string; areas: string[] }>(
      "SELECT project_item_id AS project, areas FROM shared_project_places WHERE tenant_id = $1",
      [who.tenantId],
    );
    return rows;
  };

  it("takes a member's places away with a purged project and with the membership", async () => {
    const { owner, editor, project, child, spaceId } = await shared();
    for (const id of [project.id, child]) {
      const put = await harness.call(editor, "PUT", `/api/shared-projects/${id}/place`, { areas: [] });
      expect(put.status).toBe(200);
    }
    const share = { spaceId, editor };
    const space = await spaceWorld(harness.runtimePool, share);
    await asEditor(share, () => space.cp.softDeleteItem(space.databaseId("projects"), child));
    await purgeSpaceTrash(harness.runtimePool, spaceId);
    await runJobs(editor);
    expect((await rowsOf(editor)).map((row) => row.project)).toEqual([project.id]);

    const removal = `/api/spaces/${spaceId}/members/${editor.userId}/remove`;
    expect((await harness.call(owner, "POST", removal)).status).toBe(200);
    await runJobs(editor);
    expect(await rowsOf(editor)).toEqual([]);
    expect(await rowsOf(owner)).not.toEqual([]);
  });

  it("takes a removed area out of the places", async () => {
    const { owner, project, areas } = await shared();
    const { world } = owner;
    const property = await world.run(() => world.cp.getPropertyByKey(world.projectsDatabaseId, "tags"));
    const [removed, kept] = areas;
    if (!property || !removed) throw new Error("Projects has no areas");

    await world.run(() => world.cp.removePropertyOption(property.id, removed));

    expect((await rowsOf(owner)).find((row) => row.project === project.id)?.areas).toEqual([kept]);
  });

  it("keeps diary links to events of a shared project as rows, which no route of the person writes", async () => {
    const { owner, editor, spaceId } = await shared();
    const share = { spaceId, editor };
    const space = await spaceWorld(harness.runtimePool, share);
    const event = await asEditor(share, () =>
      space.cp.createItem({
        databaseId: space.databaseId("events"),
        properties: { name: "Standup", date: "2027-02-01" },
      }),
    );
    const pointersOf = async (who: Person, entry: string) => {
      const { rows } = await harness.adminPool.query<{ target: string }>(
        `SELECT CASE WHEN item_a = $2 THEN item_b ELSE item_a END AS target FROM personal_space_links
          WHERE tenant_id = $1 AND (item_a = $2 OR item_b = $2)`,
        [who.tenantId, entry],
      );
      return rows.map((row) => row.target);
    };
    const link = async (who: Person, entry: string, ids: string[]) => {
      await who.world.run(() => writeDiaryLinks(harness.runtimePool, entry, ids));
      await runJobs(who);
    };

    const entry = await diaryDay(owner, "2027-01-07");
    await link(owner, entry, [event.id]);
    expect(await pointersOf(owner, entry)).toEqual([event.id]);
    for (const method of ["PUT", "DELETE"]) {
      const refused = await harness.call(owner, method, `/api/items/${entry}/relations/events/${event.id}`, {});
      expect(refused.status).toBe(403);
    }
    expect(await pointersOf(owner, entry)).toEqual([event.id]);
    await link(owner, entry, []);
    expect(await pointersOf(owner, entry)).toEqual([]);

    const stranger = await harness.newPerson();
    const strangerEntry = await diaryDay(stranger, "2027-01-08");
    await link(stranger, strangerEntry, [event.id]);
    expect(await pointersOf(stranger, strangerEntry)).toEqual([]);
  });

  it("makes no item when one of its links into a shared project cannot be held", async () => {
    const { owner, project, child } = await shared();
    const tasks = owner.world.databaseId("tasks");
    const count = async () => {
      const { rows } = await harness.adminPool.query("SELECT 1 FROM items WHERE database_id = $1", [tasks]);
      return rows.length;
    };
    const before = await count();

    const answer = await harness.call(owner, "POST", `/api/databases/${tasks}/items`, {
      properties: { name: "Two homes" },
      relations: [{ propertyKey: "project", targetItemIds: [project.id, child] }],
    });

    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(await count()).toBe(before);
  });

  it("takes the places of a purged space away", async () => {
    const { editor, project, spaceId } = await shared();
    const put = await harness.call(editor, "PUT", `/api/shared-projects/${project.id}/place`, { areas: [] });
    expect(put.status).toBe(200);

    await purgeSpace(harness.runtimePool, spaceId);
    await runJobs(editor);

    expect(await rowsOf(editor)).toEqual([]);
  });

  it("refuses a trashed parent, one below the shared project and a thread's project", async () => {
    const { owner, project } = await shared();
    const gone = await make(owner, "projects", { name: "Gone" });
    const below = await make(owner, "projects", { name: "Below" });
    await owner.world.run(() => owner.world.cp.softDeleteItem(owner.world.projectsDatabaseId, gone));
    const linkedBelow = await harness.call(owner, "PUT", `/api/items/${project.id}/relations/subprojects/${below}`, {});
    expect(linkedBelow.status).toBe(200);

    for (const parentProjectId of [gone, below]) {
      const put = await harness.call(owner, "PUT", `/api/shared-projects/${project.id}/place`, { parentProjectId });
      expect(put.status).toBe(400);
    }

    const thread = await make(owner, "threads", {});
    const linked = await harness.call(owner, "PUT", `/api/items/${thread}/relations/project/${project.id}`, {});
    expect(linked).toMatchObject({ status: 409, body: { error: { code: "item_link_elsewhere" } } });
  });

  it("names the files of a shown record to the person whose record it is, and to nobody else", async () => {
    const { owner, editor, project, spaceId } = await shared();
    const third = await harness.newPerson();
    const invited = await harness.call(owner, "POST", `/api/spaces/${spaceId}/invitations`, {
      email: third.email,
      role: "editor",
    });
    expect(invited.status).toBe(202);
    const invitations = await harness.adminPool.query<{ id: string }>(
      "SELECT id FROM space_invitations WHERE tenant_id = $1 AND email = $2",
      [spaceId, third.email],
    );
    const accepted = await harness.call(third, "POST", `/api/space-invitations/${invitations.rows[0]?.id}/accept`);
    expect(accepted.status).toBe(200);

    const record = async (who: Person, fileNames: readonly string[]) => {
      const itemId = await make(who, "healthRecords", { name: "Checkup" });
      const files: string[] = [];
      for (const name of fileNames) {
        const file = await make(who, "files", { name });
        await who.world.link("healthRecords", "files", itemId, file);
        files.push(file);
      }
      return { itemId, files };
    };
    const show = async (who: Person, itemId: string) => {
      const answer = await harness.call(who, "POST", `/api/shared-projects/${project.id}/copies`, { itemId });
      expect(answer.status).toBe(200);
      return z.object({ copy: z.object({ itemId: z.uuid() }) }).parse(answer.body).copy.itemId;
    };
    const mine = await record(owner, ["Photo", "Report"]);
    const subpage = await harness.call(owner, "POST", `/api/items/${mine.itemId}/page/subpages`, { title: "Doctor" });
    expect(subpage.status).toBe(201);
    const theirs = await record(editor, ["Scan"]);
    const mineCopy = await show(owner, mine.itemId);
    const theirsCopy = await show(editor, theirs.itemId);

    const read = async (who: Person) =>
      copies.parse((await harness.call(who, "GET", "/api/shared-projects/copies")).body).copies;
    const spaceItems = await harness.adminPool.query<{ item_id: string; source_item_id: string }>(
      "SELECT item_id, source_item_id FROM shared_health_record_items WHERE tenant_id = $1",
      [spaceId],
    );
    const copyOf = (originalId: string) => spaceItems.rows.find((row) => row.source_item_id === originalId)?.item_id;
    const pairOfFile = (originalId: string) => ({
      spaceId,
      kind: "file",
      originalId,
      copyId: copyOf(originalId),
      projects: [],
    });
    const pairOfRecord = (originalId: string, copyId: string) =>
      expect.objectContaining({ spaceId, kind: "healthRecord", originalId, copyId });

    // The subpage is one of the items the record is made of, and has no pair.
    expect(spaceItems.rows).toHaveLength(mine.files.length + theirs.files.length + 1);
    const recordPairs = async (who: Person) =>
      (await read(who)).filter((copy) => copy.kind === "healthRecord" || copy.kind === "file");
    const ownPairs = await recordPairs(owner);
    expect(ownPairs).toHaveLength(3);
    expect(ownPairs).toEqual(
      expect.arrayContaining([pairOfRecord(mine.itemId, mineCopy), ...mine.files.map(pairOfFile)]),
    );
    expect(await read(editor)).toEqual([pairOfFile(theirs.files[0]!), pairOfRecord(theirs.itemId, theirsCopy)]);
    expect(await read(third)).toEqual([]);
    expect(await read(await harness.newPerson())).toEqual([]);
  });

  it("lists a person once when everybody sees a copy of them where the own link leads", async () => {
    const { owner, project } = await shared();
    const carol = await make(owner, "people", { name: "Carol" });
    const dan = await make(owner, "people", { name: "Dan" });
    const linkTo = (method: "PUT" | "DELETE", person: string, key: string, target: string) =>
      harness.call(owner, method, `/api/items/${person}/relations/${key}/${target}`, method === "PUT" ? {} : undefined);
    const listed = async () => {
      const answer = await harness.call(owner, "GET", `/api/projects/${project.id}/personal-links`);
      return links
        .parse(answer.body)
        .links.flatMap((group) => (group.databaseKey === "people" ? group.items.map((item) => item.id) : []))
        .sort();
    };
    expect((await linkTo("PUT", carol, "projects", project.id)).status).toBe(200);
    expect((await linkTo("PUT", dan, "tasks", project.dig)).status).toBe(200);
    expect(await listed()).toEqual([carol, dan].sort());

    const brought = await harness.call(owner, "POST", `/api/shared-projects/${project.id}/copies`, { itemId: carol });
    const { copy } = z.object({ copy: z.object({ itemId: z.uuid() }) }).parse(brought.body);
    expect((await linkTo("PUT", copy.itemId, "projects", project.id)).status).toBe(200);
    expect(await listed()).toEqual([dan]);

    expect((await linkTo("PUT", carol, "tasks", project.dig)).status).toBe(200);
    expect(await listed()).toEqual([carol, dan].sort());
    expect((await linkTo("DELETE", carol, "tasks", project.dig)).status).toBe(200);

    expect((await linkTo("DELETE", copy.itemId, "projects", project.id)).status).toBe(200);
    expect(await listed()).toEqual([carol, dan].sort());
    expect((await linkTo("PUT", copy.itemId, "projects", project.id)).status).toBe(200);
    expect(await listed()).toEqual([dan]);

    const transfer = await endShare(harness.runtimePool, owner, project.id);
    await runTransferStrictly(harness.runtimePool, transfer.id);
    const { rows } = await harness.adminPool.query(
      "SELECT 1 FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
      [owner.tenantId, carol, project.id],
    );
    expect(rows).toHaveLength(1);
    const pointers = await harness.adminPool.query(
      "SELECT 1 FROM personal_space_links WHERE tenant_id = $1 AND $2 IN (item_a, item_b)",
      [owner.tenantId, carol],
    );
    expect(pointers.rows).toEqual([]);
  });

  it("names on each copy the projects of the space it is linked to, to the member who brought it", async () => {
    // A file used outside the project too is copied by the sharing, linked as the original is.
    let file = "";
    const { owner, editor, project, child, spaceId } = await shared(async (who, projectId) => {
      file = await make(who, "files", { name: "Plan" });
      await who.world.link("files", "projects", file, projectId);
      await who.world.link("tasks", "files", await make(who, "tasks", { name: "Mine" }), file);
    });
    const bring = async (who: Person, database: string, name: string) => {
      const itemId = await make(who, database, { name });
      const answer = await harness.call(who, "POST", `/api/shared-projects/${project.id}/copies`, { itemId });
      expect(answer.status).toBe(200);
      const { copy } = z.object({ copy: z.object({ itemId: z.uuid() }) }).parse(answer.body);
      return { original: itemId, copy: copy.itemId };
    };
    const space = `/api/spaces/${spaceId}`;
    const linkInSpace = async (who: Person, itemId: string, key: string, target: string) => {
      const answer = await harness.call(who, "PUT", `${space}/api/items/${itemId}/relations/${key}/${target}`, {});
      expect(answer.status).toBe(200);
    };
    const person = await bring(owner, "people", "Carol");
    const company = await bring(owner, "companies", "Nursery");
    const loose = await bring(owner, "people", "Loose");
    const record = await bring(owner, "healthRecords", "Checkup");
    const mine = await bring(editor, "people", "Editor's friend");
    await linkInSpace(owner, person.copy, "projects", project.id);
    await linkInSpace(owner, company.copy, "projects", child);
    await linkInSpace(editor, mine.copy, "projects", project.id);

    const projectsOfCopies = async (who: Person) =>
      Object.fromEntries(
        copies
          .parse((await harness.call(who, "GET", "/api/shared-projects/copies")).body)
          .copies.map((copy) => [copy.originalId, copy.projects]),
      );
    const root = { id: project.id, name: "Garden", color: null };
    const own = await projectsOfCopies(owner);
    expect(own[person.original]).toEqual([root]);
    expect(own[company.original]).toEqual([expect.objectContaining({ id: child, name: "Beds" })]);
    expect(own[file]).toEqual([root]);
    expect(own[loose.original]).toEqual([]);
    expect(own[record.original]).toEqual([root]);
    expect(Object.keys(own)).not.toContain(mine.original);
    expect(await projectsOfCopies(editor)).toEqual({ [mine.original]: [root] });
  });

  it("leaves a health record that is shown to everybody at the project out of the own links", async () => {
    const { owner, project, spaceId } = await shared();
    const record = await make(owner, "healthRecords", { name: "Checkup" });
    const put = await harness.call(owner, "PUT", `/api/items/${record}/relations/tasks/${project.dig}`, {});
    expect(put.status).toBe(200);
    expect(await groupCounts(owner, project.id)).toMatchObject({ healthRecords: 1 });

    // Raw SQL: only the sharing of a record writes its copy row, and needs the record's files.
    await harness.adminPool.query(
      `INSERT INTO project_transfer_copies (tenant_id, space_tenant_id, kind, original_id, copy_id, base, shown_project_ids)
       VALUES ($1, $2, 'healthRecord', $3, gen_random_uuid(), '{}', $4::uuid[])`,
      [owner.tenantId, spaceId, record, [project.id]],
    );

    expect(await groupCounts(owner, project.id)).not.toHaveProperty("healthRecords");
  });

  const parentsOf = async (who: Person, projectId: string) =>
    (
      await harness.adminPool.query<{ item_a: string }>(
        `SELECT edge.item_a FROM item_relations edge
           JOIN relation_definitions rd ON rd.tenant_id = edge.tenant_id AND rd.id = edge.relation_definition_id
           JOIN properties p ON p.tenant_id = rd.tenant_id AND p.id = rd.property_id_a AND p.key = 'subprojects'
          WHERE edge.tenant_id = $1 AND edge.item_b = $2`,
        [who.tenantId, projectId],
      )
    ).rows.map((row) => row.item_a);

  it.each([
    ["the place they set as a member", "member"],
    ["nothing, once they unlinked the parent they set as the owner", "unlinked"],
  ])("returns a project to a new owner below the parent of %s", async (_label, mode) => {
    const { owner, editor, project, spaceId } = await shared();
    const mine = await make(editor, "projects", { name: "Editor's" });
    const place = () =>
      harness.call(editor, "PUT", `/api/shared-projects/${project.id}/place`, { parentProjectId: mine });
    if (mode === "member") expect((await place()).status).toBe(200);
    const handover = await harness.call(owner, "POST", `/api/spaces/${spaceId}/ownership`, { userId: editor.userId });
    expect(handover.status).toBe(200);
    if (mode === "member") {
      const own = places.parse((await harness.call(editor, "GET", "/api/shared-projects/places")).body).places;
      expect(own.find((each) => each.projectId === project.id)?.parentProjectId).toBe(mine);
    }
    if (mode === "unlinked") {
      expect((await place()).status).toBe(200);
      const path = `/api/items/${mine}/relations/subprojects/${project.id}`;
      expect((await harness.call(editor, "DELETE", path)).status).toBe(200);
    }

    const transfer = await endShare(harness.runtimePool, editor, project.id);
    await runTransferStrictly(harness.runtimePool, transfer.id);

    expect(await parentsOf(editor, project.id)).toEqual(mode === "member" ? [mine] : []);
  });

  it("leaves the records of a switched-off app module out of the own links and copies", async () => {
    const { owner, project, spaceId } = await shared();
    const modules = (on: boolean) => harness.call(owner, "PATCH", "/api/app-modules", { modules: { transcripts: on } });
    expect((await modules(true)).status).toBe(200);
    const recording = await make(owner, "transcripts", { name: "Call" });
    const put = await harness.call(owner, "PUT", `/api/items/${recording}/relations/project/${project.id}`, {});
    expect(put.status).toBe(200);
    // Raw SQL: no route copies a record of an app module, only what such a record can be attached to.
    await harness.adminPool.query(
      `INSERT INTO project_transfer_copies (tenant_id, space_tenant_id, kind, original_id, copy_id, base)
       VALUES ($1, $2, 'file', $3, gen_random_uuid(), '{}')`,
      [owner.tenantId, spaceId, recording],
    );
    const copied = async () =>
      copies
        .parse((await harness.call(owner, "GET", "/api/shared-projects/copies")).body)
        .copies.map((copy) => copy.originalId);
    expect(await groupCounts(owner, project.id)).toMatchObject({ transcripts: 1 });
    expect(await copied()).toContain(recording);

    expect((await modules(false)).status).toBe(200);

    expect(await groupCounts(owner, project.id)).not.toHaveProperty("transcripts");
    expect(await copied()).not.toContain(recording);
  });
});
