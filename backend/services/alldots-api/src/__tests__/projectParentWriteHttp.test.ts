import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import { createProjectTreeWorld, type ProjectTreeWorld } from "@alldots/data/testSupport/projectTreeFixtures";
import { createUser, hashPassword, loadFullModuleRegistry, LocalFsBlobStorageWriter } from "@alldots/data";
import { createDispatcher } from "../app.js";

// A write of a project's parent over HTTP, as the mobile app sends it: `PUT /api/items/:id/relations/parent` (the
// child's own side, one atomic `relation.set`) and `PUT /api/items/:id/relations/subprojects/:childId` (the parent's
// side, `relation.put`). The guard's refusals are asserted as the client reads them, from `error.details.code`. Tenants
// and projects are written through the choke point (`createProjectTreeWorld`), the writes under test go over HTTP on
// the runtime role, so row-level security applies to every request.

const PASSWORD = "s3cret-password";
// Seeding the system databases of two tenants is the slow part of this file.
const SEEDING_HOOK_TIMEOUT_MS = 180_000;
/** The deepest tree the contract allows (`details.maxDepth` of `projectDepthExceeded`), root = level 1. */
const MAX_TREE_DEPTH = 10;

const moduleRegistry = await loadFullModuleRegistry();

/** The reasons the mobile app maps from `error.details.code`: the whole contract of the guard's refusals. */
type RefusalCode = "projectParentSelf" | "projectSystemNotNestable" | "projectParentCycle" | "projectDepthExceeded";
const REFUSAL_CODES: readonly RefusalCode[] = [
  "projectParentSelf",
  "projectSystemNotNestable",
  "projectParentCycle",
  "projectDepthExceeded",
];

const flatDetails = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));
const errorBody = z.object({ error: z.object({ code: z.string(), details: flatDetails.optional() }) });
const edgeBody = z.object({
  id: z.string(),
  relationDefinitionId: z.string(),
  itemA: z.string(),
  itemB: z.string(),
  metadata: z.record(z.string(), z.unknown()),
});
const itemRead = z
  .object({
    id: z.string(),
    relations: z.record(z.string(), z.array(z.object({ id: z.string() }).passthrough())).optional(),
  })
  .passthrough();

interface Answer {
  status: number;
  body: unknown;
}

interface Tenant {
  headers: { Authorization: string };
  world: ProjectTreeWorld;
}

let admin: Pool;
let runtime: Pool;
let server: Server;
let base: string;
let storageDir: string;
let mine: Tenant;
let theirs: Tenant;

async function send(method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<Answer> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text === "" ? null : JSON.parse(text) };
}

const call = (tenant: Tenant, method: string, path: string, body?: unknown): Promise<Answer> =>
  send(method, path, tenant.headers, body);

/** The child's own side: one `relation.set`, a project that has a parent gets this one instead, `null` clears it. */
const setParent = (tenant: Tenant, childId: string, parentId: string | null): Promise<Answer> =>
  call(tenant, "PUT", `/api/items/${childId}/relations/parent`, { targetItemId: parentId });

/** The parent's side: one `relation.put` of the edge, which replaces nothing. */
const addSubproject = (tenant: Tenant, parentId: string, childId: string): Promise<Answer> =>
  call(tenant, "PUT", `/api/items/${parentId}/relations/subprojects/${childId}`, {});

/** The child's own side, `relation.put`: it does not replace a parent the child has. */
const putParent = (tenant: Tenant, childId: string, parentId: string): Promise<Answer> =>
  call(tenant, "PUT", `/api/items/${childId}/relations/parent/${parentId}`, {});

/** The ids one project's relation property lists, read as a client reads the item (`GET /api/items/:id`). */
async function relationOnTheWire(tenant: Tenant, itemId: string, key: "parent" | "subprojects"): Promise<string[]> {
  const read = await call(tenant, "GET", `/api/items/${itemId}?include=relations&relations.${key}=`);
  expect(read.status).toBe(200);
  return (itemRead.parse(read.body).relations?.[key] ?? []).map((target) => target.id).sort();
}

