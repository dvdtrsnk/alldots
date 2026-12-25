import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import { createProjectTreeWorld } from "@alldots/data/testSupport/projectTreeFixtures";
import { endShare, shareWithEditor, type SharedProject } from "@alldots/data/testSupport/projectReturnFixtures";
import { runTransferStrictly, type ShareOwner } from "@alldots/data/testSupport/projectTransferFixtures";
import {
  createUser,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  type PasswordResetMailer,
} from "@alldots/data";
import { createDispatcher } from "../app.js";

// A device that was offline while its project moved sends what it has to the address it knows.

const PASSWORD = "s3cret-password";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

const databaseList = z.object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) });
const itemBody = z.object({ id: z.string(), version: z.string(), properties: z.record(z.string(), z.unknown()) });

interface Person extends ShareOwner {
  headers: Record<string, string>;
}

describe("a request whose item moved", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    await resetDatabase(adminPool);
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
  }, 180_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await runtimePool?.end();
  });

  async function newPerson(): Promise<Person> {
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
      world: await createProjectTreeWorld(runtimePool, tenantId),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    };
  }

  async function call(
    person: Person,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; space: string | null; body: unknown; etag: string | null }> {
    const markdown = typeof body === "string";
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { ...person.headers, ...(markdown ? { "Content-Type": "text/markdown; charset=utf-8" } : {}), ...headers },
      ...(body === undefined ? {} : { body: markdown ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      space: response.headers.get("x-alldots-space"),
      etag: response.headers.get("etag"),
      body: response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text,
    };
  }

  /** A project of `owner` with two tasks and a person linked to one. */
  async function newProject(owner: Person) {
    const { world } = owner;
    const project = await world.run(() =>
      world.cp.createItem({ databaseId: world.projectsDatabaseId, properties: { name: "Garden" } }),
    );
    const task = (name: string) => world.newLinkedItem("tasks", "project", project.id, { name });
    const person = async (name: string) =>
      (await world.run(() => world.cp.createItem({ databaseId: world.databaseId("people"), properties: { name } }))).id;
    const dig = await task("Dig");
    const water = await task("Water");
    const [ada, bob] = [await person("Ada"), await person("Bob")];
    await world.link("tasks", "people", water, bob);
    await world.link("tasks", "people", await task("Meet Ada"), ada);
    const version = async (id: string) =>
      itemBody.parse((await call(owner, "GET", `/api/items/${id}`)).body).version;
    const versions = { dig: await version(dig), water: await version(water), project: await version(project.id) };
    return { id: project.id, tasks: world.databaseId("tasks"), dig, water, ada, bob, versions };
  }

  /** What a device that knows the old address sends after the move, in order. */
  async function replayDay(owner: Person, base: string, project: Awaited<ReturnType<typeof newProject>>) {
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
    answers.rename = await call(owner, "PATCH", `${items}/${project.dig}`, {
      properties: { name: "Dig deeper", notifications: true, alarm: true },
      ifVersion: project.versions.dig,
    });
    answers.pin = await call(owner, "PATCH", `${items}/${project.id}`, {
      properties: { name: "Garden beds", pinned: true },
      ifVersion: project.versions.project,
    });
    answers.done = await call(owner, "PATCH", `${items}/${project.water}`, {
      properties: { status: "done" },
      ifVersion: project.versions.water,
    });
    answers.assign = await call(owner, "PUT", `${items}/${project.dig}/relations/people/${project.ada}`, {});
    answers.unassign = await call(owner, "DELETE", `${items}/${project.water}/relations/people/${project.bob}`);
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
      ["create", "subtask", "rename", "pin", "done", "assign", "unassign", "delete"].map((name) => [name, space]),
    );

  it("applies a day of an offline device in the space, and after the return at home", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared: SharedProject = await shareWithEditor(adminPool, runtimePool, owner, project.id);

    const inSpace = await replayDay(owner, "", project);
    expect(statuses(inSpace)).toEqual(everyAnswer(shared.spaceId));

    const space = `/api/spaces/${shared.spaceId}`;
    const read = itemBody.parse((await call(owner, "GET", `${space}/api/items/${project.dig}`)).body);
    expect(read.properties).toMatchObject({ name: "Dig deeper", alarm: true });
    const renamed = itemBody.parse((await call(owner, "GET", `${space}/api/items/${project.id}`)).body);
    expect(renamed.properties).toMatchObject({ name: "Garden beds", pinned: true });
  });

  it("applies it at home when it is addressed to the space that ended", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await shareWithEditor(adminPool, runtimePool, owner, project.id);
    const space = `/api/spaces/${shared.spaceId}`;
    const listed = databaseList.parse((await call(owner, "GET", `${space}/api/databases`)).body);
    const spaceTasks = listed.databases.find((database) => database.key === "tasks")?.id;
    if (!spaceTasks) throw new Error("The space has no tasks");
    const transfer = await endShare(runtimePool, owner, project.id);
    await runTransferStrictly(runtimePool, transfer.id);

    const answers = await replayDay(owner, space, { ...project, tasks: spaceTasks });
    expect(statuses(answers)).toEqual(everyAnswer("personal"));
    const read = itemBody.parse((await call(owner, "GET", `/api/items/${project.dig}`)).body);
    expect(read.properties).toMatchObject({ name: "Dig deeper", alarm: true });
    const renamed = itemBody.parse((await call(owner, "GET", `/api/items/${project.id}`)).body);
    expect(renamed.properties).toMatchObject({ name: "Garden beds", pinned: true });
  });
});
