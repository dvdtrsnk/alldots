import { describe, expect, it, vi } from "vitest";
import { WebSocket, type RawData } from "ws";
import * as Y from "yjs";
import { z } from "zod";
import { runInSpace, runInTenant } from "@alldots/shared";
import {
  endShare,
  purgeDeletedTenants,
  shareWithEditor,
  type SharedProject,
} from "@alldots/data/testSupport/projectReturnFixtures";
import { runTransferStrictly } from "@alldots/data/testSupport/projectTransferFixtures";
import { createDocStore } from "@alldots/data";
import { appendClientUpdateId, buildBinaryFrame } from "@alldots/realtime";
import { itemBody, movedItemsHarness, type Person } from "./movedItemsHarness.js";

// A device that was offline while its project moved sends what it has to the address it knows.

const databaseList = z.object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) });
const frameBody = z.record(z.string(), z.unknown());

/** A y-protocols sync update of one inserted text. */
function yjsUpdate(text: string): Buffer {
  const ydoc = new Y.Doc();
  ydoc.getText("body").insert(0, text);
  const bytes = Y.encodeStateAsUpdate(ydoc);
  const length: number[] = [];
  for (let n = bytes.length; ; n >>>= 7) {
    length.push(n > 127 ? (n & 127) | 128 : n);
    if (n <= 127) break;
  }
  return Buffer.concat([Buffer.from([2, ...length]), Buffer.from(bytes)]);
}

/** A device's open socket: its text frames are kept until a test takes them. */
function device(socket: WebSocket) {
  const frames: Array<Record<string, unknown>> = [];
  socket.on("message", (data: RawData, isBinary: boolean) => {
    if (!isBinary && Buffer.isBuffer(data)) frames.push(frameBody.parse(JSON.parse(data.toString("utf8"))));
  });
  return {
    frames,
    /** Resolves once the server answered with the page, so an update sent afterwards finds the page open. */
    async open(docId: string, spaceId?: string): Promise<void> {
      const answered = new Promise<void>((resolve) => {
        socket.on("message", function onPage(_data: RawData, isBinary: boolean) {
          if (!isBinary) return;
          socket.off("message", onPage);
          resolve();
        });
      });
      socket.send(JSON.stringify({ type: "doc:open", docId, ...(spaceId === undefined ? {} : { spaceId }) }));
      await answered;
    },
    /** Asks for a page the server does not answer with. */
    ask: (docId: string, spaceId?: string) =>
      socket.send(JSON.stringify({ type: "doc:open", docId, ...(spaceId === undefined ? {} : { spaceId }) })),
    update: (docId: string, text: string, id: string) =>
      socket.send(buildBinaryFrame(docId, appendClientUpdateId(yjsUpdate(text), id))),
    close: () => socket.close(),
    async take(type: string): Promise<Record<string, unknown>> {
      const found = await vi.waitFor(
        () => {
          const index = frames.findIndex((frame) => frame.type === type);
          if (index < 0) throw new Error(`No ${type} frame yet`);
          return frames.splice(index, 1)[0];
        },
        { timeout: 20_000 },
      );
      return frameBody.parse(found);
    },
  };
}

