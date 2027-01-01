import { createServer, request as httpRequest, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import {
  createChokePoint,
  createItemWithClient,
  createUser,
  ensureItemAutomation,
  hashPassword,
  ingestUploadedFile,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  TRANSCRIPT_MEETING_NOTES_COMPUTED_KEY,
  TRANSCRIPT_SEGMENTS_COMPUTED_KEY,
  TRANSCRIPTION_OWNER_PROCESS,
  transcriptionSourceLink,
  withTransaction,
  writeComputed,
  type PasswordResetMailer,
} from "@alldots/data";
import { createDispatcher } from "../app.js";
import { describeWritesHeldThroughDemotion, type HeldWrite, type HeldWriteCase } from "./heldRequest.js";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// A space serves recordings, transcripts and an event's page through the same edge check as every space route: an
// owner and an editor read and write, a viewer only reads.

const PASSWORD = "s3cret-password";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();
const READ_ONLY = { error: { code: "space_read_only" } };

const recordingBody = z.object({ fileItemId: z.string() });
const actionItemTaskBody = z.object({ taskId: z.string() });
const eventPageBody = z.object({ eventId: z.string() });
const candidatesBody = z.object({
  self: z.unknown(),
  participants: z.array(z.object({ personId: z.string(), invitationStatus: z.null() })),
});

interface Caller {
  userId: string;
  tenantId: string;
  headers: Record<string, string>;
}

interface TestSpace {
  id: string;
  owner: Caller;
  editor: Caller;
  viewer: Caller;
}

describe("recordings, transcripts and event pages in a space", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let server: Server;
  let baseUrl: string;
  let port: number;
  let space: TestSpace;
  let storage: LocalFsBlobStorageWriter;

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    await resetDatabase(adminPool);
    storage = new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-blobs-${randomUUID()}`));
    const dispatch = await createDispatcher(runtimePool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: storage,
      maxFileSizeBytes: 10 * 1024 * 1024,
    });
    server = createServer(dispatch);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    port = address.port;
    baseUrl = `http://127.0.0.1:${port}`;
    space = await newSpace();
  }, 180_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await runtimePool?.end();
  });

  async function newCaller(): Promise<Caller> {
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
    return { userId: user.id, tenantId, headers: { Authorization: `Bearer ${token}` } };
  }

  async function addMember(spaceId: string, user: Caller, role: SpaceMemberRole): Promise<void> {
    await adminPool.query(
      "INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, $3, 'active')",
      [spaceId, user.userId, role],
    );
  }

  async function newSpace(): Promise<TestSpace> {
    const owner = await newCaller();
    const editor = await newCaller();
    const viewer = await newCaller();
    const id = await createSeededSpace(runtimePool, { ownerUserId: owner.userId, name: "Shared" });
    await addMember(id, editor, "editor");
    await addMember(id, viewer, "viewer");
    return { id, owner, editor, viewer };
  }

  const inSpace = (
    caller: Caller,
    method: string,
    path: string,
    options: { json?: unknown; body?: string; headers?: Record<string, string> } = {},
  ): Promise<Response> =>
    fetch(`${baseUrl}/api/spaces/${space.id}/api${path}`, {
      method,
      headers: {
        ...caller.headers,
        ...(options.json === undefined ? {} : { "Content-Type": "application/json" }),
        ...options.headers,
      },
      ...(options.json === undefined ? {} : { body: JSON.stringify(options.json) }),
      ...(options.body === undefined ? {} : { body: options.body }),
    });

  /** The answer to a request whose headers promise a body that is never sent: an answer proves the body was not read. */
  function answerWithoutBody(
    path: string,
    caller: Caller,
    headers: Record<string, string>,
  ): Promise<{ status: number; body: unknown }> {
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port,
          path,
          method: "POST",
          headers: { ...caller.headers, "Content-Length": "1000", ...headers },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            req.destroy();
            resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
          });
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.flushHeaders();
    });
  }

  async function count(table: "items" | "recording_requests" | "blobs", tenantId: string): Promise<number> {
    const { rows } = await adminPool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ${table} WHERE tenant_id = $1`,
      [tenantId],
    );
    return Number(rows[0]?.count);
  }

  /** A done transcript with one speaker and one action item, linked to a stored event of the space. */
  async function newTranscriptWithEvent(): Promise<{
    transcriptId: string;
    fileItemId: string;
    eventId: string;
    personId: string;
  }> {
    return runInTenant(space.id, async () => {
      const chokePoint = createChokePoint(runtimePool);
      const databases = await chokePoint.listDatabases();
      const moduleDatabaseId = (moduleId: string): string => {
        const found = databases.find((candidate) => candidate.ownerModuleId === moduleId);
        if (!found) throw new Error(`The space has no ${moduleId} database`);
        return found.id;
      };
      const transcriptsDatabaseId = moduleDatabaseId("transcripts");
      const event = await chokePoint.createItem({
        databaseId: moduleDatabaseId("events"),
        properties: { name: "Space meeting", date: "2026-10-16" },
      });
      const person = await chokePoint.createItem({
        databaseId: moduleDatabaseId("people"),
        properties: { name: "Space speaker" },
      });
      const sourceFile = (
        await ingestUploadedFile(runtimePool, {
          filesDatabaseId: moduleDatabaseId("files"),
          filename: "space-recording.mp3",
          contentType: "audio/mpeg",
          source: Readable.from([Buffer.from(`ID3 audio of ${randomUUID()}`)]),
          storageKeyPrefix: "files",
          maxBytes: 1024,
          storage,
        })
      ).item;
      const transcriptId = await withTransaction(runtimePool, async (client) => {
        const item = await createItemWithClient(
          client,
          {
            databaseId: transcriptsDatabaseId,
            properties: { name: "Space transcript", status: "done", link: transcriptionSourceLink(sourceFile.id) },
          },
          { allowedSystemKeys: ["status", "link"], systemOwnerProcess: TRANSCRIPTION_OWNER_PROCESS },
        );
        await writeComputed(client, transcriptsDatabaseId, item.id, TRANSCRIPT_SEGMENTS_COMPUTED_KEY, [
          { speaker: "SPEAKER_00", text: "Welcome to the space meeting.", startsAt: 0, endsAt: 2 },
        ]);
        await writeComputed(client, transcriptsDatabaseId, item.id, TRANSCRIPT_MEETING_NOTES_COMPUTED_KEY, {
          title: "Space transcript",
          summary: "",
          shortSummary: "",
          decisions: [],
          actionItems: [{ text: "Send the notes", ownerSpeaker: null, due: "2026-10-23", startsAt: null }],
        });
        await ensureItemAutomation(client, item.id);
        return item.id;
      });
      const eventRelation = (await chokePoint.listProperties(transcriptsDatabaseId)).find(
        (candidate) => candidate.key === "event",
      );
      if (!eventRelation) throw new Error("The space's Transcripts has no event relation");
      await chokePoint.createRelation({
        relationPropertyId: eventRelation.id,
        callerItemId: transcriptId,
        targetItemId: event.id,
      });
      return { transcriptId, fileItemId: sourceFile.id, eventId: event.id, personId: person.id };
    });
  }

  describe("a recording upload", () => {
    const recordingHeaders = { "Content-Type": "audio/mpeg", "X-Filename": "meeting.mp3" };

    it("is stored in the space by an editor, with its intake record and no row in the editor's own tenant", async () => {
      const before = {
        space: { items: await count("items", space.id), requests: await count("recording_requests", space.id) },
        personal: {
          items: await count("items", space.editor.tenantId),
          blobs: await count("blobs", space.editor.tenantId),
        },
      };

      const response = await inSpace(space.editor, "POST", "/recordings", {
        body: `ID3 recording ${randomUUID()}`,
        headers: recordingHeaders,
      });

      expect(response.status).toBe(201);
      const { fileItemId: id } = recordingBody.parse(await response.json());
      const { rows } = await adminPool.query<{ tenant_id: string }>("SELECT tenant_id FROM items WHERE id = $1", [id]);
      expect(rows[0]?.tenant_id).toBe(space.id);
      expect(await count("items", space.id)).toBe(before.space.items + 1);
      expect(await count("recording_requests", space.id)).toBe(before.space.requests + 1);
      expect(await count("items", space.editor.tenantId)).toBe(before.personal.items);
      expect(await count("blobs", space.editor.tenantId)).toBe(before.personal.blobs);
    });

    it("is refused to a viewer with 403 space_read_only before the body is read, storing nothing", async () => {
      const before = { items: await count("items", space.id), blobs: await count("blobs", space.id) };

      const answer = await answerWithoutBody(`/api/spaces/${space.id}/api/recordings`, space.viewer, recordingHeaders);

      expect(answer).toEqual({ status: 403, body: READ_ONLY });
      expect({ items: await count("items", space.id), blobs: await count("blobs", space.id) }).toEqual(before);
    });
  });

  describe("a viewer", () => {
    it("reads the transcripts, the summaries, the speakers and their candidates, the action items and an event's tasks", async () => {
      const { transcriptId, eventId, personId } = await newTranscriptWithEvent();

      for (const path of [
        "/transcripts",
        `/transcripts/${transcriptId}`,
        `/transcripts/${transcriptId}/speakers`,
        `/transcript-summaries?eventIds=${eventId}`,
        `/events/${eventId}/transcript-action-items`,
        `/events/${eventId}/tasks`,
      ]) {
        const response = await inSpace(space.viewer, "GET", path);
        expect(response.status, path).toBe(200);
      }
      const candidates = candidatesBody.parse(
        await (await inSpace(space.viewer, "GET", `/transcripts/${transcriptId}/speaker-candidates`)).json(),
      );
      expect(candidates.self).toBeNull();
      expect(candidates.participants.map((participant) => participant.personId)).toContain(personId);
    });

    it("is refused every write on a transcript with 403 space_read_only and changes nothing", async () => {
      const { transcriptId } = await newTranscriptWithEvent();
      const before = await count("items", space.id);

      for (const [method, path, json] of [
        ["POST", `/transcriptions/${transcriptId}/rerun`, {}],
        ["DELETE", `/transcripts/${transcriptId}`, undefined],
        ["PUT", `/transcripts/${transcriptId}/speakers/SPEAKER_00`, { personId: null }],
        ["PUT", `/transcripts/${transcriptId}/action-items/0/state`, { state: "noted" }],
        ["POST", `/transcripts/${transcriptId}/action-items/0/task`, {}],
        ["DELETE", `/transcripts/${transcriptId}/action-items/0/task`, undefined],
      ] as const) {
        const response = await inSpace(space.viewer, method, path, json === undefined ? {} : { json });
        expect(response.status, `${method} ${path}`).toBe(403);
        expect(await response.json()).toEqual(READ_ONLY);
      }

      expect(await count("items", space.id)).toBe(before);
      expect((await inSpace(space.viewer, "GET", `/transcripts/${transcriptId}`)).status).toBe(200);
    });

    it("opens the page of a stored event", async () => {
      const { eventId } = await newTranscriptWithEvent();

      const response = await inSpace(space.viewer, "POST", `/events/pages/${eventId}`);

      expect(response.status).toBe(200);
      expect(eventPageBody.parse(await response.json()).eventId).toBe(eventId);
    });

    it("cannot materialize the page of a series occurrence", async () => {
      const seriesId = await runInTenant(space.id, async () => {
        const chokePoint = createChokePoint(runtimePool);
        const events = (await chokePoint.listDatabases()).find((candidate) => candidate.ownerModuleId === "events");
        if (!events) throw new Error("The space has no Events database");
        const series = await chokePoint.createItem({
          databaseId: events.id,
          properties: {
            name: "Space standup",
            date: "2026-10-12",
            timeFrom: "09:00",
            timeTo: "09:30",
            recurrence: { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] },
          },
        });
        return series.id;
      });
      const before = await count("items", space.id);

      const refused = await inSpace(space.viewer, "POST", `/events/pages/${seriesId}@2026-10-14`);

      expect(refused.status).toBe(403);
      expect(await count("items", space.id)).toBe(before);

      const created = await inSpace(space.editor, "POST", `/events/pages/${seriesId}@2026-10-14`);
      expect(created.status).toBe(201);
      expect(await count("items", space.id)).toBeGreaterThan(before);
    });
  });

  describe("an editor", () => {
    it("deletes a transcript of the space, which no longer lists it", async () => {
      const { transcriptId } = await newTranscriptWithEvent();

      const deleted = await inSpace(space.editor, "DELETE", `/transcripts/${transcriptId}`);

      expect(deleted.status).toBe(200);
      expect((await inSpace(space.viewer, "GET", `/transcripts/${transcriptId}`)).status).toBe(404);
    });

    it("names a speaker from the space's People", async () => {
      const { transcriptId, personId } = await newTranscriptWithEvent();

      const assigned = await inSpace(space.editor, "PUT", `/transcripts/${transcriptId}/speakers/SPEAKER_00`, {
        json: { personId },
      });

      expect(assigned.status).toBe(200);
    });
  });

  const actionItemStates = async (transcriptId: string): Promise<string[]> =>
    (
      await adminPool.query<{ state: string }>(
        "SELECT state FROM transcript_action_item_states WHERE tenant_id = $1 AND transcript_item_id = $2",
        [space.id, transcriptId],
      )
    ).rows.map((row) => row.state);

  const queuedTranscriptions = async (fileItemId: string): Promise<string[]> =>
    (
      await adminPool.query<{ key: string }>("SELECT key FROM graphile_worker.jobs WHERE key = $1", [
        `transcription-job:${fileItemId}`,
      ])
    ).rows.map((row) => row.key);

  async function stateWrite(json: { state: "noted" | null }): Promise<HeldWrite> {
    const { transcriptId } = await newTranscriptWithEvent();
    const path = `/transcripts/${transcriptId}/action-items/0/state`;
    if (json.state === null) {
      expect((await inSpace(space.editor, "PUT", path, { json: { state: "noted" } })).status).toBe(200);
    }
    return { method: "PUT", path, json, stored: () => actionItemStates(transcriptId) };
  }

  const WRITES: readonly HeldWriteCase[] = [
    { title: "notes an action item", status: 200, arrange: () => stateWrite({ state: "noted" }) },
    { title: "reopens an action item", status: 200, arrange: () => stateWrite({ state: null }) },
    {
      title: "undoes an action item whose task is in the Trash",
      status: 200,
      arrange: async () => {
        const { transcriptId } = await newTranscriptWithEvent();
        const path = `/transcripts/${transcriptId}/action-items/0/task`;
        const added = await inSpace(space.editor, "POST", path, { json: {} });
        expect(added.status).toBe(201);
        const { taskId } = actionItemTaskBody.parse(await added.json());
        expect((await inSpace(space.editor, "DELETE", `/items/${taskId}`)).status).toBe(200);
        return { method: "DELETE", path, json: {}, stored: () => actionItemStates(transcriptId) };
      },
    },
    {
      title: "requests a transcription",
      status: 202,
      arrange: async () => {
        const { fileItemId } = await newTranscriptWithEvent();
        return {
          method: "POST",
          path: "/transcriptions",
          json: { fileItemId },
          stored: () => queuedTranscriptions(fileItemId),
        };
      },
    },
    {
      title: "requests a transcription again",
      status: 202,
      arrange: async () => {
        const { transcriptId, fileItemId } = await newTranscriptWithEvent();
        return {
          method: "POST",
          path: `/transcriptions/${transcriptId}/rerun`,
          json: {},
          stored: () => queuedTranscriptions(fileItemId),
        };
      },
    },
  ];

  describeWritesHeldThroughDemotion(
    () => ({ server, spaceId: space.id, owner: space.owner, editor: space.editor }),
    WRITES,
  );

  it("serves nothing of a space's transcripts in the personal form of its members", async () => {
    const { transcriptId } = await newTranscriptWithEvent();

    const asked = async (caller: Caller) =>
      (await fetch(`${baseUrl}/api/transcripts/${transcriptId}`, { headers: caller.headers })).status;

    // A member is told where the transcript is; anybody else learns nothing.
    expect(await asked(space.editor)).toBe(410);
    expect(await asked(await newCaller())).toBe(404);
  });
});
