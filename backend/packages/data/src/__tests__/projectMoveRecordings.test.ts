import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { writeComputed } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { startProjectShareEnd } from "../projectTransfer/startProjectShareEnd.js";
import { createTranscriptRecord } from "../testSupport/transcriptFixtures.js";
import {
  clearQueue,
  newShareOwner,
  prepareShare,
  queuedJobs,
  runTransferStrictly,
  runTransfer,
  letLeaseRunOut,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { enqueueTranscriptionJob } from "../transcription/transcriptionJob.js";

const FOREIGN_NAME = "Meeting about the other client";
const TRANSCRIPTION_TASKS: readonly string[] = [
  CORE_TASK_NAMES.TRANSCRIPTION_JOB,
  CORE_TASK_NAMES.TRANSCRIPTION_CREATE,
];

let adminPool: Pool;
let pool: Pool;
let storageRoot: string;
let files: LocalFsBlobStorageWriter;
let previousStorage: string | undefined;

beforeAll(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "move-recordings-"));
  previousStorage = process.env.FILES_STORAGE_DIR;
  process.env.FILES_STORAGE_DIR = join(storageRoot, "files");
  files = new LocalFsBlobStorageWriter(process.env.FILES_STORAGE_DIR);
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
});

afterAll(async () => {
  if (previousStorage === undefined) delete process.env.FILES_STORAGE_DIR;
  else process.env.FILES_STORAGE_DIR = previousStorage;
  await pool?.end();
  await adminPool?.end();
  await rm(storageRoot, { recursive: true, force: true });
});

const rows = async (sql: string, params: unknown[]) =>
  (await adminPool.query<Record<string, unknown>>(sql, params)).rows;

const inTenant = <T>(owner: ShareOwner, work: () => Promise<T>): Promise<T> => runInTenant(owner.tenantId, work);

/** A recording with its audio in the owner's storage. */
async function newRecording(owner: ShareOwner, text: string): Promise<string> {
  return inTenant(owner, async () => {
    const blobId = await withTransaction(pool, async (client) => {
      const storageKey = await tenantBlobStorageKey(client, `files/${randomUUID()}-recording`);
      const written = await files.writeStream(storageKey, Readable.from([Buffer.from(text)]));
      return (await createBlob(client, { mimeType: "audio/mp4", storageKey, ...written })).id;
    });
    const item = await owner.world.run(() =>
      owner.world.cp.createItem({
        databaseId: owner.world.databaseId("files"),
        properties: { name: text, file: { blobId } },
      }),
    );
    return item.id;
  });
}

/** What the player reads of the recording in the tenant. */
async function audioOf(tenantId: string, fileItemId: string): Promise<string> {
  const [row] = await rows(
    `SELECT b.storage_key FROM items i JOIN blobs b ON b.tenant_id = i.tenant_id AND b.id::text = i.properties->'file'->>'blobId'
      WHERE i.tenant_id = $1 AND i.id = $2`,
    [tenantId, fileItemId],
  );
  if (!row) throw new Error("The recording names no blob of its tenant");
  return (await buffer(files.readStream(row.storage_key as string))).toString();
}

const computedOf = async (tenantId: string, itemId: string) =>
  (await rows("SELECT computed FROM items WHERE tenant_id = $1 AND id = $2", [tenantId, itemId]))[0]?.computed;

const transcriptionJobs = async () =>
  (await queuedJobs(adminPool)).filter((job) => TRANSCRIPTION_TASKS.includes(job.task));

