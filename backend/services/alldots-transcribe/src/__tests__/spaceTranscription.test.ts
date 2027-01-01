import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import {
  createBlob,
  createItemWithClient,
  createUser,
  getDatabaseByModuleId,
  hashPassword,
  LocalFsBlobStorageWriter,
  provisionTenant,
  withTransaction,
} from "@alldots/data";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import {
  currentTenantScope,
  runInSpace,
  runInTenant,
  type AiGatewayClientPort,
  type AiGatewayCompletionInput,
  type AiGatewayCompletionResult,
  type TenantScope,
} from "@alldots/shared";
import { createTranscriptionTask } from "../transcriptionTask.js";
import type {
  AudioGatewayClient,
  DiarizationTurn,
  DiarizeRequest,
  TranscribeRequest,
  TranscriptionResult,
} from "../audioGatewayClient.js";
import { FIXTURE_CREATION_TIME, generateMp4Fixture } from "./fixtures/mediaFixtures.js";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// A recording made in a space is transcribed there: its rows, its gateway calls and its notifications belong to the
// space, and it knows no person of its own.

const NOTES = {
  title: "Greeting",
  summary: "{SPEAKER_00} greets {SPEAKER_01}.",
  shortSummary: "A greeting.",
  decisions: [],
  actionItems: [{ text: "{SPEAKER_01} sends the notes", ownerSpeaker: "SPEAKER_01", due: null, startsAt: 0.6 }],
};

class ScopeRecordingAudioGateway implements AudioGatewayClient {
  scopes: (TenantScope | undefined)[] = [];

  async diarize(_request: DiarizeRequest): Promise<DiarizationTurn[]> {
    this.scopes.push(currentTenantScope());
    return [
      { speaker: "SPEAKER_00", start: 0, end: 0.5 },
      { speaker: "SPEAKER_01", start: 0.5, end: 1 },
    ];
  }

  async transcribe(_request: TranscribeRequest): Promise<TranscriptionResult> {
    this.scopes.push(currentTenantScope());
    return {
      text: "Hello. Hi there.",
      language: "en",
      segments: [
        { start: 0, end: 0.4, text: " Hello." },
        { start: 0.6, end: 0.9, text: " Hi there." },
      ],
    };
  }
}

class ScopeRecordingSummaryGateway implements AiGatewayClientPort {
  calls: { input: AiGatewayCompletionInput; scope: TenantScope | undefined }[] = [];
  failure: Error | null = null;

  async complete(input: AiGatewayCompletionInput): Promise<AiGatewayCompletionResult> {
    this.calls.push({ input, scope: currentTenantScope() });
    if (this.failure) throw this.failure;
    const usage = { inputTokens: 10, outputTokens: 5 };
    if (input.operation === "transcript_speaker_suggestion") return { content: { mappings: [] }, usage };
    if (input.operation === "transcript_event_match") return { content: { eventId: null, reason: "Unknown" }, usage };
    return { content: NOTES, usage };
  }

  operations(): string[] {
    return this.calls.map((call) => call.input.operation);
  }
}

interface Member {
  userId: string;
  role: "owner" | "editor";
}

let admin: Pool;
let pool: Pool;
let blobStorage: LocalFsBlobStorageWriter;
let blobDir: string;
let audioFixture: Buffer;
let audio: ScopeRecordingAudioGateway;
let summary: ScopeRecordingSummaryGateway;
let spaceId: string;
let owner: Member;
let editor: Member;

async function newUser(): Promise<string> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const user = await createUser(admin, {
    tenantId,
    email: `${randomUUID()}@example.test`,
    passwordHash: await hashPassword("s3cret-password"),
    locale: "en",
  });
  await provisionTenant(pool, tenantId);
  return user.id;
}

const inSpaceAs = <T>(member: Member, work: () => Promise<T>): Promise<T> =>
  runInSpace(spaceId, { userId: member.userId, role: member.role }, work);

const inSpace = <T>(work: () => Promise<T>): Promise<T> => runInTenant(spaceId, work);

