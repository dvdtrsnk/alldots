// A project with events, a meeting with a page and its recording, moved into its space and back while the move is
// stopped at every few statements, beside a second tenant that has the same.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { sweepUnreferencedBlobs } from "../blobs/unreferencedBlobSweep.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { writeComputed } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { startProjectShareEnd } from "../projectTransfer/startProjectShareEnd.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  syncAccountCalendars,
  syncedEventId,
} from "../testSupport/accountCalendarFixture.js";
import { beforeStatementsAfter } from "../testSupport/lostConnection.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import {
  clearQueue,
  letLeaseRunOut,
  MOVE_MARK,
  newShareOwner,
  prepareShare,
  queuedJobs,
  runTransferStrictly,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { changeSeriesDay, openSeriesDay } from "../testSupport/seriesDayFixture.js";
import { snapshotTenant } from "../testSupport/tenantSnapshot.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createTranscriptRecord } from "../testSupport/transcriptFixtures.js";

/** Every so many statements of a move one is stopped at. */
const STATEMENT_STRIDE = 11;

/** Written and kept by the preparation that runs before a move, so no part of what a stopped move has to leave alone. */
const PREPARED_TABLES = ["project_transfer_blobs", "project_transfer_pages"];

let adminPool: Pool;
let pool: Pool;
let storageRoot: string;
let files: LocalFsBlobStorageWriter;
let previousStorage: string | undefined;

beforeAll(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "move-meetings-"));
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

/** A project with every kind of thing the two parts move. */
async function newProjectWithMeetings(owner: ShareOwner) {
  const { world } = owner;
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
  fake.putEvent("work", remoteEvent("review", { name: "Review", date: "2027-01-07", timeFrom: "10:00" }));
  await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
  const projectId = (await world.newChain(1))[0]!;
  const newEvent = (name: string, more: Record<string, unknown> = {}) =>
    world.newLinkedItem("events", "project", projectId, { name, date: "2027-01-06", timeFrom: "08:00", ...more });

  const bound = await syncedEventId(adminPool, owner.tenantId, "review");
  await world.link("events", "project", bound, projectId);
  const local = await newEvent("Kickoff");
  const series = await newEvent("Standup", { recurrence: { kind: "weekdays", days: ["wed"] } });
  const meeting = await newEvent("Meeting");
  const task = await world.newLinkedItem("tasks", "project", projectId, { name: "Send the offer" });

  const { changedDay, file, transcript } = await runInTenant(owner.tenantId, async () => {
    const changedDay = await openSeriesDay(pool, series, "2027-01-13", owner.userId);
    const cancelledDay = await openSeriesDay(pool, series, "2027-01-20", owner.userId);
    await changeSeriesDay(pool, changedDay, { name: "Standup with tea" });
    await createChokePoint(pool).softDeleteItem(world.databaseId("events"), cancelledDay);
    await writePageTextBlocks(pool, meeting, ["Agenda"]);
    const blobId = await withTransaction(pool, async (client) => {
      const storageKey = await tenantBlobStorageKey(client, `files/${randomUUID()}-meeting`);
      const written = await files.writeStream(storageKey, Readable.from([Buffer.from("meeting audio")]));
      return (await createBlob(client, { mimeType: "audio/mp4", storageKey, ...written })).id;
    });
    const { id: file } = await world.run(() =>
      world.cp.createItem({ databaseId: world.databaseId("files"), properties: { name: "Audio", file: { blobId } } }),
    );
    const { id: transcript } = await createTranscriptRecord(pool, world.databaseId("transcripts"), {
      name: "Meeting",
      link: `alldots://items/${file}`,
      segments: [{ speaker: "SPEAKER_00", text: "Hello", startsAt: 0, endsAt: 1 }],
    });
    await withTransaction(pool, async (client) => {
      await writeComputed(client, world.databaseId("files"), file, "create", transcript);
      await client.query(
        `INSERT INTO transcript_action_item_states (transcript_item_id, action_item_id, state, task_item_id)
         VALUES ($1, 0, 'added', $2)`,
        [transcript, task],
      );
    });
    return { changedDay, file, transcript };
  });
  await world.link("transcripts", "event", transcript, meeting);

  return {
    fake,
    projectId,
    file,
    itemIds: [projectId, bound, local, series, changedDay, meeting, task, file, transcript],
  };
}

/** The items that the tenant has among `itemIds`, with their names. */
async function namesIn(tenantId: string, itemIds: readonly string[]) {
  return rows(
    "SELECT id, properties->>'name' AS name FROM items WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY id",
    [tenantId, itemIds],
  );
}