describe("a request whose item moved", () => {
  const harness = movedItemsHarness();
  const propertyList = z.object({ properties: z.array(z.object({ id: z.string(), key: z.string() })) });

  /** The id of the status property of tasks, as the address `base` knows it. */
  async function statusOf(owner: Person, base: string, tasks: string): Promise<string> {
    const answer = await call(owner, "GET", `${base}/api/databases/${tasks}/properties`);
    const found = propertyList.parse(answer.body).properties.find((property) => property.key === "status");
    if (!found) throw new Error("A task has no status");
    return found.id;
  }
  const { newPerson, call, newProject, socketOf } = harness;

  async function connect(person: Person) {
    const socket = socketOf(person);
    const opened = device(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    return opened;
  }

  /** The address of the tenant an answer names. */
  const addressOf = (space: string | null) => (space === "personal" ? "" : `/api/spaces/${space}`);

  /** What a device that knows the old address sends after the move, in order. */
  async function replayDay(
    owner: Person,
    base: string,
    project: Awaited<ReturnType<typeof newProject>> & { status: string },
  ) {
    const answers: Record<string, Awaited<ReturnType<typeof call>>> = {};
    const items = `${base}/api/items`;
    answers.create = await call(
      owner,
      "POST",
      `${base}/api/databases/${project.tasks}/items`,
      { properties: { name: "Plant" }, relations: [{ propertyKey: "project", targetItemIds: [project.id] }] },
      { "Idempotency-Key": `plant-${project.id}` },
    );
    const planted = itemBody.safeParse(answers.create.body);
    answers.subtask = await call(
      owner,
      "POST",
      `${base}/api/databases/${project.tasks}/items`,
      {
        properties: { name: "Buy seeds" },
        relations: [{ propertyKey: "parent", targetItemIds: [planted.data?.id] }],
      },
      { "Idempotency-Key": `seeds-${project.id}` },
    );
    // A move can give an item a new version, a task's by assigning or unassigning it. A device refused for that reads
    // the item where the refusal says it is and sends its change again against that version.
    const change = async (id: string, properties: Record<string, unknown>, ifVersion: string | undefined) => {
      const sent = await call(owner, "PATCH", `${items}/${id}`, { properties, ifVersion });
      if (sent.status !== 409) return sent;
      const read = itemBody.parse((await call(owner, "GET", `${addressOf(sent.space)}/api/items/${id}`)).body);
      return call(owner, "PATCH", `${items}/${id}`, { properties, ifVersion: read.version });
    };
    answers.rename = await change(
      project.dig,
      { name: "Dig deeper", notifications: true, alarm: true },
      project.versions.dig,
    );
    answers.pin = await call(owner, "PATCH", `${items}/${project.id}`, {
      properties: { name: "Garden beds", pinned: true },
      ifVersion: project.versions.project,
    });
    answers.done = await change(project.water, { status: "done" }, project.versions.water);
    answers.assign = await call(owner, "PUT", `${items}/${project.dig}/relations/people/${project.ada}`, {});
    answers.unassign = await call(owner, "DELETE", `${items}/${project.water}/relations/people/${project.bob}`);
    answers.option = await call(owner, "POST", `${base}/api/properties/${project.status}/options`, {
      label: "Soaking",
    });
    answers.use = await change(
      project.dig,
      { status: "soaking" },
      itemBody.safeParse(answers.rename.body).data?.version,
    );
    const markdown = `${base}/api/items/${project.dig}/page.md`;
    answers.page = await call(owner, "PUT", markdown, "Offline text\n", { "If-Match": project.etag });
    // A move gives the page a new version too. The server's text is still the one the device wrote against, so what
    // the device merges is its own.
    if (answers.page.status === 409) {
      const { etag } = await call(owner, "GET", `${addressOf(answers.page.space)}/api/items/${project.dig}/page.md`);
      answers.page = await call(owner, "PUT", markdown, "Offline text\n", { "If-Match": etag ?? "" });
    }
    answers.delete = await call(owner, "DELETE", `${items}/${project.water}`);
    return answers;
  }

  function statuses(answers: Awaited<ReturnType<typeof replayDay>>) {
    return Object.fromEntries(
      Object.entries(answers).map(([name, answer]) => [
        name,
        answer.status < 300 ? answer.space : `${answer.status} ${JSON.stringify(answer.body)}`,
      ]),
    );
  }

  const everyAnswer = (space: string) =>
    Object.fromEntries(
      ["create", "subtask", "rename", "pin", "done", "assign", "unassign", "option", "use", "page", "delete"].map(
        (name) => [name, space],
      ),
    );

  /** What the day leaves behind, each write of it once, in the tenant the project is in. */
  async function expectDayApplied(tenantId: string, project: Awaited<ReturnType<typeof newProject>>) {
    const { rows } = await harness.adminPool.query<{ name: string; rows: string }>(
      `SELECT properties->>'name' AS name, count(*) AS rows FROM items
        WHERE tenant_id = $1 AND properties->>'name' IN ('Plant', 'Buy seeds') AND deleted_at IS NULL
        GROUP BY 1 ORDER BY 1`,
      [tenantId],
    );
    expect(rows).toEqual([
      { name: "Buy seeds", rows: "1" },
      { name: "Plant", rows: "1" },
    ]);
    const water = await harness.adminPool.query<{ status: string; deleted: boolean; people: string }>(
      `SELECT properties->>'status' AS status, deleted_at IS NOT NULL AS deleted,
              (SELECT count(*) FROM item_relations edge JOIN items person ON person.id IN (edge.item_a, edge.item_b)
                WHERE edge.tenant_id = items.tenant_id AND items.id IN (edge.item_a, edge.item_b)
                  AND person.tenant_id = items.tenant_id AND person.properties->>'name' = 'Bob') AS people
         FROM items WHERE tenant_id = $1 AND id = $2`,
      [tenantId, project.water],
    );
    expect(water.rows).toEqual([{ status: "done", deleted: true, people: "0" }]);
    const assigned = await harness.adminPool.query(
      `SELECT 1 FROM item_relations edge JOIN items person ON person.id IN (edge.item_a, edge.item_b)
        WHERE edge.tenant_id = $1 AND $2 IN (edge.item_a, edge.item_b)
          AND person.tenant_id = $1 AND person.properties->>'name' = 'Ada'`,
      [tenantId, project.dig],
    );
    expect(assigned.rows).toHaveLength(1);
  }

  it("applies a day of an offline device in the space, and after the return at home", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const status = await statusOf(owner, "", project.tasks);
    const shared: SharedProject = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, project.id);

    const page = `/api/items/${project.dig}/page.md`;
    const stale = await call(owner, "PUT", page, "Stale\n", { "If-Match": project.etag });
    expect(stale).toMatchObject({ status: 409, space: shared.spaceId });
    const inSpace = await replayDay(owner, "", { ...project, status });
    // The status property stays at home, so the option is made there and goes to the space with its first use.
    expect(statuses(inSpace)).toEqual({ ...everyAnswer(shared.spaceId), option: null });

    const space = `/api/spaces/${shared.spaceId}`;
    const read = itemBody.parse((await call(owner, "GET", `${space}/api/items/${project.dig}`)).body);
    expect(read.properties).toMatchObject({ name: "Dig deeper", alarm: true, status: "soaking" });
    const renamed = itemBody.parse((await call(owner, "GET", `${space}/api/items/${project.id}`)).body);
    expect(renamed.properties).toMatchObject({ name: "Garden beds", pinned: true });
    expect((await call(owner, "GET", `${space}/api/items/${project.dig}/page.md`)).body).toBe("Offline text");
    await expectDayApplied(shared.spaceId, project);
  });

  it("applies it at home when it is addressed to the space that ended", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, project.id);
    const space = `/api/spaces/${shared.spaceId}`;
    const listed = databaseList.parse((await call(owner, "GET", `${space}/api/databases`)).body);
    const spaceTasks = listed.databases.find((database) => database.key === "tasks")?.id;
    if (!spaceTasks) throw new Error("The space has no tasks");
    const status = await statusOf(owner, space, spaceTasks);
    const transfer = await endShare(harness.runtimePool, owner, project.id);
    await runTransferStrictly(harness.runtimePool, transfer.id);
    await purgeDeletedTenants(harness.runtimePool);

    const answers = await replayDay(owner, space, { ...project, tasks: spaceTasks, status });
    expect(statuses(answers)).toEqual(everyAnswer("personal"));
    const read = itemBody.parse((await call(owner, "GET", `/api/items/${project.dig}`)).body);
    expect(read.properties).toMatchObject({ name: "Dig deeper", alarm: true, status: "soaking" });
    const renamed = itemBody.parse((await call(owner, "GET", `/api/items/${project.id}`)).body);
    expect(renamed.properties).toMatchObject({ name: "Garden beds", pinned: true });
    expect((await call(owner, "GET", `/api/items/${project.dig}/page.md`)).body).toBe("Offline text");
    await expectDayApplied(owner.tenantId, project);
  });

  it("applies it in the second space when it is addressed to the first", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const first = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, project.id);
    const space = `/api/spaces/${first.spaceId}`;
    const listed = databaseList.parse((await call(owner, "GET", `${space}/api/databases`)).body);
    const spaceTasks = listed.databases.find((database) => database.key === "tasks")?.id;
    if (!spaceTasks) throw new Error("The space has no tasks");
    const status = await statusOf(owner, space, spaceTasks);
    const transfer = await endShare(harness.runtimePool, owner, project.id);
    await runTransferStrictly(harness.runtimePool, transfer.id);
    await purgeDeletedTenants(harness.runtimePool);
    const second = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, project.id, first.editor);

    const answers = await replayDay(owner, space, { ...project, tasks: spaceTasks, status });
    // As after the first sharing, the status property is at home and the option goes to the space with its first use.
    expect(statuses(answers)).toEqual({ ...everyAnswer(second.spaceId), option: "personal" });
    await expectDayApplied(second.spaceId, project);
  });

  it("tells an owner's open device where its page went, in both directions, and stores what it sends there", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const docStore = createDocStore(harness.runtimePool);
    const docId = await runInTenant(owner.tenantId, async () => {
      await docStore.putBlock(project.dig, { id: "root", flavour: "page" }, "user");
      const doc = await docStore.getDoc(project.dig);
      if (!doc) throw new Error("The task has no page");
      return doc.id;
    });
    const socket = await connect(owner);
    await socket.open(docId);
    socket.update(docId, "before", "before");
    await socket.take("doc:ack");
    const warn = vi.spyOn(console, "warn");

    const shared = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, project.id);
    await socket.take("spaces");
    socket.update(docId, "offline", "offline");
    expect(await socket.take("doc:moved")).toEqual({
      type: "doc:moved",
      docId,
      itemId: project.dig,
      movedTo: shared.spaceId,
    });
    // The page has a new document where the item is now; the device asks for it by the item.
    const moved = await runInSpace(shared.spaceId, { userId: owner.userId, role: "owner" }, () =>
      docStore.getDoc(project.dig),
    );
    if (!moved) throw new Error("The page did not move with its item");
    await socket.open(moved.id, shared.spaceId);
    socket.update(moved.id, "offline", "resent");
    expect(await socket.take("doc:ack")).toMatchObject({ docId: moved.id, clientUpdateId: "resent" });

    socket.frames.length = 0;
    const transfer = await endShare(harness.runtimePool, owner, project.id);
    await runTransferStrictly(harness.runtimePool, transfer.id);
    await socket.take("spaces");
    // The socket is told as soon as its user's access to the space ends, and again when it asks for the closed page.
    expect(await socket.take("doc:moved")).toMatchObject({ docId: moved.id, itemId: project.dig, movedTo: null });
    socket.ask(moved.id, shared.spaceId);
    expect(await socket.take("doc:moved")).toMatchObject({ docId: moved.id, itemId: project.dig, movedTo: null });
    expect(socket.frames.filter((frame) => frame.type === "reset")).toEqual([]);
    expect(warn.mock.calls.filter((args) => JSON.stringify(args).includes("realtime_message"))).toEqual([]);
    warn.mockRestore();
    socket.close();
  });

  it("tells a read of a page where its item went", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const page = `/api/items/${project.dig}/page.md`;
    const shared = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, project.id);
    expect(await call(owner, "GET", page)).toMatchObject({
      status: 410,
      body: { error: { code: "item_moved", details: { itemId: project.dig, spaceId: shared.spaceId } } },
    });
    const stranger = await newPerson();
    expect(await call(stranger, "GET", page)).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    expect(await call(stranger, "PUT", page, "Theirs\n", { "If-Match": project.etag })).toMatchObject({
      status: 404,
      body: { error: { code: "not_found" } },
    });
    expect(await call(stranger, "GET", `/api/spaces/${shared.spaceId}${page}`)).toMatchObject({
      status: 404,
      body: { error: { code: "not_found" } },
    });
  });
});
