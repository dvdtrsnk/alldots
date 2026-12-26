import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { runAsSystem, runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { endEventSeries, splitEventSeries } from "../calendar/eventSeriesFuture.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { databaseArchiveWithClient, databaseRestoreWithClient } from "../chokePoint/databaseOps.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import type { PoolClient } from "pg";
import * as blobsStore from "../blobs/blobsStore.js";
import { withTransaction } from "../db/pool.js";
import { getOrCreateDoc } from "../docs/docsStore.js";
import { NotFoundError } from "../errors.js";
import { EVENTS_MODULE_ID, TASKS_MODULE_ID, TRANSCRIPTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { updateTaskRecurrenceTemplate } from "../tasks/taskRecurrenceStore.js";
import { createSpace } from "../tenancy/createSpace.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { deleteSpace } from "../tenancy/spaceDeletion.js";
import { leaveSpace, removeSpaceMember } from "../tenancy/spaceMembers.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  createTranscriptRecord,
  getTestPool,
  resetDatabase,
  startTaskSeries,
} from "../testSupport/testDb.js";
import { clearActionItemState, setActionItemState } from "../transcription/transcriptActionItemStates.js";
import { enqueueTranscriptionCreate, enqueueTranscriptionJob } from "../transcription/transcriptionJob.js";

// A scope that carries a member runs only while that member's membership is `active` in an `active` space, and a
// viewer's scope writes through no choke point entry. Everything runs on the runtime role pool.

const SPACE_NAME = "Shared";

interface Member {
  userId: string;
  role: SpaceMemberRole;
}

interface Space {
  id: string;
  owner: Member;
  editor: Member;
  viewer: Member;
  tasksDatabaseId: string;
}

let adminPool: Pool;
let pool: Pool;
let chokePoint: ChokePoint;

async function newUserId(): Promise<string> {
  const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
  const user = await createUser(adminPool, {
    email: `${randomUUID()}@example.test`,
    passwordHash: await hashPassword("s3cret-password"),
    tenantId,
  });
  await provisionTenant(pool, tenantId);
  return user.id;
}

const asSystem = <T>(fn: () => Promise<T>): Promise<T> => runAsSystem("test", fn);

async function newSpace(): Promise<Space> {
  const ownerId = await newUserId();
  const editorId = await newUserId();
  const viewerId = await newUserId();
  const id = await createSpace(pool, { ownerUserId: ownerId, name: SPACE_NAME });
  await asSystem(() =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, id, editorId, "editor");
      await activateMembership(client, id, viewerId, "viewer");
    }),
  );
  const tasks = await runInTenant(id, () =>
    withTransaction(pool, (client) => getDatabaseByModuleId(client, TASKS_MODULE_ID)),
  );
  if (!tasks) throw new Error("The space has no Tasks database");
  return {
    id,
    owner: { userId: ownerId, role: "owner" },
    editor: { userId: editorId, role: "editor" },
    viewer: { userId: viewerId, role: "viewer" },
    tasksDatabaseId: tasks.id,
  };
}

const inScope = <T>(space: Space, member: Member, fn: () => Promise<T>): Promise<T> =>
  runInSpace(space.id, { userId: member.userId, role: member.role }, fn);

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  chokePoint = createChokePoint(pool);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

/** The three ways code runs a statement in a scope: a pooled query, a transaction and a checked-out session. */
const STATEMENT_PATHS: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
  ["pool.query", () => pool.query("SELECT 1")],
  ["withTransaction", () => withTransaction(pool, (client) => client.query("SELECT 1"))],
  [
    "pool.connect",
    async () => {
      const client = await pool.connect();
      try {
        return await client.query("SELECT 1");
      } finally {
        client.release();
      }
    },
  ],
];