describe("the recordings of a shared project", () => {
  let owner: ShareOwner;
  let projectId: string;
  let spaceId: string;
  const item = { file: "", transcript: "", unstarted: "", task: "" };
  let spaceAfter: { computed: unknown; fileComputed: unknown; jobs: unknown[]; rows: Record<string, unknown[]> };
  let leaked: unknown[];
  let audioInSpace: string[];

  beforeAll(async () => {
    owner = await newShareOwner(adminPool, pool);
    projectId = (await owner.world.newChain(1))[0]!;
    item.file = await newRecording(owner, "finished recording");
    item.unstarted = await newRecording(owner, "recording never transcribed");
    item.task = await owner.world.newLinkedItem("tasks", "project", projectId, { name: "Send the offer" });
    item.transcript = (
      await inTenant(owner, () =>
        createTranscriptRecord(pool, owner.world.databaseId("transcripts"), {
          name: "Call",
          link: `alldots://items/${item.file}`,
          segments: [{ speaker: "SPEAKER_00", text: "Hello", startsAt: 0, endsAt: 1 }],
        }),
      )
    ).id;
    await owner.world.link("projects", "transcripts", projectId, item.transcript);
    await inTenant(owner, () =>
      withTransaction(pool, async (client) => {
        const filesId = owner.world.databaseId("files");
        await writeComputed(client, filesId, item.file, "create", item.transcript);
        await writeComputed(client, filesId, item.file, "asr", { language: "en", chunks: {} });
        await writeComputed(client, filesId, item.file, "eventRecommendation", {
          recommendedEventId: null,
          reason: FOREIGN_NAME,
        });
        await client.query("INSERT INTO recording_requests (file_item_id, project_item_id) VALUES ($1, $2)", [
          item.unstarted,
          projectId,
        ]);
        await client.query("INSERT INTO item_automation (item_id, status) VALUES ($1, 'done')", [item.transcript]);
        await client.query(
          `INSERT INTO transcript_action_item_states (transcript_item_id, action_item_id, state, task_item_id)
           VALUES ($1, 0, 'added', $2)`,
          [item.transcript, item.task],
        );
      }),
    );

    const share = await prepareShare(adminPool, pool, owner, projectId);
    await clearQueue(adminPool);
    await runTransferStrictly(pool, share.id);
    spaceId = share.spaceTenantId;
    // The name is interpolated: it is one of the closed list of the type.
    const table = (name: "recording_requests" | "transcript_action_item_states" | "item_automation") =>
      rows(`SELECT * FROM ${name} WHERE tenant_id = $1`, [spaceId]);
    spaceAfter = {
      computed: await computedOf(spaceId, item.transcript),
      fileComputed: await computedOf(spaceId, item.file),
      jobs: await transcriptionJobs(),
      rows: {
        requests: await table("recording_requests"),
        states: await table("transcript_action_item_states"),
        automation: await table("item_automation"),
      },
    };
    leaked = await rows("SELECT id FROM items WHERE tenant_id = $1 AND to_jsonb(items)::text LIKE $2", [
      spaceId,
      `%${FOREIGN_NAME}%`,
    ]);
    audioInSpace = [await audioOf(spaceId, item.file), await audioOf(spaceId, item.unstarted)];
  });

  it("moves the recordings, whose audio still opens", () => {
    expect(audioInSpace).toEqual(["finished recording", "recording never transcribed"]);
  });

  it("takes the checkpoints along, but none that quotes the owner's other items", () => {
    expect(spaceAfter.fileComputed).toMatchObject({ create: item.transcript, asr: { language: "en", chunks: {} } });
    expect(spaceAfter.fileComputed).not.toHaveProperty("eventRecommendation");
    expect(spaceAfter.computed).toHaveProperty("segments");
    expect(leaked).toEqual([]);
  });

  it("takes the state of the transcription along and starts none", () => {
    expect(spaceAfter.rows.automation).toMatchObject([{ item_id: item.transcript, status: "done" }]);
    expect(spaceAfter.rows.requests).toMatchObject([{ file_item_id: item.unstarted, project_item_id: projectId }]);
    expect(spaceAfter.rows.states).toMatchObject([{ transcript_item_id: item.transcript, task_item_id: item.task }]);
    expect(spaceAfter.jobs).toEqual([]);
  });

  it("brings everything back to the owner", async () => {
    await clearQueue(adminPool);
    const back = await runAsSystem("test", () =>
      startProjectShareEnd(pool, { userId: owner.userId, projectId, trash: false }),
    );
    await runTransferStrictly(pool, back.id);

    expect(await audioOf(owner.tenantId, item.file)).toBe("finished recording");
    expect(await computedOf(owner.tenantId, item.file)).toMatchObject({
      create: item.transcript,
      eventRecommendation: { reason: FOREIGN_NAME },
    });
    expect(await rows("SELECT status FROM item_automation WHERE tenant_id = $1", [owner.tenantId])).toEqual([
      { status: "done" },
    ]);
    expect(
      await rows("SELECT task_item_id FROM transcript_action_item_states WHERE tenant_id = $1", [owner.tenantId]),
    ).toEqual([{ task_item_id: item.task }]);
    expect(await transcriptionJobs()).toEqual([]);
  });
});