async function audioOf(tenantId: string, fileItemId: string): Promise<string> {
  const [row] = await rows(
    `SELECT b.storage_key FROM items i JOIN blobs b ON b.tenant_id = i.tenant_id AND b.id::text = i.properties->'file'->>'blobId'
      WHERE i.tenant_id = $1 AND i.id = $2`,
    [tenantId, fileItemId],
  );
  if (!row) throw new Error("The recording names no blob of its tenant");
  return (await buffer(files.readStream(row.storage_key as string))).toString();
}

/** What the daily sweep two days later deletes in the tenant. */
const swept = (tenantId: string) =>
  runInTenant(tenantId, () => sweepUnreferencedBlobs(pool, files, new Date(Date.now() + 48 * 60 * 60 * 1000)));

/** Stops the move at every few statements, each time with nothing changed, and then lets it through. */
async function moveStopped(transferId: string, tenants: readonly string[]): Promise<void> {
  const snapshots = () =>
    Promise.all(
      tenants.map(async (tenantId) => {
        const snapshot = await snapshotTenant(adminPool, tenantId);
        return new Map([...snapshot].filter(([table]) => !PREPARED_TABLES.includes(table)));
      }),
    );
  const before = await snapshots();
  let committing = false;
  for (let stopAt = 0; !committing; stopAt += STATEMENT_STRIDE) {
    let index = 0;
    const interrupted = beforeStatementsAfter(pool, MOVE_MARK, async (statement) => {
      if (statement === "ROLLBACK") return;
      committing = statement === "COMMIT";
      if (index++ === stopAt || committing) throw new Error("The connection was lost");
    });
    await expect(runTransferStrictly(interrupted, transferId)).rejects.toThrow("The connection was lost");
    expect(await snapshots()).toEqual(before);
    await letLeaseRunOut(adminPool, transferId);
    await adminPool.query("UPDATE project_transfers SET attempts = 0 WHERE id = $1", [transferId]);
  }
  await runTransferStrictly(pool, transferId);
}

describe("a project with meetings and their recording", () => {
  it("has all of it after a move and a return that are stopped, and another tenant keeps its own", async () => {
    const stranger = await newShareOwner(adminPool, pool);
    await newProjectWithMeetings(stranger);
    const owner = await newShareOwner(adminPool, pool);
    const project = await newProjectWithMeetings(owner);
    const before = await namesIn(owner.tenantId, project.itemIds);
    expect(before).toHaveLength(project.itemIds.length);
    const provider = JSON.stringify(project.fake.events("work"));
    const strangerBefore = await snapshotTenant(adminPool, stranger.tenantId);

    const share = await prepareShare(adminPool, pool, owner, project.projectId);
    await clearQueue(adminPool);
    await moveStopped(share.id, [owner.tenantId, share.spaceTenantId]);

    expect(await namesIn(share.spaceTenantId, project.itemIds)).toEqual(before);
    expect(await namesIn(owner.tenantId, project.itemIds)).toEqual([]);
    expect(await audioOf(share.spaceTenantId, project.file)).toBe("meeting audio");
    expect(await swept(share.spaceTenantId)).toBe(0);
    expect(await audioOf(share.spaceTenantId, project.file)).toBe("meeting audio");

    const back = await runAsSystem("test", () =>
      startProjectShareEnd(pool, { userId: owner.userId, projectId: project.projectId, trash: false }),
    );
    await clearQueue(adminPool);
    await moveStopped(back.id, [owner.tenantId, share.spaceTenantId]);

    expect(await namesIn(owner.tenantId, project.itemIds)).toEqual(before);
    expect(await audioOf(owner.tenantId, project.file)).toBe("meeting audio");
    expect(await swept(owner.tenantId)).toBe(0);
    expect(await audioOf(owner.tenantId, project.file)).toBe("meeting audio");
    expect(
      await rows("SELECT state FROM transcript_action_item_states WHERE tenant_id = $1", [owner.tenantId]),
    ).toEqual([{ state: "added" }]);

    expect(JSON.stringify(project.fake.events("work"))).toBe(provider);
    const tasks = (await queuedJobs(adminPool)).map((job) => job.task);
    expect(tasks.filter((task) => /EventPush|InvitationRespond|Attendees|mailSend|transcription/i.test(task))).toEqual(
      [],
    );
    expect(await snapshotTenant(adminPool, stranger.tenantId)).toEqual(strangerBefore);
  });
});