/** What a refused answer must carry for the mobile app: HTTP 400, `validation_failed`, and `details.code` and its extras. */
function expectRefusal(answer: Answer, code: RefusalCode, details: Record<string, string | number>): void {
  expect(answer.status).toBe(400);
  const body = errorBody.parse(answer.body);
  expect(body.error.code).toBe("validation_failed");
  expect(body.error.details).toEqual({ code, ...details });
}

/**
 * What the second parent of a project answers: HTTP 409 `cardinality_violation`, the generic details of that code
 * (the attempted edge, parent as item A) and no `details.code`, so the client does not read it as a refusal of the guard.
 */
function expectCardinalityConflict(answer: Answer, attemptedParent: string, child: string): void {
  expect(answer.status).toBe(409);
  const { error } = errorBody.parse(answer.body);
  expect(error.code).toBe("cardinality_violation");
  expect(error.details).toMatchObject({ cardinality: "one_to_many", itemA: attemptedParent, itemB: child });
  expect(error.details).not.toHaveProperty("code");
}

/** The stored state of the projects a case names, and of the whole tree relation of the tenant. */
async function snapshot(tenant: Tenant, projectIds: readonly string[]) {
  return {
    edges: await tenant.world.edgeCount(),
    parents: await Promise.all(projectIds.map((id) => tenant.world.parentOf(id))),
    children: await Promise.all(projectIds.map((id) => tenant.world.subprojectsOf(id))),
  };
}

/** What a target that is no item of the caller's tenant answers: a validation error of `targetItemId`, never a 404. */
function expectUnknownTarget(answer: Answer): void {
  expect(answer.status).toBe(400);
  expect(errorBody.parse(answer.body).error).toEqual({ code: "validation_failed", details: { field: "targetItemId" } });
}

/** An answer with the ids the request named replaced, so two requests that differ only by id can be compared. */
function withoutIds(answer: Answer, ids: readonly string[]): Answer {
  let text = JSON.stringify(answer.body);
  for (const id of ids) text = text.replaceAll(id, "<id>");
  return { status: answer.status, body: JSON.parse(text) };
}

async function signIn(tenantId: string): Promise<Tenant> {
  const email = `${randomUUID()}@example.com`;
  await createUser(admin, { tenantId, email, passwordHash: await hashPassword(PASSWORD), locale: "en" });
  const loggedIn = await send("POST", "/api/auth/login", {}, { email, password: PASSWORD, platform: "ios" });
  expect(loggedIn.status).toBe(200);
  const { token } = z.object({ token: z.string() }).parse(loggedIn.body);
  return { headers: { Authorization: `Bearer ${token}` }, world: await createProjectTreeWorld(runtime, tenantId) };
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  runtime = await createRuntimeRolePool(admin, "alldots_data");
  storageDir = join(tmpdir(), `alldots-project-parent-write-${randomUUID()}`);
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
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
  base = `http://127.0.0.1:${address.port}`;

  mine = await signIn(await createTestTenant(admin));
  theirs = await signIn(await createTestTenant(admin));
}, SEEDING_HOOK_TIMEOUT_MS);

