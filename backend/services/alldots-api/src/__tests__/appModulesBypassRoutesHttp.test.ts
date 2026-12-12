import { createServer, type Server } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import {
  createRuntimeRolePool,
  getTenantZeroId,
  getTestPool,
  resetDatabase,
  stubDnsLookup,
} from "@alldots/data/testSupport";
import {
  createActionRegistry,
  createChokePoint,
  createCoreTaskList,
  createUser,
  createViewTypeRegistry,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  seedSystem,
  type ChokePoint,
  type DatabaseRow,
  type ItemRow,
  type PasswordResetMailer,
} from "@alldots/data";
import { CORE_TASK_NAMES, runOnce } from "@alldots/queue";
import { createDispatcher } from "../app.js";

// What the signed-in person is told about a disabled app module by the routes that read outside the generic
// application service: the item path, the delete impact, the blob an item references and the Library routes. The
// switches are written by the production route, `PATCH /api/app-modules`; a new tenant starts with every app module off.

const PASSWORD = "s3cret-password";
const tmpBlobDir = join(tmpdir(), `alldots-test-bypass-routes-${randomUUID()}`);
const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);

const noopMailer: PasswordResetMailer = {
  async sendPasswordResetEmail() {},
};

const moduleRegistry = await loadFullModuleRegistry();

const pathBody = z.object({ id: z.string(), path: z.array(z.object({ id: z.string() })).optional() });
const impactBody = z.object({ related: z.array(z.object({ databaseKey: z.string().nullable(), count: z.number() })) });
const subpagesBody = z.object({ pages: z.array(z.object({ pageItemId: z.string() })) });

interface Answer {
  status: number;
  body: unknown;
}