describe("a member scope", () => {
  const ENDINGS = [
    {
      label: "the membership was removed",
      end: (space: Space) =>
        asSystem(() =>
          removeSpaceMember(pool, {
            spaceId: space.id,
            actorUserId: space.owner.userId,
            memberUserId: space.editor.userId,
          }),
        ),
    },
    {
      label: "the member left",
      end: (space: Space) => asSystem(() => leaveSpace(pool, space.id, space.editor.userId)),
    },
    {
      label: "the space is deleting",
      end: (space: Space) =>
        asSystem(() =>
          deleteSpace(pool, { spaceId: space.id, actorUserId: space.owner.userId, confirmName: SPACE_NAME }),
        ),
    },
  ] as const;

  it.each(STATEMENT_PATHS)("runs a statement through %s while the membership is active", async (_label, run) => {
    const space = await newSpace();
    for (const member of [space.owner, space.editor, space.viewer]) {
      await expect(inScope(space, member, run)).resolves.toBeDefined();
    }
  });

  describe.each(ENDINGS)("when $label", ({ end }) => {
    it.each(STATEMENT_PATHS)("runs no statement through %s, the answer being a 404", async (_label, run) => {
      const space = await newSpace();
      await end(space);

      await expect(inScope(space, space.editor, run)).rejects.toBeInstanceOf(NotFoundError);
    });
  });
});