async function databaseId(moduleId: string): Promise<string> {
  const database = await withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`The space has no ${moduleId} database`);
  return database.id;
}

/** A recording uploaded by `member`: a Files item holding the audio. */
function recordingBy(member: Member): Promise<string> {
  return inSpaceAs(member, async () => {
    const storageKey = `source/${randomUUID()}`;
    await blobStorage.writeStream(storageKey, Readable.from(audioFixture));
    const blob = await withTransaction(pool, (client) =>
      createBlob(client, { mimeType: "audio/mp4", byteSize: audioFixture.byteLength, storageKey }),
    );
    const file = await withTransaction(pool, async (client) =>
      createItemWithClient(client, {
        databaseId: await databaseId("files"),
        properties: { name: "recording", file: { blobId: blob.id } },
      }),
    );
    return file.id;
  });
}

function createInSpace(moduleId: string, properties: Record<string, unknown>): Promise<string> {
  return inSpaceAs(owner, async () => {
    const item = await withTransaction(pool, async (client) =>
      createItemWithClient(client, { databaseId: await databaseId(moduleId), properties }),
    );
    return item.id;
  });
}

function runPipeline(fileItemId: string, attempts = 1, maxAttempts = 1): Promise<void> {
  return inSpace(() =>
    createTranscriptionTask(
      pool,
      blobStorage,
      audio,
      summary,
    )({ fileItemId }, { job: { attempts, max_attempts: maxAttempts } }),
  );
}

async function transcriptOf(fileItemId: string): Promise<{ id: string; tenantId: string; status: unknown }> {
  const { rows } = await admin.query<{ id: string; tenant_id: string; status: unknown }>(
    `SELECT t.id, t.tenant_id, t.properties->>'status' AS status FROM items f JOIN items t ON t.id = (f.computed->>'create')::uuid
      WHERE f.id = $1`,
    [fileItemId],
  );
  if (!rows[0]) throw new Error("expected a transcript for the file");
  return { id: rows[0].id, tenantId: rows[0].tenant_id, status: rows[0].status };
}

async function eventsLinkedTo(transcriptId: string): Promise<string[]> {
  const { rows } = await admin.query<{ id: string }>(
    `SELECT event.id FROM item_relations r
       JOIN items event ON event.id IN (r.item_a, r.item_b) AND event.id <> $1
       JOIN databases d ON d.id = event.database_id AND d.owner_module_id = 'events'
      WHERE $1 IN (r.item_a, r.item_b) AND r.tenant_id = $2`,
    [transcriptId, spaceId],
  );
  return rows.map((row) => row.id);
}

