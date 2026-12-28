import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { runInTenant } from "@alldots/shared";
import type { Pool, PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { APP_MODULES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createGetAppModulesRouteHandler } from "../appModules/appModulesRoutes.js";
import { setAppModules } from "../appModules/appModulesStore.js";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import { createUser } from "../auth/usersStore.js";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { createRelationWithClient } from "../chokePoint/relationOps.js";
import type { CustomRouteResult } from "../customRoute.js";
import { withTransaction } from "../db/pool.js";
import { ForbiddenError, NotFoundError } from "../errors.js";
import { ensureItemAutomation } from "../library/itemAutomationStore.js";
import { seedSystem } from "../seed/seedSystem.js";
import { setSelfPersonId } from "../selfPerson.js";
import { actWhileHeld } from "../testSupport/lockWaitFixtures.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../testSupport/testDb.js";
import { createTranscriptRecord, type TranscriptSegmentRecord } from "../testSupport/transcriptFixtures.js";
import { createTranscriptGetTool, createTranscriptSegmentGetTool } from "../transcription/transcriptAgentTools.js";
import { transcriptionJobKey, transcriptionSourceLink } from "../transcription/transcriptionJob.js";
import {
  createCreateTranscriptionRouteHandler,
  createEventTranscriptActionItemsRouteHandler,
  createRerunTranscriptionRouteHandler,
  createTranscriptActionItemStateRouteHandler,
  createTranscriptActionItemTaskRemoveRouteHandler,
  createTranscriptActionItemTaskRouteHandler,
  createTranscriptDeleteRouteHandler,
  createTranscriptDetailRouteHandler,
  createTranscriptListRouteHandler,
  createTranscriptSpeakerAssignRouteHandler,
  createTranscriptSpeakerCandidatesRouteHandler,
  createTranscriptSpeakersRouteHandler,
  createTranscriptSummariesRouteHandler,
} from "../transcription/transcriptionRouteHandlers.js";

// The `transcripts` app module closes the Transcripts database. Every custom route of the transcripts answers 404 while
// it is off, before it reads or writes anything, and the two agent tools answer as for a transcript that does not
// exist. Each case builds the transcript while the app module is on (the route that adds the world's task needs it),
// switches it off through the production write, and compares what the route answers, what it answers for an id that
// names nothing, and what is stored before and after. The gates hold the switch rows until the route commits, which the
// last cases show against a `PATCH` that has not committed. The routes also leave out what another app module hides: the
// satellites of a disabled Books, Movies or Recipes are no project, no source and no file of a transcript.

pinServerDay("2026-09-01");

const SEEDING_TEST_TIMEOUT_MS = 180_000;
const USER_ID = "7c0e2f6a-58a1-4d0e-9d55-2f1c6f7c9b01";
const TITLE = "Quarterly pricing meeting";
const NOTES_TEXT = "Private notes about the client's budget";
const EVENT_NAME = "Pricing review with the client";
const RECORDED_AT = "2026-10-16T08:00:00.000Z";

const SEGMENTS: TranscriptSegmentRecord[] = [
  { speaker: "SPEAKER_00", text: "Let us start with the pricing.", startsAt: 0, endsAt: 2 },
  { speaker: "SPEAKER_01", text: "I will send the revised offer.", startsAt: 2.5, endsAt: 5 },
  { speaker: "SPEAKER_02", text: "I will call the supplier.", startsAt: 5.5, endsAt: 7 },
];

const MEETING_NOTES = {
  title: TITLE,
  summary: "{SPEAKER_01} sends the revised offer.",
  shortSummary: "{SPEAKER_01} sends the revised offer.",
  decisions: ["{SPEAKER_00} keeps the price."],
  actionItems: [
    { text: "Send the revised offer", ownerSpeaker: "SPEAKER_01", due: "2026-10-23", startsAt: 2.5 },
    { text: "Book the room", ownerSpeaker: null, due: null, startsAt: null },
    { text: "Review the budget", ownerSpeaker: "SPEAKER_00", due: null, startsAt: 1 },
    { text: "Call the supplier", ownerSpeaker: "SPEAKER_02", due: null, startsAt: 5.5 },
  ],
};

/** What a closed route may not tell: the title, the person's notes, the Event's name and the speakers' words. */
const SECRET_TEXTS = [TITLE, NOTES_TEXT, EVENT_NAME, ...SEGMENTS.map(({ text }) => text)];

const identity = { user: { id: USER_ID, locale: "en" } };

const transcriptListSchema = z.object({ transcripts: z.array(z.object({ id: z.string() }).passthrough()) });
const detailSchema = z.object({ displayName: z.string().nullable(), segments: z.array(z.unknown()) }).passthrough();
const speakersSchema = z.object({ speakers: z.array(z.object({ speaker: z.string() })) });
const speakerSchema = z.object({ speaker: z.string(), personId: z.string().nullable() });
const stateSchema = z.object({ actionItemId: z.number(), state: z.string().nullable() });
const taskSchema = z.object({ taskId: z.string() });
const proposalsSchema = z.array(z.object({ transcriptId: z.string(), actionItemId: z.number() }).passthrough());
const summariesSchema = z.record(z.string(), z.object({ count: z.number(), doneCount: z.number() }));
const appModulesSchema = z.object({ modules: z.array(z.object({ key: z.string(), enabled: z.boolean() })) });
const errorResultSchema = z.object({ error: z.string(), message: z.string() }).passthrough();
const detailResultSchema = z.object({ transcriptId: z.string(), displayName: z.string().nullable() }).passthrough();
const segmentResultSchema = z.object({ transcriptId: z.string(), segments: z.array(z.unknown()) }).passthrough();

let admin: Pool;
let runtime: Pool;
let tenant: string;
let cp: ChokePoint;

interface World {
  transcriptsDatabaseId: string;
  me: string;
  other: string;
  event: string;
  /** Linked to the Event, made from `sourceFile`, with its notes, three speakers (one mapped) and one added task. */
  transcript: string;
  sourceFile: string;
  /** An audio file nothing was transcribed from. */
  recording: string;
  /** The task made of action item 1. */
  taskId: string;
}

function inTenant<T>(fn: () => Promise<T>): Promise<T> {
  return runInTenant(tenant, fn);
}

function inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return inTenant(() => withTransaction(runtime, fn));
}

