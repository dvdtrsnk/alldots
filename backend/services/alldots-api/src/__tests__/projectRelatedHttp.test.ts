import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import {
  createChokePoint,
  createUser,
  createViewTypeRegistry,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  seedSystem,
  type ChokePoint,
} from "@alldots/data";
import { runInTenant } from "@alldots/shared";
import { createDispatcher } from "../app.js";

// `GET /api/items/:id/related` of a project, as a signed-in person reads it: the collections of the whole subtree by
// default and of the project's own items with `includeSubprojects=false`. The tree and its content are written through
// the choke point of the tenant; the reads go over HTTP on the runtime role, so row-level security applies.

const PASSWORD = "s3cret-password";
const SEEDING_HOOK_TIMEOUT_MS = 180_000;

const moduleRegistry = await loadFullModuleRegistry();

const relatedBody = z.array(
  z.object({
    databaseKey: z.string().nullable(),
    databaseId: z.string(),
    count: z.number(),
    via: z.string(),
    filter: z.unknown(),
  }),
);
type RelatedRow = z.infer<typeof relatedBody>[number];
const queryBody = z.object({ items: z.array(z.object({ id: z.string() })) });

interface Answer {
  status: number;
  body: unknown;
}

interface Tenant {
  id: string;
  headers: { Authorization: string };
}

let admin: Pool;
let runtime: Pool;
let server: Server;
let base: string;
let storageDir: string;
let chokePoint: ChokePoint;
let mine: Tenant;
let theirs: Tenant;
/** The tree of `mine`: `parent` > `child` > `grandchild`, with records on each project. */
let parent: string;
let child: string;
let grandchild: string;
/** A person related to `child`, an ordinary record whose related collections do not depend on the subtree. */
let person: string;

async function call(path: string, tenant: Tenant = mine, method = "GET", body?: unknown): Promise<Answer> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...tenant.headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

async function related(itemId: string, query = ""): Promise<RelatedRow[]> {
  const answer = await call(`/api/items/${itemId}/related${query}`);
  expect(answer.status, `GET related${query}`).toBe(200);
  return relatedBody.parse(answer.body);
}

const rowOf = (rows: RelatedRow[], databaseKey: string): RelatedRow | undefined =>
  rows.find((row) => row.databaseKey === databaseKey);

const countsOf = (rows: RelatedRow[]): Record<string, number> =>
  Object.fromEntries(rows.map((row) => [row.databaseKey, row.count]));

function inMine<T>(fn: () => Promise<T>): Promise<T> {
  return runInTenant(mine.id, fn);
}

async function databaseId(key: string): Promise<string> {
  const found = (await inMine(() => chokePoint.listDatabases())).find((database) => database.key === key);
  if (!found) throw new Error(`Missing database ${key}`);
  return found.id;
}

async function propertyId(databaseKey: string, key: string): Promise<string> {
  const found = (await inMine(async () => chokePoint.listProperties(await databaseId(databaseKey)))).find(
    (property) => property.key === key,
  );
  if (!found) throw new Error(`Missing property ${databaseKey}.${key}`);
  return found.id;
}

async function newProject(under?: string): Promise<string> {
  const id = (
    await inMine(async () => chokePoint.createItem({ databaseId: await databaseId("projects"), properties: {} }))
  ).id;
  if (under !== undefined) {
    await inMine(async () =>
      chokePoint.setRelation({
        relationPropertyId: await propertyId("projects", "parent"),
        callerItemId: id,
        targetItemId: under,
      }),
    );
  }
  return id;
}

/** A new record of `databaseKey` related to `projectId` through its relation property `relationKey`. */
async function newRecordOn(
  databaseKey: string,
  relationKey: string,
  projectId: string,
  properties: Record<string, unknown> = {},
): Promise<string> {
  const id = (
    await inMine(async () => chokePoint.createItem({ databaseId: await databaseId(databaseKey), properties }))
  ).id;
  await inMine(async () =>
    chokePoint.createRelation({
      relationPropertyId: await propertyId(databaseKey, relationKey),
      callerItemId: id,
      targetItemId: projectId,
    }),
  );
  return id;
}