afterAll(async () => {
  const failures: unknown[] = [];
  for (const close of [
    // A failed `beforeAll` leaves what it did not reach unset; closing only what exists keeps that failure visible.
    async () => {
      if (server?.listening) {
        await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      }
    },
    async () => runtime?.end(),
    async () => admin?.end(),
    () => rm(storageDir, { recursive: true, force: true }),
  ]) {
    try {
      await close();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, "Closing the project parent write test failed");
});

describe("PUT /api/items/:id/relations/parent and the subprojects side", () => {
  describe("a legal write", () => {
    it("gives a project without a parent its first one, answers the edge, and a following GET shows the parent from both sides", async () => {
      const parent = await mine.world.newProject();
      const child = await mine.world.newProject();
      const edgesBefore = await mine.world.edgeCount();

      const answer = await setParent(mine, child, parent);

      expect(answer.status).toBe(200);
      // Stored edge: item A is the parent, item B the child.
      expect(edgeBody.parse(answer.body)).toMatchObject({ itemA: parent, itemB: child });
      expect(await relationOnTheWire(mine, child, "parent")).toEqual([parent]);
      expect(await relationOnTheWire(mine, parent, "subprojects")).toEqual([child]);
      expect(await mine.world.edgeCount()).toBe(edgesBefore + 1);
    });

    it("replaces the parent a project has with the new one in the same write", async () => {
      const [oldParent, newParent, child] = [
        await mine.world.newProject(),
        await mine.world.newProject(),
        await mine.world.newProject(),
      ];
      await mine.world.setParent(child, oldParent);
      const edgesBefore = await mine.world.edgeCount();

      const answer = await setParent(mine, child, newParent);

      expect(answer.status).toBe(200);
      expect(edgeBody.parse(answer.body)).toMatchObject({ itemA: newParent, itemB: child });
      expect(await relationOnTheWire(mine, child, "parent")).toEqual([newParent]);
      expect(await relationOnTheWire(mine, newParent, "subprojects")).toEqual([child]);
      expect(await relationOnTheWire(mine, oldParent, "subprojects")).toEqual([]);
      expect(await mine.world.edgeCount()).toBe(edgesBefore);
    });

    it("moves a project together with its own subprojects, which keep their parent", async () => {
      const [target, mover, grandchild] = [
        await mine.world.newProject(),
        await mine.world.newProject(),
        await mine.world.newProject(),
      ];
      await mine.world.setParent(grandchild, mover);

      expect((await setParent(mine, mover, target)).status).toBe(200);

      expect(await relationOnTheWire(mine, mover, "parent")).toEqual([target]);
      expect(await relationOnTheWire(mine, grandchild, "parent")).toEqual([mover]);
      expect(await relationOnTheWire(mine, target, "subprojects")).toEqual([mover]);
    });

    it("clears the parent when the target is null, and a following GET shows a project without one", async () => {
      const [parent, child] = await mine.world.newChain(2);
      const edgesBefore = await mine.world.edgeCount();

      const answer = await setParent(mine, child!, null);

      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({ deleted: true });
      expect(await relationOnTheWire(mine, child!, "parent")).toEqual([]);
      expect(await relationOnTheWire(mine, parent!, "subprojects")).toEqual([]);
      expect(await mine.world.edgeCount()).toBe(edgesBefore - 1);
    });

    it("writes the same edge from the parent's side, and a following GET shows the parent from both sides", async () => {
      const parent = await mine.world.newProject();
      const child = await mine.world.newProject();
      const edgesBefore = await mine.world.edgeCount();

      const answer = await addSubproject(mine, parent, child);

      expect(answer.status).toBe(200);
      expect(edgeBody.parse(answer.body)).toMatchObject({ itemA: parent, itemB: child });
      expect(await relationOnTheWire(mine, child, "parent")).toEqual([parent]);
      expect(await relationOnTheWire(mine, parent, "subprojects")).toEqual([child]);
      expect(await mine.world.edgeCount()).toBe(edgesBefore + 1);
    });

    it("accepts a tree of exactly the deepest allowed height, written one level at a time over HTTP", async () => {
      const chain = await mine.world.newChain(MAX_TREE_DEPTH - 1);
      const last = await mine.world.newProject();

      const answer = await setParent(mine, last, chain.at(-1)!);

      expect(answer.status).toBe(200);
      expect(await relationOnTheWire(mine, last, "parent")).toEqual([chain.at(-1)]);
    });
  });

  describe("a refusal of the guard", () => {
    interface RefusalCase {
      name: string;
      code: RefusalCode;
      /**
       * Builds the stored tree, the child without a parent, and names the edge the write attempts, with the details
       * the refusal carries besides its code.
       */
      arrange(tenant: Tenant): Promise<{ parent: string; child: string; details: Record<string, string | number> }>;
      /** The refused child can have a parent already (a system project cannot). */
      childMayHaveAParent: boolean;
    }

    const refusalCases: readonly RefusalCase[] = [
      {
        name: "a project under itself",
        code: "projectParentSelf",
        childMayHaveAParent: true,
        async arrange(tenant) {
          const project = await tenant.world.newProject();
          return { parent: project, child: project, details: {} };
        },
      },
      {
        name: "a system project as the parent",
        code: "projectSystemNotNestable",
        childMayHaveAParent: true,
        async arrange(tenant) {
          const system = await tenant.world.newSystemProject();
          return { parent: system, child: await tenant.world.newProject(), details: { projectId: system } };
        },
      },
      {
        name: "a system project as the child",
        code: "projectSystemNotNestable",
        childMayHaveAParent: false,
        async arrange(tenant) {
          const system = await tenant.world.newSystemProject();
          return { parent: await tenant.world.newProject(), child: system, details: { projectId: system } };
        },
      },
      {
        name: "a parent below the child",
        code: "projectParentCycle",
        childMayHaveAParent: true,
        async arrange(tenant) {
          const chain = await tenant.world.newChain(3);
          return { parent: chain[2]!, child: chain[0]!, details: {} };
        },
      },
      {
        name: "a tree deeper than the deepest allowed",
        code: "projectDepthExceeded",
        childMayHaveAParent: true,
        async arrange(tenant) {
          const chain = await tenant.world.newChain(MAX_TREE_DEPTH);
          return {
            parent: chain[MAX_TREE_DEPTH - 1]!,
            child: await tenant.world.newProject(),
            details: { maxDepth: MAX_TREE_DEPTH },
          };
        },
      },
    ];

    it("covers every reason the mobile app maps from details.code", () => {
      expect([...new Set(refusalCases.map((refusalCase) => refusalCase.code))].sort()).toEqual(
        [...REFUSAL_CODES].sort(),
      );
    });

    interface Entry {
      name: string;
      /** `details.field` of the refusal: the property the write named. */
      field: string;
      write(tenant: Tenant, parent: string, child: string): Promise<Answer>;
    }

    const entries: readonly Entry[] = [
      {
        name: "the child's side (PUT .../relations/parent)",
        field: "parent",
        write: (tenant, parent, child) => setParent(tenant, child, parent),
      },
      {
        name: "the parent's side (PUT .../relations/subprojects/:childId)",
        field: "subprojects",
        write: (tenant, parent, child) => addSubproject(tenant, parent, child),
      },
    ];

    describe.each(entries)("written from $name", (entry) => {
      it.each(refusalCases)(
        "refuses $name with $code, as HTTP 400 validation_failed, and stores nothing",
        async (refusalCase) => {
          const { parent, child, details } = await refusalCase.arrange(mine);
          const before = await snapshot(mine, [parent, child]);

          const answer = await entry.write(mine, parent, child);

          expectRefusal(answer, refusalCase.code, { field: entry.field, ...details });
          expect(await snapshot(mine, [parent, child])).toEqual(before);
          // The client reads the same from the wire: the project the write named still has no parent.
          expect(await relationOnTheWire(mine, child, "parent")).toEqual([]);
          expect(await relationOnTheWire(mine, parent, "subprojects")).toEqual([]);
        },
      );
    });

    describe("a refused move of a project that has a parent", () => {
      it.each(refusalCases.filter((refusalCase) => refusalCase.childMayHaveAParent))(
        "keeps the old parent when $name is refused with $code",
        async (refusalCase) => {
          const { parent, child, details } = await refusalCase.arrange(mine);
          const oldParent = await mine.world.newProject();
          await mine.world.setParent(child, oldParent);
          const before = await snapshot(mine, [parent, child, oldParent]);

          // `relation.set` deletes the old edge before it inserts the new one: a refusal must roll that back.
          const answer = await setParent(mine, child, parent);

          expectRefusal(answer, refusalCase.code, { field: "parent", ...details });
          expect(await snapshot(mine, [parent, child, oldParent])).toEqual(before);
          expect(await mine.world.parentOf(child)).toBe(oldParent);
          expect(await relationOnTheWire(mine, child, "parent")).toEqual([oldParent]);
          expect(await relationOnTheWire(mine, oldParent, "subprojects")).toEqual([child]);
        },
      );
    });
  });

  describe("the set of the parent's side", () => {
    it("is refused as a property that holds many children, so the parent's side is written one edge at a time", async () => {
      const [parent, child] = [await mine.world.newProject(), await mine.world.newProject()];
      const edgesBefore = await mine.world.edgeCount();

      const answer = await call(mine, "PUT", `/api/items/${parent}/relations/subprojects`, { targetItemId: child });

      expect(answer.status).toBe(400);
      expect(errorBody.parse(answer.body).error).toEqual({
        code: "validation_failed",
        details: { field: "propertyKey" },
      });
      expect(await mine.world.edgeCount()).toBe(edgesBefore);
      expect(await mine.world.subprojectsOf(parent)).toEqual([]);
    });
  });

  describe("a second parent", () => {
    it("is refused as the cardinality conflict (HTTP 409, its own code, no guard code) when put on the child's own side", async () => {
      const [first, second, child] = [
        await mine.world.newProject(),
        await mine.world.newProject(),
        await mine.world.newProject(),
      ];
      await mine.world.setParent(child, first);
      const before = await snapshot(mine, [first, second, child]);

      const answer = await putParent(mine, child, second);

      expectCardinalityConflict(answer, second, child);
      expect(await snapshot(mine, [first, second, child])).toEqual(before);
      expect(await relationOnTheWire(mine, child, "parent")).toEqual([first]);
      expect(await relationOnTheWire(mine, second, "subprojects")).toEqual([]);
    });

    it("is refused as the cardinality conflict when put from the second parent's side", async () => {
      const [first, second, child] = [
        await mine.world.newProject(),
        await mine.world.newProject(),
        await mine.world.newProject(),
      ];
      await mine.world.setParent(child, first);
      const before = await snapshot(mine, [first, second, child]);

      const answer = await addSubproject(mine, second, child);

      expectCardinalityConflict(answer, second, child);
      expect(await snapshot(mine, [first, second, child])).toEqual(before);
      expect(await relationOnTheWire(mine, child, "parent")).toEqual([first]);
      expect(await relationOnTheWire(mine, second, "subprojects")).toEqual([]);
    });

    it("is not a conflict when the write is the set of the child's side, which replaces the first parent", async () => {
      const [first, second, child] = [
        await mine.world.newProject(),
        await mine.world.newProject(),
        await mine.world.newProject(),
      ];
      await mine.world.setParent(child, first);

      expect((await setParent(mine, child, second)).status).toBe(200);

      expect(await relationOnTheWire(mine, child, "parent")).toEqual([second]);
    });
  });

  describe("another tenant and a missing sign-in", () => {
    it("answers a project of another tenant like an id that exists nowhere, from the child's side", async () => {
      const [parent, child] = [await mine.world.newProject(), await mine.world.newProject()];
      const own = await theirs.world.newProject();
      const before = await snapshot(mine, [parent, child]);
      const ownBefore = await snapshot(theirs, [own]);
      const missing = randomUUID();

      const foreign = await setParent(theirs, child, own);
      const absent = await setParent(theirs, missing, own);

      expect(foreign.status).toBe(404);
      expect(errorBody.parse(foreign.body).error.code).toBe("not_found");
      expect(withoutIds(foreign, [child, own])).toEqual(withoutIds(absent, [missing, own]));
      expect(await snapshot(mine, [parent, child])).toEqual(before);
      expect(await snapshot(theirs, [own])).toEqual(ownBefore);
    });

    it("answers a project of another tenant like an id that exists nowhere, from the parent's side", async () => {
      const [parent, child] = [await mine.world.newProject(), await mine.world.newProject()];
      const own = await theirs.world.newProject();
      const before = await snapshot(mine, [parent, child]);
      const ownBefore = await snapshot(theirs, [own]);
      const missing = randomUUID();

      const foreign = await addSubproject(theirs, parent, own);
      const absent = await addSubproject(theirs, missing, own);

      expect(foreign.status).toBe(404);
      expect(errorBody.parse(foreign.body).error.code).toBe("not_found");
      expect(withoutIds(foreign, [parent, own])).toEqual(withoutIds(absent, [missing, own]));
      expect(await snapshot(mine, [parent, child])).toEqual(before);
      expect(await snapshot(theirs, [own])).toEqual(ownBefore);
    });

    it("answers a parent of another tenant like a parent that exists nowhere, so a project of the caller cannot be put under it", async () => {
      const foreignParent = await mine.world.newProject();
      const own = await theirs.world.newProject();
      const before = await snapshot(mine, [foreignParent]);
      const missing = randomUUID();

      const foreign = await setParent(theirs, own, foreignParent);
      const absent = await setParent(theirs, own, missing);

      expectUnknownTarget(foreign);
      expect(withoutIds(foreign, [foreignParent, own])).toEqual(withoutIds(absent, [missing, own]));
      expect(await theirs.world.parentOf(own)).toBeNull();
      expect(await snapshot(mine, [foreignParent])).toEqual(before);
    });

    it("answers a child of another tenant like a child that exists nowhere, so it cannot be put under a project of the caller", async () => {
      const foreignChild = await mine.world.newProject();
      const own = await theirs.world.newProject();
      const before = await snapshot(mine, [foreignChild]);
      const missing = randomUUID();

      const foreign = await addSubproject(theirs, own, foreignChild);
      const absent = await addSubproject(theirs, own, missing);

      expectUnknownTarget(foreign);
      expect(withoutIds(foreign, [foreignChild, own])).toEqual(withoutIds(absent, [missing, own]));
      expect(await theirs.world.subprojectsOf(own)).toEqual([]);
      expect(await snapshot(mine, [foreignChild])).toEqual(before);
    });

    it("lets the other tenant write the same edges on its own projects, from either side", async () => {
      const [parent, viaParentSide, viaChildSide] = [
        await theirs.world.newProject(),
        await theirs.world.newProject(),
        await theirs.world.newProject(),
      ];

      expect((await addSubproject(theirs, parent, viaParentSide)).status).toBe(200);
      expect((await setParent(theirs, viaChildSide, parent)).status).toBe(200);

      expect(await relationOnTheWire(theirs, parent, "subprojects")).toEqual([viaParentSide, viaChildSide].sort());
    });

    it("answers a write without a sign-in 401 whether the project exists or not, and stores nothing", async () => {
      const [parent, child] = [await mine.world.newProject(), await mine.world.newProject()];
      const before = await snapshot(mine, [parent, child]);
      const missing = randomUUID();

      const withoutSignIn: Record<string, string>[] = [{}, { Authorization: "Bearer not-a-session-token" }];
      for (const headers of withoutSignIn) {
        const real = await send("PUT", `/api/items/${child}/relations/parent`, headers, { targetItemId: parent });
        const absent = await send("PUT", `/api/items/${missing}/relations/parent`, headers, { targetItemId: parent });
        const fromParent = await send("PUT", `/api/items/${parent}/relations/subprojects/${child}`, headers, {});

        expect(real).toEqual({ status: 401, body: { error: { code: "unauthorized" } } });
        expect(fromParent).toEqual({ status: 401, body: { error: { code: "unauthorized" } } });
        expect(withoutIds(real, [child, parent])).toEqual(withoutIds(absent, [missing, parent]));
      }
      expect(await snapshot(mine, [parent, child])).toEqual(before);
    });
  });
});