async function cardCount(): Promise<number> {
  const { rows } = await admin.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM items WHERE tenant_id = $1 AND properties->>'kind' = 'transcript'`,
    [spaceId],
  );
  return Number(rows[0]?.count);
}

async function notificationsAbout(transcriptId: string): Promise<{ user_id: string; kind: string }[]> {
  const { rows } = await admin.query<{ user_id: string; kind: string }>(
    "SELECT user_id, kind FROM notifications WHERE source_id = $1 AND tenant_id = $2",
    [transcriptId, spaceId],
  );
  return rows;
}

async function problemsAbout(transcriptId: string): Promise<string[]> {
  const { rows } = await admin.query<{ user_id: string }>(
    "SELECT user_id FROM semp_problems WHERE source_id = $1 AND tenant_id = $2",
    [transcriptId, spaceId],
  );
  return rows.map((row) => row.user_id);
}

beforeAll(async () => {
  audioFixture = await generateMp4Fixture({ creationTime: FIXTURE_CREATION_TIME });
  admin = getTestPool();
  pool = await createRuntimeRolePool(admin, "alldots_data");
});

beforeEach(async () => {
  await resetDatabase(admin);
  blobDir = join(tmpdir(), `alldots-space-transcription-${randomUUID()}`);
  blobStorage = new LocalFsBlobStorageWriter(blobDir);
  audio = new ScopeRecordingAudioGateway();
  summary = new ScopeRecordingSummaryGateway();
  const ownerId = await newUser();
  const editorId = await newUser();
  spaceId = await createSeededSpace(pool, { ownerUserId: ownerId, name: "Shared" });
  await admin.query(
    "INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, 'editor', 'active')",
    [spaceId, editorId],
  );
  owner = { userId: ownerId, role: "owner" };
  editor = { userId: editorId, role: "editor" };
});

afterEach(async () => {
  await rm(blobDir, { recursive: true, force: true });
});

afterAll(async () => {
  await Promise.all([pool?.end(), admin?.end()]);
});

describe("a recording made in a space", () => {
  it("is transcribed and summarized in the space with every gateway call made from the space", async () => {
    const fileItemId = await recordingBy(editor);

    await runPipeline(fileItemId);

    const transcript = await transcriptOf(fileItemId);
    expect(transcript).toMatchObject({ tenantId: spaceId, status: "done" });
    const spaceScope = { kind: "tenant", tenantId: spaceId };
    expect(audio.scopes.length).toBeGreaterThan(0);
    expect(summary.calls.length).toBeGreaterThan(0);
    for (const scope of [...audio.scopes, ...summary.calls.map((call) => call.scope)]) {
      expect(scope).toEqual(spaceScope);
    }
  });

  it("is linked to the space's event that alone overlaps it", async () => {
    const fileItemId = await recordingBy(editor);
    const eventId = await createInSpace("events", { name: "Planning", type: "meeting", date: FIXTURE_CREATION_TIME });

    await runPipeline(fileItemId);

    expect(await eventsLinkedTo((await transcriptOf(fileItemId)).id)).toEqual([eventId]);
    expect(await cardCount()).toBe(0);
  });

  it("stays unlinked when two events overlap it, with no recommendation asked and no card made", async () => {
    const fileItemId = await recordingBy(editor);
    await createInSpace("events", { name: "Planning", type: "meeting", date: FIXTURE_CREATION_TIME });
    await createInSpace("events", { name: "Review", type: "meeting", date: FIXTURE_CREATION_TIME });

    await runPipeline(fileItemId);

    const transcript = await transcriptOf(fileItemId);
    expect(transcript.status).toBe("done");
    expect(await eventsLinkedTo(transcript.id)).toEqual([]);
    expect(summary.operations()).not.toContain("transcript_event_match");
  });

  it("asks no speaker suggestion and makes no card although the space has People", async () => {
    await createInSpace("people", { name: "Alice Space" });
    const fileItemId = await recordingBy(editor);

    await runPipeline(fileItemId);

    expect((await transcriptOf(fileItemId)).status).toBe("done");
    expect(summary.operations()).not.toContain("transcript_speaker_suggestion");
    expect(await cardCount()).toBe(0);
  });

  it("tells a permanent failure to the member who created the recording", async () => {
    const fileItemId = await recordingBy(editor);
    summary.failure = new Error("simulated summary outage");

    await expect(runPipeline(fileItemId)).rejects.toMatchObject({ name: "TranscriptionQueueError" });

    const transcript = await transcriptOf(fileItemId);
    expect(transcript.status).toBe("error");
    expect(await notificationsAbout(transcript.id)).toEqual([{ user_id: editor.userId, kind: "automation_error" }]);
    expect(await problemsAbout(transcript.id)).toEqual([editor.userId]);
  });

  it("tells a permanent failure to the owner when the creator left the space", async () => {
    const fileItemId = await recordingBy(editor);
    await admin.query("UPDATE tenant_memberships SET state = 'left' WHERE tenant_id = $1 AND user_id = $2", [
      spaceId,
      editor.userId,
    ]);
    summary.failure = new Error("simulated summary outage");

    await expect(runPipeline(fileItemId)).rejects.toMatchObject({ name: "TranscriptionQueueError" });

    const transcript = await transcriptOf(fileItemId);
    expect(await notificationsAbout(transcript.id)).toEqual([{ user_id: owner.userId, kind: "automation_error" }]);
    expect(await problemsAbout(transcript.id)).toEqual([owner.userId]);
  });
});