function modules(patch: Partial<Record<AppModuleKey, boolean>>): Promise<void> {
  return setAppModulesForTest(runtime, tenant, patch);
}

async function databaseId(moduleId: string): Promise<string> {
  const database = await withTransaction(runtime, (client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`The ${moduleId} database was not seeded`);
  return database.id;
}

async function relationPropertyId(moduleId: string, key: string): Promise<string> {
  const property = await cp.getPropertyByKey(await databaseId(moduleId), key);
  if (!property) throw new Error(`${moduleId} has no ${key} property`);
  return property.id;
}

async function link(
  moduleId: string,
  key: string,
  callerItemId: string,
  targetItemId: string,
  metadata?: Record<string, unknown>,
): Promise<void> {
  const propertyId = await relationPropertyId(moduleId, key);
  await withTransaction(runtime, (client) =>
    createRelationWithClient(client, { relationPropertyId: propertyId, callerItemId, targetItemId, metadata }),
  );
}

/** A Files item that holds an audio blob. */
async function newAudioFile(name: string): Promise<string> {
  const filesDatabaseId = await databaseId("files");
  return withTransaction(runtime, async (client) => {
    const blob = await createBlob(client, {
      mimeType: "audio/mpeg",
      byteSize: 2048,
      storageKey: await tenantBlobStorageKey(client, `blobs/${randomUUID()}`),
    });
    const item = await createItemWithClient(client, {
      databaseId: filesDatabaseId,
      properties: { name, file: { blobId: blob.id } },
    });
    return item.id;
  });
}

/** Everything the transcripts and the routes of this file can write, as one digest. */
async function storedState(): Promise<string> {
  const { rows } = await admin.query<{ state: string }>(
    `SELECT md5(
       coalesce((SELECT string_agg(id::text || updated_at::text || coalesce(deleted_at::text, '') || properties::text || computed::text, ',' ORDER BY id) FROM items), '') ||
       coalesce((SELECT string_agg(id::text, ',' ORDER BY id) FROM item_relations), '') ||
       coalesce((SELECT string_agg(t::text, ',' ORDER BY t::text) FROM transcript_action_item_states t), '') ||
       coalesce((SELECT string_agg(item_id::text || status::text, ',' ORDER BY item_id) FROM item_automation), '') ||
       coalesce((SELECT string_agg(id::text, ',' ORDER BY id) FROM notifications), '') ||
       coalesce((SELECT string_agg(coalesce(key, id::text), ',' ORDER BY coalesce(key, id::text)) FROM graphile_worker.jobs), '')
     ) AS state`,
  );
  return rows[0]?.state ?? "";
}

async function queuedTranscriptionJobKeys(): Promise<string[]> {
  const { rows } = await admin.query<{ key: string }>(
    "SELECT key FROM graphile_worker.jobs WHERE task_identifier = 'transcriptionJob' ORDER BY key",
  );
  return rows.map((row) => row.key);
}

async function isTrashed(itemId: string): Promise<boolean> {
  const { rows } = await admin.query<{ trashed: boolean }>(
    "SELECT deleted_at IS NOT NULL AS trashed FROM items WHERE id = $1",
    [itemId],
  );
  return rows[0]?.trashed === true;
}

/** The transcript and everything the routes reach, written while the app module is on and left on. */
async function buildWorld(): Promise<World> {
  await modules({ transcripts: true });
  const transcriptsDatabaseId = await databaseId("transcripts");
  const peopleDatabaseId = await databaseId("people");
  const person = async (name: string) =>
    (await cp.createItem({ databaseId: peopleDatabaseId, properties: { name } })).id;
  const me = await person("Zdenek Own");
  const other = await person("Petr Other");
  await withTransaction(runtime, (client) => setSelfPersonId(client, me));
  const event = (
    await cp.createItem({
      databaseId: await databaseId("events"),
      properties: { name: EVENT_NAME, date: "2026-10-16" },
    })
  ).id;
  const sourceFile = await newAudioFile("meeting.mp3");
  const recording = await newAudioFile("voice note.mp3");
  const transcript = (
    await createTranscriptRecord(runtime, transcriptsDatabaseId, {
      name: TITLE,
      notes: NOTES_TEXT,
      status: "done",
      date: RECORDED_AT,
      link: transcriptionSourceLink(sourceFile),
      segments: SEGMENTS,
      meetingNotes: MEETING_NOTES,
    })
  ).id;
  await withTransaction(runtime, (client) => ensureItemAutomation(client, transcript));
  await link("transcripts", "event", transcript, event);
  await link("transcripts", "speakers", transcript, me, { speaker: "SPEAKER_01" });
  const added = await createTranscriptActionItemTaskRouteHandler(runtime)({
    params: { id: transcript, actionItemId: "1" },
    body: {},
    identity,
  });
  return {
    transcriptsDatabaseId,
    me,
    other,
    event,
    transcript,
    sourceFile,
    recording,
    taskId: taskSchema.parse(added.body).taskId,
  };
}

async function refusalOf(call: () => Promise<unknown>): Promise<unknown> {
  return call().then(
    (answer) => {
      throw new Error(`Expected a refusal, got ${JSON.stringify(answer)}`);
    },
    (error: unknown) => error,
  );
}

/** The refusal as the client reads it, which no secret text may appear in. */
function textOf(error: NotFoundError | ForbiddenError): string {
  return JSON.stringify({ status: error.status, code: error.code, message: error.message, details: error.details });
}

/** The refusal with the id the request named replaced, so the refusals about two ids compare. */
function shapeOf(error: NotFoundError | ForbiddenError, id: string): string {
  return textOf(error).replaceAll(id, "<id>");
}

interface RouteCase {
  route: string;
  /** The route asked about `id`: a transcript, or the Event for the Event route. */
  call: (world: World, id: string) => Promise<CustomRouteResult>;
  /** The id the request names, which the route may repeat in its answer; `null` when it names none (the list). */
  subject: (world: World) => string | null;
  /** The answer while the app module is on, and what it changed. */
  opened: (world: World, answer: CustomRouteResult) => Promise<void>;
}

const ofTranscript = (world: World): string => world.transcript;

const url = (path: string) => ({ req: { url: path }, identity });

const NOT_FOUND_ROUTES: RouteCase[] = [
  {
    route: "POST /api/transcriptions/:id/rerun",
    call: (_w, id) => createRerunTranscriptionRouteHandler(runtime)({ params: { id }, body: undefined }),
    subject: ofTranscript,
    opened: async (w, answer) => {
      expect(answer).toEqual({ status: 202, body: { id: w.transcript, fileItemId: w.sourceFile } });
      expect(await queuedTranscriptionJobKeys()).toEqual([transcriptionJobKey(w.sourceFile)]);
    },
  },
  {
    route: "GET /api/transcripts",
    call: () => createTranscriptListRouteHandler(runtime)(url("/api/transcripts")),
    subject: () => null,
    opened: async (w, answer) => {
      expect(answer.status).toBe(200);
      expect(transcriptListSchema.parse(answer.body).transcripts.map(({ id }) => id)).toEqual([w.transcript]);
    },
  },
  {
    route: "GET /api/transcripts/:id",
    call: (_w, id) => createTranscriptDetailRouteHandler(runtime)({ params: { id }, identity }),
    subject: ofTranscript,
    opened: async (_w, answer) => {
      expect(answer.status).toBe(200);
      const body = detailSchema.parse(answer.body);
      expect(body.displayName).toBe(TITLE);
      expect(body.segments).toHaveLength(SEGMENTS.length);
    },
  },
  {
    route: "DELETE /api/transcripts/:id",
    call: (_w, id) => createTranscriptDeleteRouteHandler(runtime)({ params: { id }, identity }),
    subject: ofTranscript,
    opened: async (w, answer) => {
      expect(answer).toEqual({ status: 200, body: { id: w.transcript, fileItemId: w.sourceFile } });
      expect(await isTrashed(w.transcript)).toBe(true);
      expect(await isTrashed(w.sourceFile)).toBe(true);
    },
  },
  {
    route: "GET /api/transcripts/:id/speakers",
    call: (_w, id) => createTranscriptSpeakersRouteHandler(runtime)({ params: { id }, identity }),
    subject: ofTranscript,
    opened: async (_w, answer) => {
      expect(answer.status).toBe(200);
      expect(speakersSchema.parse(answer.body).speakers.map(({ speaker }) => speaker)).toEqual([
        "SPEAKER_00",
        "SPEAKER_01",
        "SPEAKER_02",
      ]);
    },
  },
  {
    route: "PUT /api/transcripts/:id/speakers/:speaker",
    call: (w, id) =>
      createTranscriptSpeakerAssignRouteHandler(runtime)({
        params: { id, speaker: "SPEAKER_00" },
        body: { personId: w.other },
        identity,
      }),
    subject: ofTranscript,
    opened: async (w, answer) => {
      expect(answer.status).toBe(200);
      expect(speakerSchema.parse(answer.body)).toEqual({ speaker: "SPEAKER_00", personId: w.other });
    },
  },
  {
    route: "GET /api/transcripts/:id/speaker-candidates",
    call: (_w, id) => createTranscriptSpeakerCandidatesRouteHandler(runtime)({ params: { id }, identity }),
    subject: ofTranscript,
    opened: async (_w, answer) => {
      expect(answer.status).toBe(200);
    },
  },
  {
    route: "PUT /api/transcripts/:id/action-items/:actionItemId/state",
    call: (_w, id) =>
      createTranscriptActionItemStateRouteHandler(runtime)({
        params: { id, actionItemId: "2" },
        body: { state: "noted" },
      }),
    subject: ofTranscript,
    opened: async (_w, answer) => {
      expect(answer.status).toBe(200);
      expect(stateSchema.parse(answer.body)).toEqual({ actionItemId: 2, state: "noted" });
    },
  },
  {
    route: "POST /api/transcripts/:id/action-items/:actionItemId/task",
    call: (_w, id) =>
      createTranscriptActionItemTaskRouteHandler(runtime)({
        params: { id, actionItemId: "0" },
        body: {},
        identity,
      }),
    subject: ofTranscript,
    opened: async (w, answer) => {
      expect(answer.status).toBe(201);
      expect(taskSchema.parse(answer.body).taskId).not.toBe(w.taskId);
    },
  },
  {
    route: "DELETE /api/transcripts/:id/action-items/:actionItemId/task",
    call: (_w, id) =>
      createTranscriptActionItemTaskRemoveRouteHandler(runtime)({
        params: { id, actionItemId: "1" },
        body: undefined,
        identity,
      }),
    subject: ofTranscript,
    opened: async (w, answer) => {
      expect(answer.status).toBe(200);
      expect(await isTrashed(w.taskId)).toBe(true);
    },
  },
  {
    route: "GET /api/events/:id/transcript-action-items",
    call: (_w, id) => createEventTranscriptActionItemsRouteHandler(runtime)({ params: { id }, identity }),
    subject: (w) => w.event,
    opened: async (w, answer) => {
      expect(answer.status).toBe(200);
      const proposals = proposalsSchema.parse(answer.body);
      expect(proposals.length).toBeGreaterThan(0);
      expect(proposals.every(({ transcriptId }) => transcriptId === w.transcript)).toBe(true);
    },
  },
];

beforeAll(async () => {
  admin = getTestPool();
  runtime = await createRuntimeRolePool(admin, "alldots_data");
  cp = createChokePoint(runtime);
});

afterAll(async () => {
  await runtime.end();
  await admin.end();
});

describe("the transcript routes while the transcripts app module is off", () => {
  beforeEach(async () => {
    await resetDatabase(admin);
    tenant = await createTestTenant(admin);
    await createUser(admin, {
      tenantId: tenant,
      email: `${randomUUID()}@example.test`,
      passwordHash: "unused",
      locale: "en",
    });
    await inTenant(() => seedSystem(runtime));
  }, SEEDING_TEST_TIMEOUT_MS);

  it("lists transcripts after recipes, off for a new tenant, and on once it is switched on", async () => {
    const listed = () =>
      inTenant(async () => appModulesSchema.parse((await createGetAppModulesRouteHandler(runtime)()).body).modules);

    expect(await listed()).toEqual([
      { key: "books", enabled: false },
      { key: "movies", enabled: false },
      { key: "recipes", enabled: false },
      { key: "transcripts", enabled: false },
      { key: "finance", enabled: false },
      { key: "habits", enabled: false },
      { key: "appBlocking", enabled: false },
    ]);

    await modules({ transcripts: true });

    expect(await listed()).toEqual([
      { key: "books", enabled: false },
      { key: "movies", enabled: false },
      { key: "recipes", enabled: false },
      { key: "transcripts", enabled: true },
      { key: "finance", enabled: false },
      { key: "habits", enabled: false },
      { key: "appBlocking", enabled: false },
    ]);
  });

  it.each(NOT_FOUND_ROUTES)(
    "answers $route with 404 as it answers an id that names nothing, changes nothing and tells nothing, and answers as before once it is on",
    async ({ call, subject, opened }) => {
      await inTenant(async () => {
        const world = await buildWorld();
        const named = subject(world);
        const missingId = randomUUID();
        // What the route says while the app module is on about an id that names nothing, in message and details too.
        const missing = named === null ? null : await refusalOf(() => call(world, missingId));
        await modules({ transcripts: false });
        const before = await storedState();

        const refusal = await refusalOf(() => call(world, named ?? world.transcript));

        expect(refusal).toBeInstanceOf(NotFoundError);
        if (!(refusal instanceof NotFoundError)) throw new Error("unreachable");
        expect(refusal).toMatchObject({ status: 404, code: "not_found" });
        if (named !== null) {
          expect(missing).toBeInstanceOf(NotFoundError);
          if (!(missing instanceof NotFoundError)) throw new Error("unreachable");
          expect(shapeOf(refusal, named)).toBe(shapeOf(missing, missingId));
        }
        const told = textOf(refusal);
        for (const secret of SECRET_TEXTS) expect(told).not.toContain(secret);
        expect(await storedState()).toBe(before);

        await modules({ transcripts: true });
        await opened(world, await call(world, named ?? world.transcript));
      });
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "refuses POST /api/transcriptions with 403 app_module_disabled, enqueues nothing, and enqueues once it is on",
    async () => {
      await inTenant(async () => {
        const world = await buildWorld();
        await modules({ transcripts: false });
        const before = await storedState();
        const create = () =>
          createCreateTranscriptionRouteHandler(runtime)({ params: {}, body: { fileItemId: world.recording } });

        const refusal = await refusalOf(create);

        expect(refusal).toBeInstanceOf(ForbiddenError);
        expect(refusal).toMatchObject({ status: 403, code: "app_module_disabled" });
        expect(await queuedTranscriptionJobKeys()).toEqual([]);
        expect(await storedState()).toBe(before);

        await modules({ transcripts: true });
        expect(await create()).toEqual({ status: 202, body: { fileItemId: world.recording } });
        expect(await queuedTranscriptionJobKeys()).toEqual([transcriptionJobKey(world.recording)]);
      });
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  // The route that passed the check holds the switch rows until it commits, and one that starts while a `PATCH` has
  // written them and not committed waits for it and reads the new switch. A gate that read the rows without a lock
  // would answer at once, from the switch the `PATCH` replaces. The summaries are left out: like the listings they read
  // the switch without a lock.
  const WAITING_ROUTES = [
    ...NOT_FOUND_ROUTES.map(({ route, call, subject }) => ({
      route,
      call: (world: World) => call(world, subject(world) ?? world.transcript),
      refusal: NotFoundError,
    })),
    {
      route: "POST /api/transcriptions",
      call: (world: World) =>
        createCreateTranscriptionRouteHandler(runtime)({ params: {}, body: { fileItemId: world.recording } }),
      refusal: ForbiddenError,
    },
  ];

  it.each(WAITING_ROUTES)(
    "makes $route wait for a PATCH that disables the app module, and answers as closed afterwards",
    async ({ call, refusal }) => {
      await inTenant(async () => {
        const world = await buildWorld();
        const before = await storedState();

        const { waited, outcome } = await actWhileHeld(
          admin,
          inTransaction,
          (client) => setAppModules(client, { transcripts: false }),
          () => call(world),
        );

        expect(waited).toBe(true);
        expect(outcome.status).toBe("rejected");
        if (outcome.status !== "rejected") throw new Error("unreachable");
        expect(outcome.reason).toBeInstanceOf(refusal);
        expect(await storedState()).toBe(before);
        expect(await queuedTranscriptionJobKeys()).toEqual([]);
      });
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "answers GET /api/transcript-summaries with no summaries, changes nothing, and counts again once it is on",
    async () => {
      await inTenant(async () => {
        const world = await buildWorld();
        const summaries = async () =>
          summariesSchema.parse(
            (
              await createTranscriptSummariesRouteHandler(runtime)(
                url(`/api/transcript-summaries?eventIds=${world.event}`),
              )
            ).body,
          );
        await modules({ transcripts: false });
        const before = await storedState();

        expect(await summaries()).toEqual({ [world.event]: { count: 0, doneCount: 0 } });
        expect(await storedState()).toBe(before);

        await modules({ transcripts: true });
        expect(await summaries()).toEqual({ [world.event]: { count: 1, doneCount: 1 } });
      });
    },
    SEEDING_TEST_TIMEOUT_MS,
  );
});

/** The app modules that own a system project and a database of their own, which a switched-off one hides from the routes. */
const OTHER_APP_MODULES = APP_MODULES.flatMap(({ key, databaseModuleIds }) =>
  key === "transcripts" ? [] : databaseModuleIds.map((databaseModuleId) => ({ key, databaseModuleId })),
);
const OTHER_KEYS = OTHER_APP_MODULES.map(({ key }) => key);
type OtherKey = (typeof OTHER_KEYS)[number];

const ALL_APP_MODULES_ON: Record<AppModuleKey, boolean> = Object.fromEntries(
  APP_MODULES.map(({ key }) => [key, true]),
) as Record<AppModuleKey, boolean>;

const sourceSchema = z.object({ itemId: z.string() }).passthrough();
const contextValueSchema = z.object({
  id: z.string(),
  valueKind: z.string(),
  sources: z.array(sourceSchema),
});
const contextDetailSchema = z
  .object({
    context: z.object({ project: contextValueSchema.nullable(), company: contextValueSchema.nullable() }).passthrough(),
    playback: z.object({ blobId: z.string(), mimeType: z.string() }).nullable(),
  })
  .passthrough();

/** A transcript recorded from a file, made for a project, which inherits the project's company. */
interface ProjectTranscript {
  project: string;
  file: string;
  transcript: string;
}

interface SatelliteWorld {
  company: string;
  /** An ordinary project, which no app module hides. */
  control: ProjectTranscript;
  /** Per app module other than Transcripts: its system project, and the file that only an item of its database links to. */
  hidden: Record<OtherKey, ProjectTranscript>;
}

/**
 * Transcripts on, and a transcript for the system project of every other app module and one for an ordinary project,
 * each recorded from an audio file. The files of the app modules link to an item of the app module's database and to
 * nothing else, so they are satellites of it. A transcript linked to a project inherits the project's company, which
 * names the project as the source of the link.
 */
async function buildSatelliteWorld(): Promise<SatelliteWorld> {
  await modules(ALL_APP_MODULES_ON);
  const transcriptsDatabaseId = await databaseId("transcripts");
  const filesDatabaseId = await databaseId("files");
  const owners = await withTransaction(runtime, async (client) =>
    Promise.all(
      OTHER_APP_MODULES.map(async ({ key, databaseModuleId }) => {
        const database = await getDatabaseByModuleId(client, databaseModuleId);
        if (!database?.ownerProjectItemId) throw new Error(`The ${key} database has no system project`);
        return { key, database, project: database.ownerProjectItemId };
      }),
    ),
  );
  // The schemas of Files and of the app modules' databases are locked; the admin pool unlocks them so the relation
  // from Files to an app module's database is created through the choke point.
  await admin.query("UPDATE databases SET schema_locked = false WHERE id = ANY($1::uuid[])", [
    [filesDatabaseId, ...owners.map(({ database }) => database.id)],
  ]);
  const company = (await cp.createItem({ databaseId: await databaseId("companies"), properties: { name: "Acme" } })).id;
  const transcriptFor = async (name: string, project: string, file: string): Promise<ProjectTranscript> => {
    // The company link comes first, so the transcript that is linked to the project inherits it.
    await link("projects", "company", project, company);
    const transcript = (
      await createTranscriptRecord(runtime, transcriptsDatabaseId, {
        name,
        status: "done",
        date: RECORDED_AT,
        link: transcriptionSourceLink(file),
        segments: SEGMENTS,
      })
    ).id;
    await link("transcripts", "project", transcript, project);
    return { project, file, transcript };
  };

  const hidden: Partial<Record<OtherKey, ProjectTranscript>> = {};
  for (const { key, database, project } of owners) {
    const relationKey = `${key}Scans`;
    await cp.createRelationProperty({
      sourceDatabaseId: filesDatabaseId,
      key: relationKey,
      name: relationKey,
      targetDatabaseId: database.id,
      cardinality: "many_to_many",
    });
    const item = (await cp.createItem({ databaseId: database.id, properties: { name: `An item of ${key}` } })).id;
    const file = await newAudioFile(`${key} scan.mp3`);
    await link("files", relationKey, file, item);
    hidden[key] = await transcriptFor(`Recorded for ${key}`, project, file);
  }
  const controlProject = (
    await cp.createItem({ databaseId: await databaseId("projects"), properties: { name: "Kitchen renovation" } })
  ).id;
  const control = await transcriptFor("Recorded for the kitchen", controlProject, await newAudioFile("kitchen.mp3"));
  return {
    company,
    control,
    hidden: Object.fromEntries(OTHER_KEYS.map((key) => [key, hidden[key]])) as Record<OtherKey, ProjectTranscript>,
  };
}

describe("the transcript routes while another app module is off", () => {
  let satellites: SatelliteWorld;

  beforeAll(async () => {
    await resetDatabase(admin);
    tenant = await createTestTenant(admin);
    await createUser(admin, {
      tenantId: tenant,
      email: `${randomUUID()}@example.test`,
      passwordHash: "unused",
      locale: "en",
    });
    await inTenant(() => seedSystem(runtime));
    await inTenant(async () => {
      satellites = await buildSatelliteWorld();
    });
  }, SEEDING_TEST_TIMEOUT_MS);

  afterEach(async () => {
    await modules(ALL_APP_MODULES_ON);
  });

  const detailOf = async (id: string) =>
    (await createTranscriptDetailRouteHandler(runtime)({ params: { id }, identity })).body;
  const listedFor = async (projectId: string) =>
    transcriptListSchema
      .parse((await createTranscriptListRouteHandler(runtime)(url(`/api/transcripts?projectId=${projectId}`))).body)
      .transcripts.map(({ id }) => id);
  const create = (fileItemId: string) =>
    createCreateTranscriptionRouteHandler(runtime)({ params: {}, body: { fileItemId } });

  describe.each(OTHER_KEYS)("%s", (key) => {
    it("leaves its system project and its scan out of a transcript, as for every reader, and tells them again once it is on", async () => {
      await inTenant(async () => {
        const { project, transcript } = satellites.hidden[key];
        const { control } = satellites;
        const controlBody = await detailOf(control.transcript);
        const opened = contextDetailSchema.parse(await detailOf(transcript));
        expect(opened.context.project?.id).toBe(project);
        expect(opened.context.company?.sources.map(({ itemId }) => itemId)).toEqual([project]);
        expect(opened.playback).toMatchObject({ mimeType: "audio/mpeg" });
        expect(await listedFor(project)).toEqual([transcript]);

        await modules({ [key]: false });

        const closed = contextDetailSchema.parse(await detailOf(transcript));
        // The project is no project of the transcript, and its company is told without naming the project as the source.
        expect(closed.context.project).toBeNull();
        expect(closed.context.company).toMatchObject({ valueKind: "inherited", sources: [] });
        expect(closed.playback).toBeNull();
        expect(JSON.stringify(closed)).not.toContain(project);
        expect(await listedFor(project)).toEqual([]);
        // An ordinary project is told and matches as before.
        expect(await detailOf(control.transcript)).toEqual(controlBody);
        expect(await listedFor(control.project)).toEqual([control.transcript]);

        await modules({ [key]: true });
        expect(contextDetailSchema.parse(await detailOf(transcript))).toEqual(opened);
        expect(await listedFor(project)).toEqual([transcript]);
      });
    });

    it("answers POST /api/transcriptions for its scan as for an id that names nothing, queues nothing, and queues it once it is on", async () => {
      await inTenant(async () => {
        const { file } = satellites.hidden[key];
        const missingId = randomUUID();
        const missing = await refusalOf(() => create(missingId));
        const queued = await queuedTranscriptionJobKeys();
        await modules({ [key]: false });

        const refusal = await refusalOf(() => create(file));

        expect(refusal).toBeInstanceOf(NotFoundError);
        if (!(refusal instanceof NotFoundError) || !(missing instanceof NotFoundError)) throw new Error("unreachable");
        expect(refusal).toMatchObject({ status: 404, code: "not_found" });
        expect(shapeOf(refusal, file)).toBe(shapeOf(missing, missingId));
        expect(await queuedTranscriptionJobKeys()).toEqual(queued);

        await modules({ [key]: true });
        expect(await create(file)).toEqual({ status: 202, body: { fileItemId: file } });
        expect(await queuedTranscriptionJobKeys()).toEqual([...queued, transcriptionJobKey(file)].sort());
      });
    });
  });
});

interface ToolCase {
  tool: string;
  call: (runId: string, transcriptId: string) => Promise<{ error: boolean; result: string }>;
  /** Parses what the tool answers for a transcript it found. */
  parse: (result: string) => unknown;
}

const TOOLS: ToolCase[] = [
  {
    tool: "transcript.get",
    call: (runId, transcriptId) => createTranscriptGetTool(runtime)(runId, { transcriptId }),
    parse: (result) => detailResultSchema.parse(JSON.parse(result)),
  },
  {
    tool: "transcript.segment.get",
    call: (runId, transcriptId) =>
      createTranscriptSegmentGetTool(runtime)(runId, { transcriptId, fromIndex: 0, toIndex: 1 }),
    parse: (result) => segmentResultSchema.parse(JSON.parse(result)),
  },
];

describe("the transcript agent tools while the transcripts app module is off", () => {
  let world: World;
  let projectRunId: string;
  let chatRunId: string;

  beforeAll(async () => {
    await resetDatabase(admin);
    tenant = await createTestTenant(admin);
    await createUser(admin, {
      tenantId: tenant,
      email: `${randomUUID()}@example.test`,
      passwordHash: "unused",
      locale: "en",
    });
    await inTenant(() => seedSystem(runtime));
    await inTenant(async () => {
      world = await buildWorld();
      // The Inbox's system project reads every database, so a run of it reads the transcript while the app module is on.
      const inbox = await withTransaction(runtime, (client) => getDatabaseByModuleId(client, "inbox"));
      if (!inbox?.ownerProjectItemId) throw new Error("The Inbox has no system project");
      projectRunId = (
        await createAgentRun(runtime, {
          projectItemId: inbox.ownerProjectItemId,
          triggeredBy: "user",
          task: "What did we promise the client?",
        })
      ).id;
      chatRunId = (await createAgentRun(runtime, { triggeredBy: "user", task: "What did we promise the client?" })).id;
    });
  }, SEEDING_TEST_TIMEOUT_MS);

  afterEach(async () => {
    await modules({ transcripts: true });
  });

  describe.each(TOOLS)("$tool", ({ call, parse }) => {
    it.each([
      { run: "a run of a project", runId: () => projectRunId },
      { run: "a run of no project", runId: () => chatRunId },
    ])(
      "refuses the existing transcript for $run as it refuses one that is missing, reads nothing, and answers once it is on",
      async ({ runId }) => {
        await inTenant(async () => {
          const found = await call(runId(), world.transcript);
          expect(found.error).toBe(false);
          parse(found.result);
          const missing = await call(runId(), randomUUID());
          expect(missing.error).toBe(true);
          expect(errorResultSchema.parse(JSON.parse(missing.result)).error).toBe("not_found");
          await modules({ transcripts: false });
          const before = await storedState();

          const closed = await call(runId(), world.transcript);

          expect(closed).toEqual(missing);
          for (const secret of SECRET_TEXTS) expect(closed.result).not.toContain(secret);
          expect(await storedState()).toBe(before);

          await modules({ transcripts: true });
          expect(await call(runId(), world.transcript)).toEqual(found);
        });
      },
    );

    it("waits for a PATCH that disables the app module, and answers as for a transcript that is missing afterwards", async () => {
      await inTenant(async () => {
        const missing = await call(projectRunId, randomUUID());
        const before = await storedState();

        const { waited, outcome } = await actWhileHeld(
          admin,
          inTransaction,
          (client) => setAppModules(client, { transcripts: false }),
          () => call(projectRunId, world.transcript),
        );

        expect(waited).toBe(true);
        expect(outcome).toEqual({ status: "fulfilled", value: missing });
        expect(await storedState()).toBe(before);
      });
    });
  });
});