describe("what a recording names on the other side of the share", () => {
  it("is empty while the project is shared and there again after the return", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const [projectId, other] = [(await owner.world.newChain(1))[0]!, (await owner.world.newChain(1))[0]!];
    const meeting = await owner.world.newLinkedItem("events", "project", projectId, {
      name: "Meeting",
      date: "2027-01-07",
    });
    const elsewhere = await owner.world.newLinkedItem("events", "project", other, {
      name: "Elsewhere",
      date: "2027-01-07",
    });
    const staying = await owner.world.newLinkedItem("tasks", "project", other, { name: "Call back" });
    const person = await owner.world.run(() =>
      owner.world.cp.createItem({ databaseId: owner.world.databaseId("people"), properties: { name: "Petr" } }),
    );
    const ofOther = await newRecording(owner, "request of another project");
    const moving = await newRecording(owner, "request of the shared project");
    const transcript = await inTenant(owner, () =>
      createTranscriptRecord(pool, owner.world.databaseId("transcripts"), { name: "Call" }),
    );
    await owner.world.link("projects", "transcripts", projectId, transcript.id);
    await inTenant(owner, () =>
      withTransaction(pool, async (client) => {
        await client.query(
          `INSERT INTO recording_requests (file_item_id, project_item_id, event_item_id)
           VALUES ($1, $2, $3), ($4, $5, $6)`,
          [ofOther, other, meeting, moving, projectId, elsewhere],
        );
        await client.query(
          `INSERT INTO transcript_action_item_states (transcript_item_id, action_item_id, state, task_item_id, owner_person_id)
           VALUES ($1, 0, 'added', $2, $3)`,
          [transcript.id, staying, person.id],
        );
      }),
    );
    const read = (tenantId: string) => async () => ({
      requests: await rows(
        "SELECT file_item_id, project_item_id, event_item_id FROM recording_requests WHERE tenant_id = $1 ORDER BY file_item_id",
        [tenantId],
      ),
      states: await rows(
        "SELECT task_item_id, owner_person_id FROM transcript_action_item_states WHERE tenant_id = $1",
        [tenantId],
      ),
    });
    const before = await read(owner.tenantId)();

    const share = await prepareShare(adminPool, pool, owner, projectId);
    await runTransferStrictly(pool, share.id);

    expect(await read(share.spaceTenantId)()).toEqual({
      requests: [{ file_item_id: moving, project_item_id: projectId, event_item_id: null }],
      states: [{ task_item_id: null, owner_person_id: null }],
    });
    expect((await read(owner.tenantId)()).requests).toEqual([
      { file_item_id: ofOther, project_item_id: other, event_item_id: null },
    ]);

    const back = await runAsSystem("test", () =>
      startProjectShareEnd(pool, { userId: owner.userId, projectId, trash: false }),
    );
    await runTransferStrictly(pool, back.id);
    expect(await read(owner.tenantId)()).toEqual(before);
  });

  it("leaves a link that moved with both its ends as the space cleared it", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const projectId = (await owner.world.newChain(1))[0]!;
    const task = await owner.world.newLinkedItem("tasks", "project", projectId, { name: "Call back" });
    const file = await newRecording(owner, "request cleared in the space");
    const transcript = await inTenant(owner, () =>
      createTranscriptRecord(pool, owner.world.databaseId("transcripts"), { name: "Call" }),
    );
    await owner.world.link("projects", "transcripts", projectId, transcript.id);
    await inTenant(owner, () =>
      withTransaction(pool, async (client) => {
        await client.query("INSERT INTO recording_requests (file_item_id, project_item_id) VALUES ($1, $2)", [
          file,
          projectId,
        ]);
        await client.query(
          `INSERT INTO transcript_action_item_states (transcript_item_id, action_item_id, state, task_item_id)
           VALUES ($1, 0, 'added', $2)`,
          [transcript.id, task],
        );
      }),
    );
    const share = await prepareShare(adminPool, pool, owner, projectId);
    await runTransferStrictly(pool, share.id);
    await rows("UPDATE recording_requests SET project_item_id = NULL WHERE tenant_id = $1", [share.spaceTenantId]);
    await rows(
      "UPDATE transcript_action_item_states SET state = 'dismissed', task_item_id = NULL WHERE tenant_id = $1",
      [share.spaceTenantId],
    );

    const back = await runAsSystem("test", () =>
      startProjectShareEnd(pool, { userId: owner.userId, projectId, trash: false }),
    );
    await runTransferStrictly(pool, back.id);

    expect(await rows("SELECT project_item_id FROM recording_requests WHERE tenant_id = $1", [owner.tenantId])).toEqual(
      [{ project_item_id: null }],
    );
    expect(
      await rows("SELECT state, task_item_id FROM transcript_action_item_states WHERE tenant_id = $1", [
        owner.tenantId,
      ]),
    ).toEqual([{ state: "dismissed", task_item_id: null }]);
  });
});

