import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ValidationError } from "../../errors.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "../../testSupport/projectTreeFixtures.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  createTranscriptRecord,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../../testSupport/testDb.js";
import { createTranscriptListRouteHandler } from "../transcriptionRouteHandlers.js";

// Seeding the system databases of two tenants is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 180_000;

let admin: Pool;
let runtime: Pool;
let mine: ProjectTreeWorld;
let theirs: ProjectTreeWorld;

const sorted = (ids: Iterable<string>): string[] => [...ids].sort();

/** A transcript related to `projectId` through `Transcripts.project`, written as the pipeline leaves it. */
async function newTranscript(world: ProjectTreeWorld, projectId: string | null): Promise<string> {
  const transcript = await world.run(() =>
    createTranscriptRecord(runtime, world.databaseId("transcripts"), { name: "Transcript", status: "done" }),
  );
  if (projectId !== null) await world.link("transcripts", "project", transcript.id, projectId);
  return transcript.id;
}

/** The ids `GET /api/transcripts` lists for the query, one page of at most 200. */
async function listIds(world: ProjectTreeWorld, query: string): Promise<string[]> {
  const answer = await world.run(() =>
    createTranscriptListRouteHandler(runtime)({
      req: { url: `/api/transcripts?limit=200&${query}` },
      identity: { user: { locale: "en" } },
    }),
  );
  expect(answer.status).toBe(200);
  const body: unknown = JSON.parse(JSON.stringify(answer.body));
  if (typeof body !== "object" || body === null || !("transcripts" in body) || !Array.isArray(body.transcripts))
    throw new Error("The list answered no transcripts");
  return sorted(
    body.transcripts.map((row: unknown) => {
      if (typeof row !== "object" || row === null || !("id" in row) || typeof row.id !== "string")
        throw new Error("A listed transcript has no id");
      return row.id;
    }),
  );
}