describe("a viewer scope", () => {
  interface Ids {
    tasksDatabaseId: string;
    itemId: string;
    otherItemId: string;
    propertyId: string;
    viewId: string;
  }

  const user = { type: "user" } as const;

  /** Every entry of the choke point that changes state, with arguments that reach its first statement. */
  const WRITES = {
    addPropertyOption: (cp, ids) => cp.addPropertyOption(ids.propertyId, { label: "x" }),
    addViewItem: (cp, ids) => cp.addViewItem({ viewId: ids.viewId, itemId: ids.itemId, actor: user }),
    archiveDatabase: (cp, ids) => cp.archiveDatabase(ids.tasksDatabaseId),
    changePropertyType: (cp, ids) => cp.changePropertyType(ids.propertyId, "text"),
    createDatabase: (cp) => cp.createDatabase({ name: "A viewer's database" }),
    createDatabaseWithProperties: (cp) => cp.createDatabaseWithProperties({ name: "A viewer's database" }, "Name", []),
    createInlineDatabase: (cp, ids) => cp.createInlineDatabase({ name: "Inline", parentItemId: ids.itemId }),
    createItem: (cp, ids) => cp.createItem({ databaseId: ids.tasksDatabaseId, properties: { name: "Viewer task" } }),
    createItemWithRelations: (cp, ids) =>
      cp.createItemWithRelations({
        databaseId: ids.tasksDatabaseId,
        properties: { name: "Viewer task" },
        relations: [],
      }),
    createProperty: (cp, ids) =>
      cp.createProperty({ databaseId: ids.tasksDatabaseId, key: "viewerNote", name: "Note", type: "text" }),
    createRelation: (cp, ids) =>
      cp.createRelation({
        relationPropertyId: ids.propertyId,
        callerItemId: ids.itemId,
        targetItemId: ids.otherItemId,
      }),
    createRelationProperty: (cp, ids) =>
      cp.createRelationProperty({
        sourceDatabaseId: ids.tasksDatabaseId,
        key: "viewerRelation",
        name: "Relation",
        targetDatabaseId: ids.tasksDatabaseId,
      }),
    createView: (cp, ids) => cp.createView({ databaseId: ids.tasksDatabaseId, type: "table", name: "Viewer view" }),
    deleteProperty: (cp, ids) => cp.deleteProperty(ids.propertyId),
    deletePropertyWithDatabase: (cp, ids) => cp.deletePropertyWithDatabase(ids.propertyId),
    deleteRelation: (cp, ids) =>
      cp.deleteRelation({
        relationPropertyId: ids.propertyId,
        callerItemId: ids.itemId,
        targetItemId: ids.otherItemId,
      }),
    deleteView: (cp, ids) => cp.deleteView({ id: ids.viewId, actor: user }),
    patchDatabase: (cp, ids) => cp.patchDatabase(ids.tasksDatabaseId, { name: "Renamed by a viewer" }),
    patchView: (cp, ids) => cp.patchView({ id: ids.viewId, actor: user, name: "Renamed by a viewer" }),
    purgeExpiredTrashSubtree: (cp, ids) => cp.purgeExpiredTrashSubtree(ids.itemId, new Date()),
    relinkValue: (cp, ids) => cp.relinkValue({ itemId: ids.itemId, propertyKey: "name" }),
    removePropertyOption: (cp, ids) => cp.removePropertyOption(ids.propertyId, "todo"),
    removeViewItem: (cp, ids) => cp.removeViewItem({ viewId: ids.viewId, itemId: ids.itemId, actor: user }),
    renameDatabase: (cp, ids) => cp.renameDatabase(ids.tasksDatabaseId, "Renamed by a viewer"),
    renameProperty: (cp, ids) => cp.renameProperty(ids.propertyId, "Renamed by a viewer"),
    reorderViewItem: (cp, ids) =>
      cp.reorderViewItem({ viewId: ids.viewId, itemId: ids.itemId, position: 0, actor: user }),
    restoreDatabase: (cp, ids) => cp.restoreDatabase(ids.tasksDatabaseId),
    restoreItem: (cp, ids) => cp.restoreItem(ids.tasksDatabaseId, ids.itemId),
    setRelation: (cp, ids) =>
      cp.setRelation({ relationPropertyId: ids.propertyId, callerItemId: ids.itemId, targetItemId: ids.otherItemId }),
    softDeleteItem: (cp, ids) => cp.softDeleteItem(ids.tasksDatabaseId, ids.itemId),
    unlinkValue: (cp, ids) => cp.unlinkValue({ itemId: ids.itemId, propertyKey: "name" }, "user"),
    updateItem: (cp, ids) =>
      cp.updateItem({ databaseId: ids.tasksDatabaseId, itemId: ids.itemId, propertiesPatch: { name: "Viewer edit" } }),
    updateProperty: (cp, ids) => cp.updateProperty(ids.propertyId, { name: "Renamed by a viewer" }),
    updatePropertyConfig: (cp, ids) => cp.updatePropertyConfig(ids.propertyId, {}),
    updatePropertyOption: (cp, ids) => cp.updatePropertyOption(ids.propertyId, "todo", { label: "x" }, "en"),
    updatePropertyWithDatabase: (cp, ids) =>
      cp.updatePropertyWithDatabase(ids.propertyId, { name: "Renamed by a viewer" }),
    updateRelation: (cp, ids) =>
      cp.updateRelation({
        relationPropertyId: ids.propertyId,
        callerItemId: ids.itemId,
        targetItemId: ids.otherItemId,
        metadata: {},
      }),
  } satisfies Record<string, (cp: ChokePoint, ids: Ids) => Promise<unknown>>;

  const READS = [
    "countItems",
    "countItemsBatch",
    "findItem",
    "findItemIncludingDeleted",
    "findPropertiesByKey",
    "findUserLocale",
    "getDatabase",
    "getDatabaseFacets",
    "getDerivedValuesForItems",
    "getItem",
    "getItemPath",
    "getProperty",
    "getPropertyByKey",
    "getValueLinksForItems",
    "getView",
    "listCuratedViews",
    "listDatabases",
    "listItemRelations",
    "listItems",
    "listProperties",
    "listRelatedCollections",
    "listViewItems",
    "listViewsByDatabase",
    "queryDatabaseItems",
    "queryView",
    "queryViewItems",
    "readAutomationForItems",
  ] as const;

  async function idsOf(space: Space): Promise<Ids> {
    return runInTenant(space.id, async () => {
      const first = await chokePoint.createItem({ databaseId: space.tasksDatabaseId, properties: { name: "One" } });
      const second = await chokePoint.createItem({ databaseId: space.tasksDatabaseId, properties: { name: "Two" } });
      const properties = await chokePoint.listProperties(space.tasksDatabaseId);
      const status = properties.find((property) => property.key === "status");
      const view = await chokePoint.createView({
        databaseId: space.tasksDatabaseId,
        type: "table",
        name: "Existing view",
      });
      if (!status) throw new Error("The Tasks database has no status property");
      return {
        tasksDatabaseId: space.tasksDatabaseId,
        itemId: first.id,
        otherItemId: second.id,
        propertyId: status.id,
        viewId: view.id,
      };
    });
  }

  async function writeAttempt(
    space: Space,
    scope: Member,
    name: keyof typeof WRITES,
    ids: Ids,
  ): Promise<Error | undefined> {
    const write: (cp: ChokePoint, ids: Ids) => Promise<unknown> = WRITES[name];
    try {
      await inScope(space, scope, () => write(chokePoint, ids));
      return undefined;
    } catch (error) {
      if (error instanceof Error) return error;
      throw error;
    }
  }

  const NAMES = Object.keys(WRITES).sort() as Array<keyof typeof WRITES>;

  // Writes a viewer may make: they change only the member's own rows (personalValues.test.ts covers them).
  const MEMBER_OWN_WRITES = ["setPersonalValues"];

  it("lists every entry of the choke point as a write or a read, so a new entry has to be classified", () => {
    expect([...NAMES, ...READS, ...MEMBER_OWN_WRITES].sort()).toEqual(Object.keys(chokePoint).sort());
  });

  // The scope's role is what the edge read; the row's role is what the transaction's re-read finds. The user holds a
  // `viewer` row, so a scope that still says `editor` is a request whose role changed after the edge read.
  describe.each([
    { label: "the edge read a viewer", scopeRole: "viewer" as const },
    { label: "the edge read an editor and the row has since become a viewer", scopeRole: "editor" as const },
  ])("when $label", ({ scopeRole }) => {
    it.each(NAMES)(
      "%s is refused with 403 space_read_only and an editor's scope is not refused for that reason",
      async (name) => {
        const space = await newSpace();
        const ids = await idsOf(space);
        const viewerScope: Member = { userId: space.viewer.userId, role: scopeRole };

        const refusal = await writeAttempt(space, viewerScope, name, ids);
        expect(refusal).toMatchObject({ status: 403, code: "space_read_only" });

        const editorRefusal = await writeAttempt(space, space.editor, name, ids);
        expect(editorRefusal).not.toMatchObject({ code: "space_read_only" });
      },
    );
  });

  it("leaves the rows of the space as they were", async () => {
    const space = await newSpace();
    const ids = await idsOf(space);
    const count = async (): Promise<string> => {
      const { rows } = await adminPool.query<{ items: string; properties: string; views: string; databases: string }>(
        `SELECT (SELECT count(*) FROM items WHERE tenant_id = $1)::text AS items,
                (SELECT count(*) FROM properties WHERE tenant_id = $1)::text AS properties,
                (SELECT count(*) FROM views WHERE tenant_id = $1)::text AS views,
                (SELECT count(*) FROM databases WHERE tenant_id = $1)::text AS databases`,
        [space.id],
      );
      return JSON.stringify(rows[0]);
    };
    const before = await count();
    for (const name of NAMES) await writeAttempt(space, space.viewer, name, ids);
    expect(await count()).toBe(before);
  });

  it("is refused a write whose editor twin succeeds", async () => {
    const space = await newSpace();
    const ids = await idsOf(space);

    const created = await inScope(space, space.editor, () =>
      chokePoint.createItem({ databaseId: ids.tasksDatabaseId, properties: { name: "Editor task" } }),
    );
    expect(created.properties.name).toBe("Editor task");
    await expect(
      inScope(space, space.viewer, () =>
        chokePoint.createItem({ databaseId: ids.tasksDatabaseId, properties: { name: "Viewer task" } }),
      ),
    ).rejects.toMatchObject({ code: "space_read_only" });
  });
});