describe("a transcription that is under way", () => {
  async function shareWithJob(locked: boolean) {
    const owner = await newShareOwner(adminPool, pool);
    const projectId = (await owner.world.newChain(1))[0]!;
    const fileItemId = await newRecording(owner, "running recording");
    await inTenant(owner, () =>
      withTransaction(pool, (client) =>
        client.query("INSERT INTO recording_requests (file_item_id, project_item_id) VALUES ($1, $2)", [
          fileItemId,
          projectId,
        ]),
      ),
    );
    const share = await prepareShare(adminPool, pool, owner, projectId);
    await clearQueue(adminPool);
    await inTenant(owner, () => withTransaction(pool, (client) => enqueueTranscriptionJob(client, { fileItemId })));
    if (locked) {
      await adminPool.query("UPDATE graphile_worker._private_jobs SET locked_at = now(), locked_by = 'test'");
    }
    return { share, fileItemId };
  }

  it("is queued in the space when it was only waiting", async () => {
    const { share, fileItemId } = await shareWithJob(false);
    await runTransferStrictly(pool, share.id);
    expect(await transcriptionJobs()).toEqual([
      { task: CORE_TASK_NAMES.TRANSCRIPTION_JOB, tenantId: share.spaceTenantId, payload: { fileItemId } },
    ]);
  });

  it("holds the move while it runs, and no longer than ten minutes", async () => {
    const { share, fileItemId } = await shareWithJob(true);
    await runTransfer(pool, share.id);
    const inSpace = () =>
      rows("SELECT 1 FROM items WHERE tenant_id = $1 AND id = $2", [share.spaceTenantId, fileItemId]);
    expect(await inSpace()).toEqual([]);

    await adminPool.query("UPDATE project_transfers SET created_at = now() - interval '11 minutes' WHERE id = $1", [
      share.id,
    ]);
    await letLeaseRunOut(adminPool, share.id);
    await runTransferStrictly(pool, share.id);
    expect(await inSpace()).toHaveLength(1);
    expect((await transcriptionJobs()).map((job) => job.tenantId)).toContain(share.spaceTenantId);
  });
});