describe("the routes that read outside the generic service, for a disabled app module", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let cp: ChokePoint;
  let server: Server;
  let baseUrl: string;
  let headers: Record<string, string>;
  let books: DatabaseRow;
  let recipes: DatabaseRow;
  let files: DatabaseRow;
  let dune: ItemRow;
  let alice: ItemRow;
  let heat: ItemRow;
  let booksProject: ItemRow;
  let booksEvent: ItemRow;
  let onBooksProject: ItemRow;
  let filesRecipeKey: string;

  const inTenantZero = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(getTenantZeroId(), fn);

  const newFile = (properties: Record<string, unknown>): Promise<ItemRow> =>
    inTenantZero(() => cp.createItem({ databaseId: files.id, properties }));

  async function call(method: string, path: string, body?: unknown): Promise<Answer> {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  }

  /** The production write of the switches. */
  async function setModules(modules: Record<string, boolean>): Promise<void> {
    expect((await call("PATCH", "/api/app-modules", { modules })).status).toBe(200);
  }

  /** The answer with the id of what was asked for replaced, so an answer about a hidden id compares with a missing one. */
  const shapeOf = (answer: Answer, id: string): string => JSON.stringify(answer).replaceAll(id, "<id>");

  /**
   * Uploads an image as a standalone blob, the way a client does before it names the blob in an item. Blobs are
   * content-addressed, so each upload carries random trailing bytes to give every scenario a blob of its own.
   */
  async function uploadBlob(): Promise<string> {
    const response = await fetch(`${baseUrl}/api/blobs`, {
      method: "POST",
      headers: { Authorization: headers.Authorization ?? "", "Content-Type": "image/jpeg" },
      body: Buffer.concat([JPEG_HEADER, randomBytes(16)]),
    });
    expect(response.status).toBe(201);
    return z.object({ blobId: z.string() }).parse(await response.json()).blobId;
  }

  async function download(blobId: string, extra: Record<string, string> = {}) {
    const response = await fetch(`${baseUrl}/api/blobs/${blobId}`, {
      headers: { Authorization: headers.Authorization ?? "", ...extra },
    });
    return {
      status: response.status,
      disposition: response.headers.get("content-disposition"),
      text: await response.text(),
    };
  }

  /** The metadata job is the only writer of the stored cover candidates; its fetcher offers one for every Book. */
  async function storeCoverCandidates(): Promise<void> {
    const tasks = createCoreTaskList(runtimePool, createActionRegistry(), async (item) => ({
      status: "found",
      source: "openLibrary",
      candidates: [{ title: `Candidate of ${item.id}`, coverUrl: `https://covers.example.test/${item.id}.jpg` }],
    }));
    const task = tasks[CORE_TASK_NAMES.LIBRARY_METADATA_PROCESS];
    if (!task) throw new Error("Missing library metadata task");
    await runOnce({ pgPool: runtimePool, taskList: { [CORE_TASK_NAMES.LIBRARY_METADATA_PROCESS]: task } });
  }

  async function queuedJobs(itemId: string): Promise<number> {
    const { rows } = await adminPool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM graphile_worker.jobs WHERE key = $1",
      [`library-metadata:${itemId}`],
    );
    return rows[0]?.n ?? -1;
  }

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    cp = createChokePoint(runtimePool);
    await resetDatabase(adminPool);
    await inTenantZero(() => seedSystem(runtimePool, createViewTypeRegistry()));
    const email = `${randomUUID()}@example.com`;
    await createUser(adminPool, {
      tenantId: getTenantZeroId(),
      email,
      passwordHash: await hashPassword(PASSWORD),
    });
    const { token } = await inTenantZero(() =>
      login(adminPool, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
    );
    headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const dispatch = await createDispatcher(runtimePool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(tmpBlobDir),
      maxFileSizeBytes: 10 * 1024 * 1024,
    });
    server = createServer(dispatch);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    baseUrl = `http://127.0.0.1:${address.port}`;

    const databases = await inTenantZero(() => cp.listDatabases());
    const databaseOf = (moduleId: string): DatabaseRow => {
      const match = databases.find((database) => database.ownerModuleId === moduleId);
      if (!match) throw new Error(`Missing system database ${moduleId}`);
      return match;
    };
    books = databaseOf("books");
    recipes = databaseOf("recipes");
    files = databaseOf("files");
    const movies = databaseOf("movies");
    await setModules({ books: true, movies: true, recipes: true });
    dune = await inTenantZero(() => cp.createItem({ databaseId: books.id, properties: { name: "Dune" } }));
    heat = await inTenantZero(() => cp.createItem({ databaseId: movies.id, properties: { name: "Heat" } }));
    alice = await inTenantZero(() =>
      cp.createItem({ databaseId: databaseOf("people").id, properties: { name: "Alice" } }),
    );
    const watchedWith = await inTenantZero(() => cp.getPropertyByKey(movies.id, "watchedWith"));
    if (!watchedWith) throw new Error("Movies has no watchedWith relation");
    await inTenantZero(() =>
      cp.createRelation({ relationPropertyId: watchedWith.id, callerItemId: heat.id, targetItemId: alice.id }),
    );

    // The schemas of Files and Recipes are locked, so the admin pool unlocks them for the one relation the test adds.
    await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = ANY($1::uuid[])", [
      [files.id, recipes.id],
    ]);
    const filesRecipe = await inTenantZero(() =>
      cp.createRelationProperty({
        sourceDatabaseId: files.id,
        key: "recipe",
        name: "Recipe",
        targetDatabaseId: recipes.id,
        cardinality: "many_to_many",
      }),
    );
    filesRecipeKey = filesRecipe.property.id;
    // An Event whose project is the system project of Books, which has a Company, and a Files item that links to the
    // same project: both stay visible and lead to the project through what `include=links,derived` reads.
    const projects = databaseOf("projects");
    const bookProjectId = books.ownerProjectItemId;
    if (bookProjectId === null) throw new Error("Books has no owner project");
    const foundProject = await inTenantZero(() => cp.findItem(bookProjectId));
    if (!foundProject) throw new Error("The Books project is missing");
    booksProject = foundProject;
    const relationOf = async (database: DatabaseRow, key: string): Promise<string> => {
      const property = await inTenantZero(() => cp.getPropertyByKey(database.id, key));
      if (!property) throw new Error(`${database.key ?? database.id} has no relation ${key}`);
      return property.id;
    };
    const link = (relationPropertyId: string, caller: ItemRow, target: ItemRow) =>
      inTenantZero(() => cp.createRelation({ relationPropertyId, callerItemId: caller.id, targetItemId: target.id }));
    const acme = await inTenantZero(() =>
      cp.createItem({ databaseId: databaseOf("companies").id, properties: { name: "Acme" } }),
    );
    booksEvent = await inTenantZero(() =>
      cp.createItem({ databaseId: databaseOf("events").id, properties: { name: "Books meeting", date: "2026-03-02" } }),
    );
    onBooksProject = await newFile({ name: "On the Books project", type: "pdf" });
    await link(await relationOf(projects, "company"), booksProject, acme);
    await link(await relationOf(databaseOf("events"), "project"), booksEvent, booksProject);
    await link(await relationOf(files, "projects"), onBooksProject, booksProject);
    await setModules({ books: false, movies: false, recipes: false });
  }, 180_000);

  afterEach(async () => {
    await setModules({ books: false, movies: false, recipes: false });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await runtimePool?.end();
    await rm(tmpBlobDir, { recursive: true, force: true });
  });

  describe("GET /api/items/:id?include=path", () => {
    it("answers the path of an item of a closed database as an item that does not exist, and serves it with books on", async () => {
      const missing = randomUUID();
      for (const include of ["path", "path,links,derived,automation"]) {
        const hidden = await call("GET", `/api/items/${dune.id}?include=${include}`);
        const absent = await call("GET", `/api/items/${missing}?include=${include}`);
        expect(hidden.status, include).toBe(404);
        expect(shapeOf(hidden, dune.id), include).toBe(shapeOf(absent, missing));
      }

      await setModules({ books: true });
      const shown = await call("GET", `/api/items/${dune.id}?include=path`);
      expect(shown.status).toBe(200);
      expect(pathBody.parse(shown.body).path?.map((entry) => entry.id)).toEqual([dune.id]);
    });

    it("answers the path of a page that the closed database's item hosts as an item that does not exist, and shows it with books on", async () => {
      await setModules({ books: true });
      const created = await call("POST", `/api/items/${dune.id}/page/subpages`, { title: "Notes" });
      expect(created.status).toBe(201);
      const page = subpagesBody.parse(created.body).pages[0]?.pageItemId;
      if (page === undefined) throw new Error("Missing created subpage");
      const pathOf = async (): Promise<(string | undefined)[]> => {
        const answer = await call("GET", `/api/items/${page}?include=path`);
        expect(answer.status).toBe(200);
        return pathBody.parse(answer.body).path?.map((entry) => entry.id) ?? [];
      };
      expect(await pathOf()).toEqual([dune.id, page]);

      await setModules({ books: false });
      const missing = randomUUID();
      const hidden = await call("GET", `/api/items/${page}?include=path`);
      const absent = await call("GET", `/api/items/${missing}?include=path`);
      expect(hidden.status).toBe(404);
      expect(shapeOf(hidden, page)).toBe(shapeOf(absent, missing));
    });
  });

  describe("GET /api/items/:id?include=path,links,derived", () => {
    it("leaves the system project of a closed database out of the links and derived values of a visible item, and shows it with books on", async () => {
      const reads = [
        { name: "an Event of the Books project", item: () => booksEvent, include: "path,links,derived" },
        { name: "a Files item on the Books project", item: () => onBooksProject, include: "path,links" },
      ];
      const read = async (item: ItemRow, include: string): Promise<string> => {
        const answer = await call("GET", `/api/items/${item.id}?include=${include}`);
        expect(answer.status).toBe(200);
        return JSON.stringify(answer.body);
      };

      for (const { name, item, include } of reads) {
        expect(await read(item(), include), name).not.toContain(booksProject.id);
      }

      await setModules({ books: true });
      for (const { name, item, include } of reads) {
        expect(await read(item(), include), name).toContain(booksProject.id);
      }
    });
  });

  describe("GET /api/items/:id/delete-impact", () => {
    const relatedOf = async (itemId: string) => {
      const answer = await call("GET", `/api/items/${itemId}/delete-impact`);
      expect(answer.status).toBe(200);
      return impactBody.parse(answer.body).related;
    };

    it("reports no Movies/TV item for a Person linked to one while movies is off, and the item with movies on", async () => {
      expect((await relatedOf(alice.id)).map((row) => row.databaseKey)).not.toContain("movies");

      await setModules({ movies: true });
      expect((await relatedOf(alice.id)).find((row) => row.databaseKey === "movies")?.count).toBe(1);
    });

    it("answers the impact of an item of a closed database as an item that does not exist, and serves it with books on", async () => {
      const missing = randomUUID();
      const hidden = await call("GET", `/api/items/${dune.id}/delete-impact`);
      const absent = await call("GET", `/api/items/${missing}/delete-impact`);
      expect(hidden.status).toBe(404);
      expect(shapeOf(hidden, dune.id)).toBe(shapeOf(absent, missing));

      await setModules({ books: true });
      expect((await call("GET", `/api/items/${dune.id}/delete-impact`)).status).toBe(200);
    });
  });

  describe("GET /api/blobs/:id", () => {
    /** Writes the blob into the item as a person does, with the app module of the item on. */
    async function patch(item: ItemRow, properties: Record<string, unknown>): Promise<void> {
      expect((await call("PATCH", `/api/items/${item.id}`, { properties, ifVersion: item.version })).status).toBe(200);
    }

    it("answers the cover of a Book as an unknown blob while books is off, also to a conditional or ranged request, and serves the image with books on", async () => {
      const blobId = await uploadBlob();
      await setModules({ books: true });
      const book = await inTenantZero(() =>
        cp.createItem({ databaseId: books.id, properties: { name: "Cover book" } }),
      );
      await patch(book, { coverOverride: { blobId }, coverSource: "userPhoto" });
      await setModules({ books: false });

      const unknown = await download(randomUUID());
      const hidden = await download(blobId);
      const conditional = await download(blobId, { "If-None-Match": "*" });
      const ranged = await download(blobId, { Range: "bytes=0-1" });

      expect(unknown.status).toBe(404);
      for (const answer of [hidden, conditional, ranged]) expect(answer).toEqual(unknown);

      await setModules({ books: true });
      const shown = await download(blobId);
      expect(shown.status).toBe(200);
    });

    it("serves the photo of a Recipe that an open Files item also references while recipes is off, and not once only the Recipe does", async () => {
      const blobId = await uploadBlob();
      await setModules({ recipes: true });
      await inTenantZero(() =>
        cp.createItem({ databaseId: recipes.id, properties: { name: "Soup", photo: { blobId } } }),
      );
      await setModules({ recipes: false });
      expect((await download(blobId)).status).toBe(404);

      const file = await inTenantZero(() =>
        cp.createItem({ databaseId: files.id, properties: { name: "soup.jpg", file: { blobId } } }),
      );
      expect((await download(blobId)).status).toBe(200);

      await inTenantZero(() => cp.softDeleteItem(files.id, file.id));
      // A trashed Files item can be restored, so it keeps holding the blob.
      expect((await download(blobId)).status).toBe(200);
    });
  });

  describe("the file name of GET /api/blobs/:id", () => {
    it("names a served blob after a Files item the person can see, never after a satellite, and after the lowest id with recipes on", async () => {
      const blobId = await uploadBlob();
      await setModules({ recipes: true });
      const recipe = await inTenantZero(() => cp.createItem({ databaseId: recipes.id, properties: { name: "Soup" } }));
      const [satellite, open] = [
        await newFile({ name: "first-written.jpg", file: { blobId } }),
        await newFile({ name: "second-written.jpg", file: { blobId } }),
      ].sort((a, b) => (a.id < b.id ? -1 : 1));
      if (satellite === undefined || open === undefined) throw new Error("Expected two Files items");
      // The item with the lower id only links to a Recipe, so it is the one a lookup by id alone would pick.
      await inTenantZero(() =>
        cp.createRelation({
          relationPropertyId: filesRecipeKey,
          callerItemId: satellite.id,
          targetItemId: recipe.id,
        }),
      );
      const filenameOf = async (): Promise<string | null> => {
        const answer = await download(blobId);
        expect(answer.status).toBe(200);
        return answer.disposition;
      };

      await setModules({ recipes: false });
      const hidden = await filenameOf();
      expect(hidden).toContain(`filename="${String(open.properties.name)}"`);
      expect(hidden).not.toContain(String(satellite.properties.name));

      await setModules({ recipes: true });
      expect(await filenameOf()).toContain(`filename="${String(satellite.properties.name)}"`);
    });
  });

  describe("the Library routes", () => {
    const routes = (id: string) =>
      [
        ["GET", `/api/items/${id}/cover-candidates`, undefined],
        ["POST", `/api/items/${id}/cover-candidates/refresh`, {}],
        ["POST", `/api/items/${id}/cover-candidates/0/select`, {}],
        ["POST", `/api/items/${id}/automation/retry`, {}],
      ] as const;

    it("answers every route with 404 for a Book while books is off, enqueues and downloads nothing, and answers as before with books on", async () => {
      await setModules({ books: true });
      const book = await inTenantZero(() => cp.createItem({ databaseId: books.id, properties: { name: "Probe" } }));
      expect((await call("POST", `/api/items/${book.id}/cover-candidates/refresh`, {})).status).toBe(202);
      await storeCoverCandidates();
      await setModules({ books: false });
      const missing = randomUUID();
      // The candidate's host resolves to a private address, so a select that reaches the download is refused with a
      // 400 on `index` and no image is fetched; the lookups of the stub show whether the download was reached.
      const dns = stubDnsLookup({ "covers.example.test": ["10.0.0.1"] });
      try {
        for (const [index, [method, path, body]] of routes(book.id).entries()) {
          const hidden = await call(method, path, body);
          const absent = await call(method, routes(missing)[index]?.[1] ?? "", body);
          expect(hidden.status, path).toBe(404);
          expect(shapeOf(hidden, book.id), path).toBe(shapeOf(absent, missing));
        }
        expect(dns.calls).toEqual([]);
        expect(await queuedJobs(book.id)).toBe(0);

        await setModules({ books: true });
        expect((await call("GET", `/api/items/${book.id}/cover-candidates`)).status).toBe(200);
        expect((await call("POST", `/api/items/${book.id}/cover-candidates/refresh`, {})).status).toBe(202);
        expect((await call("POST", `/api/items/${book.id}/automation/retry`, {})).status).toBe(202);
        expect((await call("POST", `/api/items/${book.id}/cover-candidates/0/select`, {})).status).toBe(400);
        expect(dns.calls).toEqual(["covers.example.test"]);
      } finally {
        dns.restore();
      }
    });
  });
});