describe("GET /api/transcripts with a project and its subprojects", () => {
  beforeAll(async () => {
    admin = getTestPool();
    runtime = await createRuntimeRolePool(admin, "alldots_data", { max: 8 });
    await resetDatabase(admin);
    mine = await createProjectTreeWorld(runtime, await createTestTenant(admin));
    theirs = await createProjectTreeWorld(runtime, await createTestTenant(admin));
    for (const world of [mine, theirs]) await setAppModulesForTest(runtime, world.tenantId, { transcripts: true });
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await runtime.end();
    await admin.end();
  });

  // A value appended to `includeSubprojects=`: the last three make the parameter occur twice.
  const refusedValues = [
    ["yes"],
    ["TRUE"],
    ["False"],
    ["1"],
    [""],
    ["true&includeSubprojects=false"],
    ["true&includeSubprojects=true"],
    ["true&includeSubprojects=1"],
  ];

  it.each(refusedValues)("refuses includeSubprojects=%j with a 400 naming the field", async (value) => {
    const answer = mine.run(() =>
      createTranscriptListRouteHandler(runtime)({
        req: { url: `/api/transcripts?projectId=${randomUUID()}&includeSubprojects=${value}` },
        identity: { user: { locale: "en" } },
      }),
    );
    await expect(answer).rejects.toBeInstanceOf(ValidationError);
    await expect(answer).rejects.toMatchObject({ details: { field: "includeSubprojects" } });
  });

  it.each(refusedValues)("refuses includeSubprojects=%j on a list without projectId all the same", async (value) => {
    const answer = mine.run(() =>
      createTranscriptListRouteHandler(runtime)({
        req: { url: `/api/transcripts?includeSubprojects=${value}` },
        identity: { user: { locale: "en" } },
      }),
    );
    await expect(answer).rejects.toBeInstanceOf(ValidationError);
    await expect(answer).rejects.toMatchObject({ details: { field: "includeSubprojects" } });
  });

  it("lists the transcripts of the project and of its subprojects at every depth by default, and of a subproject only its own", async () => {
    const chain = await mine.newChain(4);
    const transcripts: string[] = [];
    for (const project of chain) transcripts.push(await newTranscript(mine, project));
    const outside = await newTranscript(mine, await mine.newProject());
    await newTranscript(mine, null);

    for (const [depth, project] of chain.entries()) {
      const listed = await listIds(mine, `projectId=${project}`);
      expect(listed, `the list of level ${depth + 1}`).toEqual(sorted(transcripts.slice(depth)));
      expect(listed).not.toContain(outside);
    }
    expect(await listIds(mine, `projectId=${chain[0]}&includeSubprojects=true`)).toEqual(sorted(transcripts));
  });

  it("lists only the project's own transcripts with includeSubprojects=false", async () => {
    const [parent, child] = await mine.newChain(2);
    const own = await newTranscript(mine, parent!);
    await newTranscript(mine, child!);
    expect(await listIds(mine, `projectId=${parent}&includeSubprojects=false`)).toEqual([own]);
  });

  it("equals the own transcripts of the project plus the own transcripts of every descendant", async () => {
    // Two branches below the project: P > A > B and P > C.
    const [parent, a, b] = await mine.newChain(3);
    const c = await mine.newProject();
    await mine.setParent(c, parent!);
    const expected = new Set<string>();
    for (const project of [parent!, a!, b!, c]) {
      expected.add(await newTranscript(mine, project));
      expected.add(await newTranscript(mine, project));
    }
    const wide = await listIds(mine, `projectId=${parent}`);
    expect(wide).toEqual(sorted(expected));
    expect(wide).toHaveLength(8);
    const own = await listIds(mine, `projectId=${parent}&includeSubprojects=false`);
    expect(own).toHaveLength(2);
    const below: string[] = [];
    for (const project of [a!, b!, c])
      below.push(...(await listIds(mine, `projectId=${project}&includeSubprojects=false`)));
    expect(wide).toEqual(sorted(new Set([...own, ...below])));
  });

  it("leaves out a trashed subproject and everything below it, and takes them back on restore", async () => {
    const [top, middle, bottom] = await mine.newChain(3);
    const all = sorted([
      await newTranscript(mine, top!),
      await newTranscript(mine, middle!),
      await newTranscript(mine, bottom!),
    ]);
    expect(await listIds(mine, `projectId=${top}`)).toEqual(all);

    await mine.trash(middle!);
    expect(await listIds(mine, `projectId=${top}`)).toHaveLength(1);

    await mine.restore(middle!);
    expect(await listIds(mine, `projectId=${top}`)).toEqual(all);
  });

  it("lists the live subprojects' transcripts of a trashed project, and none of its own", async () => {
    // The walk starts at the project asked for even when it is trashed (as the subtree filter does); its own edge is
    // not live, so only the live projects below it contribute.
    const [parent, child] = await mine.newChain(2);
    await newTranscript(mine, parent!);
    const below = await newTranscript(mine, child!);
    await mine.trash(parent!);
    expect(await listIds(mine, `projectId=${parent}`)).toEqual([below]);
    expect(await listIds(mine, `projectId=${parent}&includeSubprojects=false`)).toEqual([]);
    await mine.restore(parent!);
  });

  it("follows a move of a subproject", async () => {
    const oldParent = await mine.newProject();
    const newParent = await mine.newProject();
    const moved = await mine.newProject();
    const transcript = await newTranscript(mine, moved);
    await mine.setParent(moved, oldParent);
    expect(await listIds(mine, `projectId=${oldParent}`)).toEqual([transcript]);
    await mine.setParent(moved, newParent);
    expect(await listIds(mine, `projectId=${oldParent}`)).toEqual([]);
    expect(await listIds(mine, `projectId=${newParent}`)).toEqual([transcript]);
  });

  it("lists nothing for a project of another tenant, as for an id that does not exist", async () => {
    const [theirParent, theirChild] = await theirs.newChain(2);
    const theirTranscript = await newTranscript(theirs, theirChild!);
    expect(await listIds(theirs, `projectId=${theirParent}`)).toEqual([theirTranscript]);
    for (const query of ["", "&includeSubprojects=true", "&includeSubprojects=false"]) {
      expect(await listIds(mine, `projectId=${theirParent}${query}`)).toEqual([]);
      expect(await listIds(mine, `projectId=${randomUUID()}${query}`)).toEqual([]);
    }
  });
});