async function signIn(tenantId: string): Promise<Tenant> {
  const email = `${randomUUID()}@example.com`;
  await createUser(admin, { tenantId, email, passwordHash: await hashPassword(PASSWORD), locale: "en" });
  const loggedIn = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD, platform: "ios" }),
  });
  expect(loggedIn.status).toBe(200);
  const { token } = z.object({ token: z.string() }).parse(await loggedIn.json());
  return { id: tenantId, headers: { Authorization: `Bearer ${token}` } };
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  runtime = await createRuntimeRolePool(admin, "alldots_data");
  storageDir = join(tmpdir(), `alldots-project-related-${randomUUID()}`);
  server = createServer(
    await createDispatcher(runtime, {
      moduleRegistry,
      passwordResetMailer: { async sendPasswordResetEmail() {} },
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      blobStorage: new LocalFsBlobStorageWriter(storageDir),
      maxFileSizeBytes: 1048576,
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
  base = `http://127.0.0.1:${address.port}`;

  mine = await signIn(await createTestTenant(admin));
  theirs = await signIn(await createTestTenant(admin));
  for (const tenant of [mine, theirs]) {
    await runInTenant(tenant.id, () => seedSystem(runtime, createViewTypeRegistry()));
  }
  chokePoint = createChokePoint(runtime);

  parent = await newProject();
  child = await newProject(parent);
  grandchild = await newProject(child);
  await newRecordOn("files", "projects", parent);
  await newRecordOn("files", "projects", child);
  await newRecordOn("files", "projects", grandchild);
  await newRecordOn("events", "project", parent, { name: "Planning", date: "2026-12-15" });
  await newRecordOn("events", "project", child, { name: "Review", date: "2026-12-16" });
  person = await newRecordOn("people", "projects", child);
}, SEEDING_HOOK_TIMEOUT_MS);

afterAll(async () => {
  const failures: unknown[] = [];
  for (const close of [
    () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
    () => runtime.end(),
    () => admin.end(),
    () => rm(storageDir, { recursive: true, force: true }),
  ]) {
    try {
      await close();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, "Closing the project related test failed");
});

describe("GET /api/items/:id/related of a project", () => {
  describe("includeSubprojects", () => {
    it("reaches the whole subtree when the parameter is absent, exactly as when it is true", async () => {
      const byDefault = await related(parent);

      // The person is related to the child only, so the parent's People row is the sum of its subtree.
      expect(countsOf(byDefault)).toMatchObject({ files: 3, events: 2, projects: 2, people: 1 });
      expect(rowOf(byDefault, "files")?.filter).toEqual({
        type: "relation_in_project_subtree",
        property: "projects",
        value: parent,
      });
      expect(await call(`/api/items/${parent}/related?includeSubprojects=true`)).toEqual(
        await call(`/api/items/${parent}/related`),
      );
    });

    it("counts only the project's own records when the parameter is false", async () => {
      const own = await related(parent, "?includeSubprojects=false");

      expect(countsOf(own)).toMatchObject({ files: 1, events: 1, projects: 1 });
      expect(countsOf(own)).not.toHaveProperty("people");
      expect(rowOf(own, "files")?.filter).toEqual({ type: "relation_contains", property: "projects", value: parent });
      expect(rowOf(own, "projects")?.filter).toEqual({ type: "relation_contains", property: "parent", value: parent });
    });

    it("lists the subprojects of a project in its Projects row, every descendant by default and its children with false", async () => {
      expect(rowOf(await related(parent), "projects")?.count).toBe(2);
      expect(rowOf(await related(parent, "?includeSubprojects=false"), "projects")?.count).toBe(1);
      expect(rowOf(await related(child), "projects")?.count).toBe(1);
      // A project without subprojects has no Projects row, and the project above it is never listed.
      expect(rowOf(await related(grandchild), "projects")).toBeUndefined();
      expect(rowOf(await related(grandchild, "?includeSubprojects=false"), "projects")).toBeUndefined();
    });

    it("answers rows whose filter, sent to the query route of the database, selects what the row counts", async () => {
      let checked = 0;
      for (const query of ["", "?includeSubprojects=false"]) {
        for (const row of await related(parent, query)) {
          if (row.databaseKey !== "files" && row.databaseKey !== "events" && row.databaseKey !== "projects") continue;
          const answer = await call(`/api/databases/${row.databaseId}/query`, mine, "POST", {
            filter: row.filter,
            limit: 100,
          });
          expect(answer.status, `${row.databaseKey}${query}`).toBe(200);
          expect(queryBody.parse(answer.body).items, `${row.databaseKey}${query}`).toHaveLength(row.count);
          checked += 1;
        }
      }
      // Files, Events and Projects, each answered by both queries: a response without them would pass vacuously.
      expect(checked).toBe(6);
    });

    it.each([
      ["a number", "?includeSubprojects=1"],
      ["upper case", "?includeSubprojects=TRUE"],
      ["capitalised", "?includeSubprojects=False"],
      ["a word", "?includeSubprojects=yes"],
      ["null", "?includeSubprojects=null"],
      ["empty", "?includeSubprojects="],
      ["a repeated parameter with different values", "?includeSubprojects=true&includeSubprojects=false"],
      ["a repeated parameter with the same value", "?includeSubprojects=true&includeSubprojects=true"],
      ["a repeated parameter whose second value is not a boolean", "?includeSubprojects=true&includeSubprojects=1"],
    ])("refuses %s with 400 and names the parameter", async (_name, query) => {
      // A project, an ordinary record, an id that does not exist and a project of another tenant answer alike: the
      // value is refused before the item is looked up.
      const targets: Array<[string, Tenant]> = [
        [parent, mine],
        [person, mine],
        [randomUUID(), mine],
        [parent, theirs],
      ];
      for (const [itemId, tenant] of targets) {
        const answer = await call(`/api/items/${itemId}/related${query}`, tenant);

        expect(answer.status, itemId).toBe(400);
        expect(answer.body).toMatchObject({
          error: { code: "validation_failed", details: { field: "includeSubprojects" } },
        });
      }
    });

    it.each(["", "?includeSubprojects=true", "?includeSubprojects=false"])(
      "reads an ordinary record the same with %s",
      async (query) => {
        const plain = await related(person);

        expect(plain.length).toBeGreaterThan(0);
        expect(await related(person, query)).toEqual(plain);
        expect(rowOf(plain, "projects")?.filter).toEqual({
          type: "relation_contains",
          property: "people",
          value: person,
        });
      },
    );
  });

  describe("a project of another tenant", () => {
    it("answers exactly like an id that does not exist, with and without the parameter", async () => {
      for (const query of ["", "?includeSubprojects=true", "?includeSubprojects=false"]) {
        const foreign = await call(`/api/items/${parent}/related${query}`, theirs);
        const missingId = randomUUID();
        const missing = await call(`/api/items/${missingId}/related${query}`, theirs);

        expect(foreign.status, query).toBe(404);
        expect(missing.status, query).toBe(404);
        expect(JSON.stringify(foreign.body).replaceAll(parent, "<id>"), query).toBe(
          JSON.stringify(missing.body).replaceAll(missingId, "<id>"),
        );
        // The owning tenant reads the same id and the same query.
        expect((await call(`/api/items/${parent}/related${query}`, mine)).status, query).toBe(200);
      }
    });
  });
});