describe("the writes beside the choke point that a viewer's scope refuses", () => {
  interface Rows {
    blobId: string;
    itemId: string;
    /** Its action item 0 is open, its action item 1 noted. */
    transcriptId: string;
    databaseId: string;
    archivedDatabaseId: string;
    seriesId: string;
    /** Repeats every Thursday from 22 October 2026. */
    eventSeriesId: string;
    actingUserId: string;
  }

  /** Every blob row write of `blobsStore`, with arguments that reach its first statement. */
  const BLOB_WRITES = {
    createBlob: (client, _rows) =>
      blobsStore.createBlob(client, { mimeType: "image/png", byteSize: 1, storageKey: `x/blobs/${randomUUID()}` }),
    deleteBlobIfUnreferenced: (client, rows) => blobsStore.deleteBlobIfUnreferenced(client, rows.blobId),
    deleteDerivedBlob: (client, rows) => blobsStore.deleteDerivedBlob(client, rows.blobId),
    findOrCreateBlob: (client, _rows) =>
      blobsStore.findOrCreateBlob(client, {
        mimeType: "image/png",
        byteSize: 1,
        storageKey: `x/blobs/${randomUUID()}`,
        contentHash: randomUUID(),
      }),
    recordDetectedBlobMimeType: (client, rows) =>
      blobsStore.recordDetectedBlobMimeType(client, rows.blobId, "image/png"),
  } satisfies Record<string, (client: PoolClient, rows: Rows) => Promise<unknown>>;

  const BLOB_READS = [
    "CLOSED_PROPOSAL_STATUSES",
    "effectiveBlobMimeTypeSql",
    "getBlob",
    "getBlobByContentHash",
    "getDetectedBlobMimeType",
    "listStandaloneBlobIdsCreatedBefore",
    "lockBlobById",
    "lockBlobsForReference",
    "tenantBlobStorageKey",
  ] as const;

  /** Erases what a member takes back or takes along when they go, so a viewer's scope does not refuse it. */
  const BLOB_MEMBER_OWN = ["deleteErasedBlob"];

  const actionItem = { taskItemId: null, ownerPersonId: null, state: "noted" } as const;

  /** Writes of other stores, with arguments that change a row. */
  const STORE_WRITES = {
    clearActionItemState: (client, rows) => clearActionItemState(client, rows.transcriptId, 1),
    databaseArchiveWithClient: (client, rows) => databaseArchiveWithClient(client, rows.databaseId),
    databaseRestoreWithClient: (client, rows) => databaseRestoreWithClient(client, rows.archivedDatabaseId),
    endEventSeries: (client, rows) =>
      endEventSeries(client, { seriesId: rows.eventSeriesId, from: "2026-10-29", userId: rows.actingUserId }),
    enqueueTranscriptionCreate: (client, rows) => enqueueTranscriptionCreate(client, { fileItemId: rows.itemId }),
    enqueueTranscriptionJob: (client, rows) => enqueueTranscriptionJob(client, { fileItemId: rows.itemId }),
    setActionItemState: (client, rows) =>
      setActionItemState(client, { ...actionItem, transcriptId: rows.transcriptId, actionItemId: 0 }),
    splitEventSeries: (client, rows) =>
      splitEventSeries(client, { seriesId: rows.eventSeriesId, from: "2026-10-29", userId: rows.actingUserId }),
    updateTaskRecurrenceTemplate: (client, rows) =>
      updateTaskRecurrenceTemplate(client, rows.seriesId, {
        name: "Renamed",
        timeFrom: null,
        timeTo: null,
        flagged: false,
        description: null,
      }),
  } satisfies Record<string, (client: PoolClient, rows: Rows) => Promise<unknown>>;

  const BLOB_NAMES = Object.keys(BLOB_WRITES).sort() as Array<keyof typeof BLOB_WRITES>;
  const STORE_NAMES = Object.keys(STORE_WRITES).sort() as Array<keyof typeof STORE_WRITES>;

  async function rowsOf(space: Space): Promise<Rows> {
    return runInTenant(space.id, async () => {
      const first = await chokePoint.createItem({ databaseId: space.tasksDatabaseId, properties: { name: "One" } });
      const blob = await withTransaction(pool, (client) =>
        blobsStore.createBlob(client, { mimeType: "image/png", byteSize: 1, storageKey: `${space.id}/blobs/probe` }),
      );
      const task = await chokePoint.createItem({
        databaseId: space.tasksDatabaseId,
        properties: { name: "Repeating", date: "2026-10-22" },
      });
      const seriesId = await startTaskSeries(pool, {
        databaseId: space.tasksDatabaseId,
        itemId: task.id,
        mode: "fixed",
        rule: { kind: "weekdays", days: ["thu"] },
      });
      const events = await withTransaction(pool, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
      if (!events) throw new Error("The space has no Events database");
      const eventSeries = await chokePoint.createItem({
        databaseId: events.id,
        properties: { name: "Yoga", date: "2026-10-22", recurrence: { kind: "weekdays", days: ["thu"] } },
      });
      const transcripts = await withTransaction(pool, (client) => getDatabaseByModuleId(client, TRANSCRIPTS_MODULE_ID));
      if (!transcripts) throw new Error("The space has no Transcripts database");
      const transcript = await createTranscriptRecord(pool, transcripts.id, { name: "Meeting" });
      await withTransaction(pool, (client) =>
        setActionItemState(client, { ...actionItem, transcriptId: transcript.id, actionItemId: 1 }),
      );
      const database = await chokePoint.createDatabase({ name: "Live" });
      const archived = await chokePoint.createDatabase({ name: "Archived" });
      await chokePoint.archiveDatabase(archived.id);
      return {
        blobId: blob.id,
        itemId: first.id,
        transcriptId: transcript.id,
        databaseId: database.id,
        archivedDatabaseId: archived.id,
        seriesId,
        eventSeriesId: eventSeries.id,
        actingUserId: space.editor.userId,
      };
    });
  }

  /** Every row the writes of both tables could change, and the queued transcription jobs of `rows.itemId`. */
  async function storedOf(space: Space, rows: Rows): Promise<unknown> {
    const { rows: stored } = await adminPool.query<{ stored: unknown }>(
      `SELECT jsonb_build_object(
         'blobs', (SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM blobs b WHERE b.tenant_id = $1),
         'archived', (SELECT jsonb_agg(id ORDER BY id) FROM databases WHERE tenant_id = $1 AND archived_at IS NOT NULL),
         'states', (SELECT jsonb_agg(action_item_id ORDER BY action_item_id)
                      FROM transcript_action_item_states WHERE tenant_id = $1),
         'events', (SELECT jsonb_agg(jsonb_build_array(i.id, i.deleted_at, i.properties) ORDER BY i.id)
                      FROM items i JOIN databases d ON d.id = i.database_id
                     WHERE i.tenant_id = $1 AND d.owner_module_id = $3),
         'templates', (SELECT jsonb_agg(template ORDER BY series_id) FROM task_recurrence WHERE tenant_id = $1),
         'jobs', (SELECT jsonb_agg(key ORDER BY key) FROM graphile_worker.jobs
                   WHERE key IN ('transcription-job:' || $2, 'transcription-create:' || $2))
       ) AS stored`,
      [space.id, rows.itemId, EVENTS_MODULE_ID],
    );
    return stored[0]?.stored;
  }

  it("lists every export of the blob store as a write or a read, so a new entry has to be classified", async () => {
    expect([...BLOB_NAMES, ...BLOB_READS, ...BLOB_MEMBER_OWN].sort()).toEqual(Object.keys(blobsStore).sort());
  });

  type Write = (client: PoolClient, rows: Rows) => Promise<unknown>;
  const EVERY_WRITE: ReadonlyArray<{ name: string; write: Write }> = [
    ...BLOB_NAMES.map((name) => ({ name, write: BLOB_WRITES[name] })),
    ...STORE_NAMES.map((name) => ({ name, write: STORE_WRITES[name] })),
  ];

  // As above: a viewer's own scope, and an editor's whose row has since become a viewer's.
  it.each(EVERY_WRITE.flatMap((entry) => (["viewer", "editor"] as const).map((role) => ({ ...entry, role }))))(
    "$name is refused a viewer whom the edge read as $role with 403 space_read_only and writes nothing",
    async ({ write, role }) => {
      const space = await newSpace();
      const rows = await rowsOf(space);
      const before = await storedOf(space, rows);

      await expect(
        inScope(space, { userId: space.viewer.userId, role }, () =>
          withTransaction(pool, (client) => write(client, rows)),
        ),
      ).rejects.toMatchObject({ status: 403, code: "space_read_only" });
      expect(await storedOf(space, rows)).toEqual(before);
    },
  );

  it.each(EVERY_WRITE)("$name changes the rows for an editor", async ({ write }) => {
    const space = await newSpace();
    const rows = await rowsOf(space);
    const before = await storedOf(space, rows);

    await inScope(space, space.editor, () => withTransaction(pool, (client) => write(client, rows)));

    expect(await storedOf(space, rows)).not.toEqual(before);
  });

  it("refuses a viewer the creation of a page document and serves it the existing one", async () => {
    const space = await newSpace();
    const rows = await rowsOf(space);
    const create = (member: Member, itemId: string) =>
      inScope(space, member, () => withTransaction(pool, (client) => getOrCreateDoc(client, itemId, "page")));

    await expect(create(space.viewer, rows.itemId)).rejects.toMatchObject({ status: 403, code: "space_read_only" });
    const created = await create(space.editor, rows.itemId);
    expect(created.itemId).toBe(rows.itemId);
    await expect(create(space.viewer, rows.itemId)).resolves.toMatchObject({ id: created.id });
  });
});
