import { z } from "zod";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { beforeAll, describe, expect, it } from "vitest";
import { composeProjectAgentGuidanceMarkdown, fingerprintGuidanceDriftSubject, runInTenant } from "@alldots/shared";
import { createTestTenant } from "@alldots/data/testSupport";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";
import { seedKeptMail, type KeptMailFixture } from "@alldots/data/testSupport/keptMail";
import {
  agentGuidanceDriftFindingsStore,
  CORE_AGENT_RUN_ACTION_ID,
  createAgentRun,
  createChokePoint,
  createHeartbeat,
  createDocStore,
  createItemWithClient,
  createPendingApprovalRequest,
  createRelationWithClient,
  ensureItemAutomation,
  finishAgentRun,
  transcriptionSourceLink,
  upsertMcpToolRegistration,
  writeComputed,
  TRANSCRIPT_MEETING_NOTES_COMPUTED_KEY,
  TRANSCRIPT_SEGMENTS_COMPUTED_KEY,
  TRANSCRIPTION_OWNER_PROCESS,
  ingestUploadedFile,
  insertValueLink,
  projectAgentGuidanceStore,
  provisionTenant,
  withTransaction,
  writeNotification,
} from "@alldots/data";
import {
  API_ENTRIES,
  DELETE,
  GET,
  Member,
  PATCH,
  POST,
  PUT,
  Request,
  adminPool,
  expectForeignLikeRandom,
  filesStorage,
  inSpaceForm,
  masked,
  newSpaceMember,
  pngBytesOf,
  pool,
  send,
  sendOk,
  tenantRowsFootprint,
} from "./tenantIsolationHarness.js";
import { expectItemsShownAsRead } from "./shownAsRead.js";

// ---------------------------------------------------------------------------------------------
// The space form of the routes
// ---------------------------------------------------------------------------------------------

/** What a tenant keeps for every request of the space cases: created once. */
interface StableSpaceRows {
  databaseId: string;
  targetDatabaseId: string;
  propertyId: string;
  viewId: string;
  /** A manual view; `itemId` of every request is one of its items. */
  curatedViewId: string;
  /** An item of `databaseId` whose `note` follows another item, for the link routes. */
  linkedItemId: string;
  blobId: string;
  /** A Files item every transcript of the tenant is linked to as its source. */
  sourceFileId: string;
  /** A person of the tenant, for the speaker routes. */
  personId: string;
  /** A ready export its owner requested. */
  exportId: string;
}

/** What a request in the space form names. The fresh part is created again for every request that consumes it. */
interface SpaceRowIds extends StableSpaceRows {
  /** A kept conversation of `projectItemId` with one message and one stored attachment. */
  mailThreadId: string;
  mailEmailId: string;
  mailAttachmentId: string;
  itemId: string;
  /** An item of the Projects database, whose `pinned` is personal. */
  projectItemId: string;
  targetItemId: string;
  trashedItemId: string;
  /** A view of `databaseId` that nothing else names, for the case that deletes it. */
  disposableViewId: string;
  /** An empty database that nothing else names, for the cases that archive it. */
  disposableDatabaseId: string;
  /** A property of `disposableDatabaseId` that nothing else names, for the case that deletes it. */
  disposablePropertyId: string;
  /** A multi-select property of `disposableDatabaseId` holding the option `one`. */
  optionPropertyId: string;
  archivedDatabaseId: string;
  /** The page `itemId` holds as a subpage. */
  subpageItemId: string;
  /** Not named by a request as an id: the block of `itemId`'s page that holds the subpage. */
  pageBlockId: string;
  /** Not named by a request as an id: the version token of `itemId`'s page. */
  pageEtag: string;
  /** Not named by a request as an id: the `ifVersion` of `itemId`. */
  itemVersion: string;
  /** An unread notification of the tenant's owner. */
  notificationId: string;
  /** An unread notification of each active member of the tenant, by user id. */
  notificationIds: Readonly<Record<string, string>>;
  /** A dated task that repeats nowhere and sits in no event. */
  taskId: string;
  /** A task in the event `eventId`. */
  hostedTaskId: string;
  /** A task planned for a day before today, which gives it a chain of days. */
  dayTimeTaskId: string;
  /** The current occurrence of a daily series of tasks anchored on 22 October 2026. */
  recurringTaskId: string;
  /** The series of `recurringTaskId`. */
  taskSeriesId: string;
  eventId: string;
  /** A series of events on weekdays from Monday 12 October 2026, which is its own event. */
  eventSeriesId: string;
  /** A calendar of the tenant that holds no Event. */
  calendarId: string;
  /** A Files item holding audio that no transcription was asked for. */
  fileItemId: string;
  /** A transcript of its own Files item and automation, linked to `eventId`, with one speaker and one action item. */
  transcriptId: string;
  /** A person of the tenant, for the speaker routes. */
  personId: string;
  /** A user automation of `projectItemId` that was not fired. */
  heartbeatId: string;
  /** An active drift finding of `projectItemId`. */
  findingId: string;
  /** Not named by a request as an id: the version of the instructions of `projectItemId`. */
  guidanceUpdatedAt: string;
  /** A failed run of `heartbeatId` that can be retried. */
  runId: string;
  /** A pending approval request of a finished run of `projectItemId`. */
  approvalRequestId: string;
  /** An MCP server without a connection, with one synced tool. */
  mcpServerItemId: string;
  mcpToolRegistrationId: string;
}

type SpaceIdSlot = Exclude<
  keyof SpaceRowIds,
  "guidanceUpdatedAt" | "itemVersion" | "pageBlockId" | "pageEtag" | "notificationIds"
>;

interface SpaceWorld {
  spaceAId: string;
  spaceBId: string;
  owner: Member;
  editor: Member;
  viewer: Member;
  onlyB: Member;
  nobody: Member;
  /** The tenant of the owner of A's space, which holds the owner's personal rows. */
  ownerTenantId: string;
}

let spaceWorld: SpaceWorld;
const stableSpaceRows = new Map<string, StableSpaceRows>();

const SPACE_PROPERTY_KEY = "note";
const SPACE_RELATION_KEY = "link";

/** Rows of a tenant through the choke point in the tenant's own scope; the database, property and view once. */
async function spaceRowsOf(tenantId: string): Promise<SpaceRowIds> {
  return runInTenant(tenantId, async () => {
    const chokePoint = createChokePoint(pool);
    let stable = stableSpaceRows.get(tenantId);
    if (!stable) {
      const database = await chokePoint.createDatabase({ name: "Space probe" });
      const target = await chokePoint.createDatabase({ name: "Space targets" });
      const property = await chokePoint.createProperty({
        databaseId: database.id,
        key: SPACE_PROPERTY_KEY,
        name: "Note",
        type: "text",
      });
      await chokePoint.createRelationProperty({
        sourceDatabaseId: database.id,
        key: SPACE_RELATION_KEY,
        name: "Link",
        targetDatabaseId: target.id,
        cardinality: "one_to_one",
      });
      const view = await chokePoint.createView({ databaseId: database.id, type: "table", name: "All rows" });
      const curatedView = await chokePoint.createView({
        type: "list",
        name: "Collection",
        config: { membership: "manual" },
      });
      const linkSource = await chokePoint.createItem({ databaseId: database.id, properties: { note: "source" } });
      const linked = await chokePoint.createItem({ databaseId: database.id, properties: { note: "target" } });
      await withTransaction(pool, (client) =>
        insertValueLink(client, {
          itemId: linked.id,
          propertyKey: SPACE_PROPERTY_KEY,
          ruleKey: "test",
          sources: [{ kind: "item", sourceItemId: linkSource.id, sourcePropertyKey: SPACE_PROPERTY_KEY }],
        }),
      );
      const files = (await chokePoint.listDatabases()).find((candidate) => candidate.ownerModuleId === "files");
      if (!files) throw new Error("The tenant has no Files database");
      const upload = await ingestUploadedFile(pool, {
        filesDatabaseId: files.id,
        filename: "probe.mp3",
        contentType: "audio/mpeg",
        // Starts with an ID3 tag so content detection treats the upload as audio.
        source: Readable.from([Buffer.from(`ID3 audio of ${randomUUID()}`)]),
        storageKeyPrefix: "files",
        maxBytes: 1024,
        storage: filesStorage,
      });
      const sourceFile = (
        await ingestUploadedFile(pool, {
          filesDatabaseId: files.id,
          filename: "space-recording.mp3",
          contentType: "audio/mpeg",
          source: Readable.from([Buffer.from(`ID3 audio of ${randomUUID()}`)]),
          storageKeyPrefix: "files",
          maxBytes: 1024,
          storage: filesStorage,
        })
      ).item;
      const peopleDatabase = (await chokePoint.listDatabases()).find(
        (candidate) => candidate.ownerModuleId === "people",
      );
      if (!peopleDatabase) throw new Error("The tenant has no People database");
      const person = await chokePoint.createItem({
        databaseId: peopleDatabase.id,
        properties: { name: "Space speaker" },
      });
      const exportId = await withTransaction(pool, async (client) => {
        const { rows: owners } = await client.query<{ user_id: string }>(
          "SELECT user_id FROM tenant_memberships WHERE tenant_id = app_tenant_default() AND role = 'owner' AND state = 'active'",
        );
        if (!owners[0]) throw new Error("The tenant has no owner to export for");
        // Raw SQL: the cases need an archive to download, not one built by a run of the worker for each tenant.
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO tenant_exports (requested_by, status, storage_key, byte_size, completed_at, expires_at)
           VALUES ($1, 'ready', $2, 3, now(), now() + interval '7 days') RETURNING id`,
          [owners[0].user_id, `${tenantId}/exports/probe.zip`],
        );
        return rows[0]!.id;
      });
      await filesStorage.writeStream(`${tenantId}/exports/probe.zip`, Readable.from([Buffer.from("zip")]));
      stable = {
        databaseId: database.id,
        targetDatabaseId: target.id,
        propertyId: property.id,
        viewId: view.id,
        curatedViewId: curatedView.id,
        linkedItemId: linked.id,
        blobId: upload.blob.id,
        sourceFileId: sourceFile.id,
        personId: person.id,
        exportId,
      };
      stableSpaceRows.set(tenantId, stable);
    }
    const item = await chokePoint.createItem({ databaseId: stable.databaseId, properties: {} });
    const targetItem = await chokePoint.createItem({ databaseId: stable.targetDatabaseId, properties: {} });
    const projects = (await chokePoint.listDatabases()).find((candidate) => candidate.ownerModuleId === "projects");
    if (!projects) throw new Error("The tenant has no Projects database");
    const project = await chokePoint.createItem({ databaseId: projects.id, properties: { name: "Space project" } });
    const { rows: owners } = await withTransaction(pool, (client) =>
      client.query<{ user_id: string }>(
        "SELECT user_id FROM tenant_memberships WHERE tenant_id = app_tenant_default() AND role = 'owner' AND state = 'active'",
      ),
    );
    if (!owners[0]) throw new Error("The tenant has no owner to keep mail for");
    const mail: KeptMailFixture = await seedKeptMail(pool, { userId: owners[0].user_id, projectId: project.id });
    const trashed = await chokePoint.createItem({ databaseId: stable.databaseId, properties: {} });
    await chokePoint.softDeleteItem(stable.databaseId, trashed.id);
    const relation = (await chokePoint.listProperties(stable.databaseId)).find(
      (candidate) => candidate.key === SPACE_RELATION_KEY,
    );
    if (!relation) throw new Error("The probe database has no relation property");
    await chokePoint.createRelation({
      relationPropertyId: relation.id,
      callerItemId: item.id,
      targetItemId: targetItem.id,
    });
    await chokePoint.addViewItem({ viewId: stable.curatedViewId, itemId: item.id, actor: { type: "user" } });
    const disposableView = await chokePoint.createView({
      databaseId: stable.databaseId,
      type: "table",
      name: "Disposable",
    });
    const disposable = await chokePoint.createDatabase({ name: "Space disposable" });
    const disposableProperty = await chokePoint.createProperty({
      databaseId: disposable.id,
      key: "scratch",
      name: "Scratch",
      type: "text",
    });
    const optionProperty = await chokePoint.createProperty({
      databaseId: disposable.id,
      key: "choice",
      name: "Choice",
      type: "multi_select",
      config: { options: [{ key: "one", label: "One" }] },
    });
    const archived = await chokePoint.createDatabase({ name: "Space archived" });
    await chokePoint.archiveDatabase(archived.id);
    const docs = createDocStore(pool);
    const subpage = await docs.createSubpage({ parent: { itemId: item.id }, title: "Space page" }, "user");
    const created = subpage.pages[0];
    if (!created) throw new Error("The probe item has no subpage");
    const page = await docs.readPageMarkdown(item.id);
    // Read after the relation and page writes, which may have bumped the version.
    const current = await chokePoint.findItem(item.id);
    if (!current) throw new Error("The probe item disappeared");
    const notifications = await withTransaction(pool, async (client) => {
      const { rows: members } = await client.query<{ user_id: string; role: string }>(
        "SELECT user_id, role FROM tenant_memberships WHERE tenant_id = app_tenant_default() AND state = 'active'",
      );
      const ids: Record<string, string> = {};
      for (const member of members) {
        ids[member.user_id] = await writeNotification(client, {
          userId: member.user_id,
          kind: "task_assigned",
          titleParams: { assigner: "Someone" },
          linkHref: null,
          sourceTable: "items",
          sourceId: randomUUID(),
          transitionInstance: "1",
        });
      }
      return { ids, ownerId: members.find((member) => member.role === "owner")?.user_id };
    });
    const ownersNotification =
      notifications.ownerId === undefined ? undefined : notifications.ids[notifications.ownerId];
    if (ownersNotification === undefined) throw new Error("The tenant has no owner to notify");
    const heartbeat = await withTransaction(pool, (client) =>
      createHeartbeat(client, {
        projectItemId: project.id,
        name: "Space automation",
        rule: { kind: "interval", minutes: 60 },
        actionId: CORE_AGENT_RUN_ACTION_ID,
        actionConfig: { task: "Probe" },
        origin: "user",
      }),
    );
    const ownerUserId = notifications.ownerId;
    if (ownerUserId === undefined) throw new Error("The tenant has no owner to name in the instructions");
    const guidance = await withTransaction(pool, (client) =>
      projectAgentGuidanceStore.upsert(client, {
        projectItemId: project.id,
        ownerUserId,
        markdown: composeProjectAgentGuidanceMarkdown({
          purpose: "Probe",
          allowed: "",
          notAllowed: "",
          generalInstructions: "",
        }),
      }),
    );
    const subject = { operation: "items.delete", databaseId: null };
    const { finding } = await withTransaction(pool, (client) =>
      agentGuidanceDriftFindingsStore.upsertActive(client, {
        projectItemId: project.id,
        fingerprint: fingerprintGuidanceDriftSubject(project.id, "permission", subject),
        payload: {
          kind: "permission",
          subject,
          claim: "Guidance allows deleting tasks",
          guidanceExcerpt: "Delete tasks freely",
          manifestFacts: ["items.delete is not granted"],
          severity: "blocking",
        },
        seenAt: new Date(),
      }),
    );
    const databases = await chokePoint.listDatabases();
    const moduleDatabaseId = (moduleId: string): string => {
      const found = databases.find((candidate) => candidate.ownerModuleId === moduleId);
      if (!found) throw new Error(`The tenant has no ${moduleId} database`);
      return found.id;
    };
    const tasksDatabaseId = moduleDatabaseId("tasks");
    const eventsDatabaseId = moduleDatabaseId("events");
    const user = { writerKind: "user" } as const;
    const task = await chokePoint.createItem({
      databaseId: tasksDatabaseId,
      properties: { name: "Space task", date: "2026-10-22" },
    });
    const hostedTask = await chokePoint.createItem({
      databaseId: tasksDatabaseId,
      properties: { name: "Hosted task", date: "2026-10-22" },
    });
    const event = await chokePoint.createItem({
      databaseId: eventsDatabaseId,
      properties: { name: "Space event", date: "2026-10-16" },
    });
    // A binding is made by attaching an account calendar Event, which this tenant has none of.
    await adminPool.query(
      "INSERT INTO space_event_bindings (tenant_id, event_id, user_id, role, calendar_item_id, writable, private_details, merged, state, ended_at) VALUES ($1, $2, NULL, 'sourceOfTruth', gen_random_uuid(), true, false, false, 'ended', now())",
      [tenantId, event.id],
    );
    const hostEvents = (await chokePoint.listProperties(tasksDatabaseId)).find(
      (candidate) => candidate.key === "hostEvents",
    );
    if (!hostEvents) throw new Error("The tenant's Tasks has no hostEvents property");
    await withTransaction(pool, (client) =>
      createRelationWithClient(
        client,
        {
          relationPropertyId: hostEvents.id,
          callerItemId: hostedTask.id,
          targetItemId: event.id,
          metadata: { addedAt: new Date().toISOString() },
        },
        { ownerProcess: "tasks" },
      ),
    );
    // A task planned for a day before today lands on today, with the planned day as the start of its chain.
    const dayTimeTask = await chokePoint.createItem(
      {
        databaseId: tasksDatabaseId,
        properties: { name: "Space chain", date: "2026-11-20", timeFrom: "18:00" },
      },
      undefined,
      undefined,
      user,
    );
    const plannedTask = await chokePoint.createItem({
      databaseId: tasksDatabaseId,
      properties: { name: "Space series", date: "2026-10-22" },
    });
    const recurringTask = await chokePoint.updateItem(
      { databaseId: tasksDatabaseId, itemId: plannedTask.id, propertiesPatch: { recurrence: { preset: "daily" } } },
      undefined,
      undefined,
      user,
    );
    const taskSeriesId = recurringTask.properties.seriesId;
    if (typeof taskSeriesId !== "string") throw new Error("The recurring task has no series");
    const eventSeries = await chokePoint.createItem({
      databaseId: eventsDatabaseId,
      properties: {
        name: "Space standup",
        date: "2026-10-12",
        timeFrom: "09:00",
        timeTo: "09:30",
        recurrence: { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] },
      },
    });
    const calendar = await chokePoint.createItem({
      databaseId: moduleDatabaseId("calendars"),
      properties: { name: "Space calendar" },
    });
    const filesDatabaseId = moduleDatabaseId("files");
    const transcriptsDatabaseId = moduleDatabaseId("transcripts");
    const audioFile = await chokePoint.createItem({
      databaseId: filesDatabaseId,
      properties: { name: "Space audio", file: { blobId: stable.blobId } },
    });
    const transcriptId = await withTransaction(pool, async (client) => {
      // The link and the status belong to the transcription process, the segments and notes are computed values.
      const item = await createItemWithClient(
        client,
        {
          databaseId: transcriptsDatabaseId,
          properties: { name: "Space transcript", status: "done", link: transcriptionSourceLink(stable.sourceFileId) },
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
    const { runId, approvalRequestId } = await withTransaction(pool, async (client) => {
      // Raw SQL: only the sweep inserts an occurrence, at a time the test cannot set.
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO heartbeat_occurrences (heartbeat_id, scheduled_for, rule_snapshot, status)
         VALUES ($1, now(), '{"kind":"interval","minutes":60}'::jsonb, 'failed') RETURNING id`,
        [heartbeat.id],
      );
      const failed = await createAgentRun(client, {
        projectItemId: project.id,
        heartbeatId: heartbeat.id,
        heartbeatOccurrenceId: rows[0]!.id,
        triggeredBy: "heartbeat",
        task: "Probe",
      });
      await finishAgentRun(client, failed.id, "error", "internal");
      const asking = await createAgentRun(client, {
        projectItemId: project.id,
        triggeredBy: "heartbeat",
        task: "Probe",
      });
      await finishAgentRun(client, asking.id, "done", "Asked");
      const request = await createPendingApprovalRequest(client, {
        agentRunId: asking.id,
        toolName: "probe.tool",
        riskClass: "write",
        payload: { moduleToolName: "probe.tool", args: {} },
        resourceSnapshot: { kind: "module_tool", resourceId: "probe.tool", sha256: null },
      });
      return { runId: failed.id, approvalRequestId: request.id };
    });
    const mcpServer = await chokePoint.createItem({
      databaseId: moduleDatabaseId("mcpServers"),
      properties: {
        name: "Space server",
        active: true,
        connectionConfig: { transport: "http", url: "https://mcp.example.test/mcp" },
      },
    });
    const registration = await upsertMcpToolRegistration(pool, {
      mcpServerItemId: mcpServer.id,
      toolName: "probe",
      toolSchema: {},
    });
    const eventRelation = (await chokePoint.listProperties(transcriptsDatabaseId)).find(
      (candidate) => candidate.key === "event",
    );
    if (!eventRelation) throw new Error("The tenant's Transcripts has no event relation");
    await chokePoint.createRelation({
      relationPropertyId: eventRelation.id,
      callerItemId: transcriptId,
      targetItemId: event.id,
    });
    return {
      mailThreadId: mail.threadId,
      mailEmailId: mail.emailId,
      mailAttachmentId: mail.attachmentId,
      fileItemId: audioFile.id,
      transcriptId,
      taskId: task.id,
      hostedTaskId: hostedTask.id,
      dayTimeTaskId: dayTimeTask.id,
      recurringTaskId: recurringTask.id,
      taskSeriesId,
      eventId: event.id,
      eventSeriesId: eventSeries.id,
      calendarId: calendar.id,
      ...stable,
      notificationId: ownersNotification,
      notificationIds: notifications.ids,
      itemId: item.id,
      projectItemId: project.id,
      targetItemId: targetItem.id,
      trashedItemId: trashed.id,
      disposableViewId: disposableView.id,
      disposableDatabaseId: disposable.id,
      disposablePropertyId: disposableProperty.id,
      optionPropertyId: optionProperty.id,
      archivedDatabaseId: archived.id,
      subpageItemId: created.pageItemId,
      pageBlockId: created.blockId,
      pageEtag: page.etag,
      itemVersion: current.version,
      heartbeatId: heartbeat.id,
      findingId: finding.id,
      guidanceUpdatedAt: guidance.updatedAt,
      runId,
      approvalRequestId,
      mcpServerItemId: mcpServer.id,
      mcpToolRegistrationId: registration.id,
    };
  });
}

interface SpaceCase {
  /** The status every permitted caller gets. */
  success: number;
  /** The ids the request names; each is tried with an id of another tenant. */
  slots: readonly SpaceIdSlot[];
  /** The status a foreign id gets when it is not a 4xx: a bulk route answers 200 with a refusal per id. */
  foreignStatus?: number;
  /** `member` is the caller of the request; a foreign-id request names no caller and reads the ids as they are. */
  build: (ids: SpaceRowIds, member?: Member) => Request;
  /** What a caller needs of their own before the request can succeed. */
  prepare?: (member: Member, spaceId: string, ids: SpaceRowIds) => Promise<void>;
}

/** Habits are each person's own switch, asked in their personal tenant also for a request in a space. */
async function switchHabitsOn(member: Member): Promise<void> {
  await sendOk(member, PATCH("/api/app-modules", { modules: { habits: true } }));
}

async function trackHabit(member: Member, spaceId: string, ids: SpaceRowIds): Promise<void> {
  await switchHabitsOn(member);
  await sendOk(member, inSpaceForm(spaceId, PUT(`/api/tasks/series/${ids.taskSeriesId}/habit`)));
}

/**
 * One case per entry that declares `space`. An entry without it needs none: its space form is refused for everyone.
 */
export const SPACE_CASES: Record<string, SpaceCase> = {
  "move item to project": {
    success: 200,
    slots: ["taskId", "projectItemId"],
    build: (ids) => POST(`/api/items/${ids.taskId}/move-to-project`, { projectId: ids.projectItemId }),
  },
  "mail threads": {
    success: 200,
    slots: ["projectItemId"],
    // The list of an unknown or foreign project is empty.
    foreignStatus: 200,
    build: (ids) => GET(`/api/mail/threads?projectId=${ids.projectItemId}`),
  },
  "mail thread detail": {
    success: 200,
    slots: ["mailThreadId"],
    build: (ids) => GET(`/api/mail/threads/${ids.mailThreadId}`),
  },
  "mail thread task create": {
    success: 201,
    slots: ["mailThreadId"],
    build: (ids) => POST(`/api/mail/threads/${ids.mailThreadId}/tasks`, { name: "Kept mail task" }),
  },
  "mail thread project remove": {
    success: 200,
    slots: ["mailThreadId", "projectItemId"],
    build: (ids) => DELETE(`/api/mail/threads/${ids.mailThreadId}/project?projectId=${ids.projectItemId}`),
  },
  "mail message content": {
    success: 200,
    slots: ["mailEmailId"],
    build: (ids) => GET(`/api/mail/messages/${ids.mailEmailId}/content`),
  },
  "mail attachment save": {
    success: 200,
    slots: ["mailEmailId", "mailAttachmentId"],
    build: (ids) => POST(`/api/mail/messages/${ids.mailEmailId}/attachments/${ids.mailAttachmentId}/save`),
  },
  "approval queue": { success: 200, slots: [], build: () => GET("/api/approval-requests") },
  "approval request count": { success: 200, slots: [], build: () => GET("/api/approval-requests/count") },
  "approval request detail": {
    success: 200,
    slots: ["approvalRequestId"],
    build: (ids) => GET(`/api/approval-requests/${ids.approvalRequestId}`),
  },
  "approval decision": {
    success: 200,
    slots: ["approvalRequestId"],
    build: (ids) => PATCH(`/api/approval-requests/${ids.approvalRequestId}`, { decision: "rejected" }),
  },
  "list agent runs": {
    success: 200,
    slots: ["projectItemId"],
    // The list of an unknown or foreign project is empty.
    foreignStatus: 200,
    build: (ids) => GET(`/api/agent-runs?projectItemId=${ids.projectItemId}`),
  },
  "agent run detail": { success: 200, slots: ["runId"], build: (ids) => GET(`/api/agent-runs/${ids.runId}`) },
  "agent run steps": { success: 200, slots: ["runId"], build: (ids) => GET(`/api/agent-runs/${ids.runId}/steps`) },
  "retry agent run": { success: 202, slots: ["runId"], build: (ids) => POST(`/api/agent-runs/${ids.runId}/retry`) },
  "project database grants": {
    success: 200,
    slots: ["projectItemId"],
    build: (ids) => GET(`/api/projects/${ids.projectItemId}/database-grants`),
  },
  "project database grant set": {
    success: 200,
    slots: ["projectItemId", "databaseId"],
    build: (ids) =>
      PATCH(`/api/projects/${ids.projectItemId}/database-grants`, { databaseId: ids.databaseId, access: "none" }),
  },
  "project mcp grants": {
    success: 200,
    slots: ["projectItemId"],
    // Every project of a tenant lists the tenant's own tools, so an unknown or foreign id lists them ungranted.
    foreignStatus: 200,
    build: (ids) => GET(`/api/projects/${ids.projectItemId}/mcp-grants`),
  },
  "project mcp grant toggle": {
    success: 200,
    // The route writes a grant for any project id; the personal case compares a foreign one with a random one.
    slots: ["mcpToolRegistrationId"],
    build: (ids) =>
      PATCH(`/api/projects/${ids.projectItemId}/mcp-grants/${ids.mcpToolRegistrationId}`, { granted: true }),
  },
  "mcp tool registration reclassify": {
    success: 200,
    slots: ["mcpToolRegistrationId"],
    build: (ids) =>
      PATCH(`/api/mcp-tool-registrations/${ids.mcpToolRegistrationId}`, { requiresApproval: false, riskClass: "read" }),
  },
  // The server has no connection, so the sync is refused at the connection factory.
  "mcp server sync": {
    success: 502,
    slots: ["mcpServerItemId"],
    build: (ids) => POST(`/api/mcp-servers/${ids.mcpServerItemId}/sync`, {}),
  },
  "list mcp servers": { success: 200, slots: [], build: () => GET("/api/mcp-servers") },
  "project heartbeats": {
    success: 200,
    slots: ["projectItemId"],
    build: (ids) => GET(`/api/projects/${ids.projectItemId}/heartbeats`),
  },
  "create project heartbeat": {
    success: 201,
    slots: ["projectItemId"],
    build: (ids) =>
      POST(`/api/projects/${ids.projectItemId}/heartbeats`, {
        name: "Space weekly",
        rule: { kind: "weekly", days: ["mon"], at: "08:30" },
        task: "Plan the week",
      }),
  },
  "set heartbeat enabled": {
    success: 200,
    slots: ["heartbeatId"],
    build: (ids) => PATCH(`/api/heartbeats/${ids.heartbeatId}`, { name: "Renamed", enabled: false }),
  },
  "trigger heartbeat": {
    success: 202,
    slots: ["heartbeatId"],
    build: (ids) => POST(`/api/heartbeats/${ids.heartbeatId}/trigger`, {}),
  },
  "project guidance read": {
    success: 200,
    slots: ["projectItemId"],
    build: (ids) => GET(`/api/projects/${ids.projectItemId}/agent-guidance`),
  },
  "project guidance save": {
    success: 200,
    slots: ["projectItemId"],
    build: (ids) =>
      PUT(`/api/projects/${ids.projectItemId}/agent-guidance`, {
        sections: { purpose: "Written in a space", allowed: "", notAllowed: "", generalInstructions: "" },
        expectedUpdatedAt: ids.guidanceUpdatedAt,
      }),
  },
  "project guidance drift read": {
    success: 200,
    slots: ["projectItemId"],
    build: (ids) => GET(`/api/projects/${ids.projectItemId}/agent-guidance/drift`),
  },
  "guidance drift resolve": {
    success: 200,
    slots: ["findingId"],
    build: (ids) =>
      POST(`/api/agent-guidance-drift/${ids.findingId}/resolve`, {
        choice: "dismiss",
        expectedGuidanceUpdatedAt: ids.guidanceUpdatedAt,
      }),
  },
  "list databases": { success: 200, slots: [], build: () => GET("/api/databases?limit=200") },
  "sync changes since a cursor": { success: 200, slots: [], build: () => GET("/api/sync/changes") },
  "calendar reminders": {
    success: 200,
    slots: [],
    build: () => GET("/api/calendar/reminders?from=2026-10-16T00%3A00%3A00Z"),
  },
  "recording upload": {
    success: 201,
    slots: [],
    build: () => ({
      method: "POST",
      path: "/api/recordings",
      body: `ID3 recording ${randomUUID()}`,
      headers: { "Content-Type": "audio/mpeg", "X-Filename": "space.mp3" },
    }),
  },
  "create transcription": {
    success: 202,
    slots: ["fileItemId"],
    build: (ids) => POST("/api/transcriptions", { fileItemId: ids.fileItemId }),
  },
  "transcription rerun": {
    success: 202,
    slots: ["transcriptId"],
    build: (ids) => POST(`/api/transcriptions/${ids.transcriptId}/rerun`, {}),
  },
  "transcript list": { success: 200, slots: [], build: () => GET("/api/transcripts") },
  "transcript detail": {
    success: 200,
    slots: ["transcriptId"],
    build: (ids) => GET(`/api/transcripts/${ids.transcriptId}`),
  },
  "transcript delete": {
    success: 200,
    slots: ["transcriptId"],
    build: (ids) => DELETE(`/api/transcripts/${ids.transcriptId}`),
  },
  "transcript speakers": {
    success: 200,
    slots: ["transcriptId"],
    build: (ids) => GET(`/api/transcripts/${ids.transcriptId}/speakers`),
  },
  "transcript speaker candidates": {
    success: 200,
    slots: ["transcriptId"],
    build: (ids) => GET(`/api/transcripts/${ids.transcriptId}/speaker-candidates`),
  },
  "transcript speaker assign": {
    success: 200,
    slots: ["transcriptId", "personId"],
    build: (ids) => PUT(`/api/transcripts/${ids.transcriptId}/speakers/SPEAKER_00`, { personId: ids.personId }),
  },
  "transcript summaries": {
    success: 200,
    slots: ["eventId"],
    foreignStatus: 200,
    build: (ids) => GET(`/api/transcript-summaries?eventIds=${ids.eventId}`),
  },
  "transcript action item state": {
    success: 200,
    slots: ["transcriptId"],
    build: (ids) => PUT(`/api/transcripts/${ids.transcriptId}/action-items/0/state`, { state: "noted" }),
  },
  "transcript action item task create": {
    success: 201,
    slots: ["transcriptId"],
    build: (ids) => POST(`/api/transcripts/${ids.transcriptId}/action-items/0/task`, {}),
  },
  "transcript action item task remove": {
    success: 200,
    slots: ["transcriptId"],
    build: (ids) => DELETE(`/api/transcripts/${ids.transcriptId}/action-items/0/task`),
  },
  "event transcript action items": {
    success: 200,
    slots: ["eventId"],
    build: (ids) => GET(`/api/events/${ids.eventId}/transcript-action-items`),
  },
  "event tasks": { success: 200, slots: ["eventId"], build: (ids) => GET(`/api/events/${ids.eventId}/tasks`) },
  "event page ensure": { success: 200, slots: ["eventId"], build: (ids) => POST(`/api/events/pages/${ids.eventId}`) },
  "event bindings": { success: 200, slots: ["eventId"], build: (ids) => GET(`/api/events/${ids.eventId}/bindings`) },
  "calendar feed link status": { success: 200, slots: [], build: () => GET("/api/calendar/feed-link") },
  "calendar feed link replace": { success: 200, slots: [], build: () => POST("/api/calendar/feed-link", {}) },
  "calendar feed link revoke": { success: 204, slots: [], build: () => DELETE("/api/calendar/feed-link") },
  "calendar write-through status": { success: 200, slots: [], build: () => GET("/api/calendar/write-through") },
  "calendar write-through set": {
    success: 200,
    slots: [],
    build: () => PUT("/api/calendar/write-through", { writeThrough: false }),
  },
  "calendar timeline": {
    success: 200,
    slots: [],
    build: () => GET("/api/calendar/timeline?from=2026-10-16&to=2026-10-22"),
  },
  "calendar agenda": {
    success: 200,
    slots: [],
    build: () => GET("/api/calendar/agenda?from=2026-10-16&direction=forward"),
  },
  "calendar event attendance": {
    success: 200,
    slots: ["eventId"],
    build: (ids) => GET(`/api/calendar/events/${ids.eventId}/attendance`),
  },
  // No member of the Event has a copy of it to answer through.
  "calendar event attendance respond": {
    success: 409,
    slots: ["eventId"],
    build: (ids) => POST(`/api/calendar/events/${ids.eventId}/attendance/respond`, { response: "accepted" }),
  },
  // A space sends no invitation.
  // Both answer a meeting whose guests were invited by mail alone, which this Event is not.
  "event people replace": {
    success: 404,
    slots: ["eventId"],
    build: (ids) => PUT(`/api/events/${ids.eventId}/people`, { people: [], sendInvites: false }),
  },
  "event person invite": {
    success: 404,
    slots: ["eventId"],
    build: (ids) => POST(`/api/events/${ids.eventId}/people/${ids.personId}/invite`, { mailboxId: randomUUID() }),
  },
  "calendar event invitees": {
    success: 409,
    slots: ["eventId"],
    build: (ids) =>
      POST(`/api/calendar/events/${ids.eventId}/attendance/invitees`, { add: [{ email: "new@example.test" }] }),
  },
  "calendar cancellation impact": {
    success: 200,
    slots: ["calendarId"],
    build: (ids) => GET(`/api/calendar/calendars/${ids.calendarId}/cancellation-impact`),
  },
  "visit notification": {
    success: 200,
    slots: ["notificationId"],
    build: (ids, member) =>
      POST(`/api/notifications/${(member && ids.notificationIds[member.userId]) ?? ids.notificationId}/visit`, {}),
  },
  "database detail": { success: 200, slots: ["databaseId"], build: (ids) => GET(`/api/databases/${ids.databaseId}`) },
  "create item": {
    success: 201,
    slots: ["databaseId"],
    build: (ids) => POST(`/api/databases/${ids.databaseId}/items`, { properties: {} }),
  },
  "item detail": { success: 200, slots: ["itemId"], build: (ids) => GET(`/api/items/${ids.itemId}`) },
  "patch item": {
    success: 200,
    slots: ["itemId"],
    build: (ids) =>
      PATCH(`/api/items/${ids.itemId}`, {
        properties: { [SPACE_PROPERTY_KEY]: "written" },
        ifVersion: ids.itemVersion,
      }),
  },
  "set personal values": {
    success: 200,
    slots: ["projectItemId"],
    build: (ids) => PUT(`/api/items/${ids.projectItemId}/personal`, { values: { pinned: true } }),
  },
  "task recurrence set": {
    success: 200,
    slots: ["taskId"],
    build: (ids) => PUT(`/api/tasks/${ids.taskId}/recurrence`, { preset: "weekly" }),
  },
  "task series edit": {
    success: 200,
    slots: ["taskSeriesId"],
    build: (ids) => PATCH(`/api/tasks/series/${ids.taskSeriesId}`, { timeFrom: "08:00" }),
  },
  "task recurrence clear": {
    success: 200,
    slots: ["recurringTaskId"],
    build: (ids) => DELETE(`/api/tasks/${ids.recurringTaskId}/recurrence`),
  },
  "task habit enable": {
    success: 200,
    slots: ["taskSeriesId"],
    build: (ids) => PUT(`/api/tasks/series/${ids.taskSeriesId}/habit`),
    prepare: switchHabitsOn,
  },
  "task habit disable": {
    success: 200,
    slots: ["taskSeriesId"],
    build: (ids) => DELETE(`/api/tasks/series/${ids.taskSeriesId}/habit`),
    prepare: trackHabit,
  },
  "habits list": { success: 200, slots: [], build: () => GET("/api/habits"), prepare: switchHabitsOn },
  "habit detail": {
    success: 200,
    slots: ["taskSeriesId"],
    build: (ids) => GET(`/api/habits/${ids.taskSeriesId}`),
    prepare: trackHabit,
  },
  "task recurrence skip": {
    success: 200,
    slots: ["recurringTaskId"],
    build: (ids) => POST(`/api/tasks/${ids.recurringTaskId}/recurrence/skip`, {}),
  },
  "task occurrence materialize": {
    success: 201,
    slots: ["taskSeriesId"],
    build: (ids) => POST(`/api/tasks/series/${ids.taskSeriesId}/occurrences/2026-10-25`, {}),
  },
  "task host event put": {
    success: 200,
    slots: ["taskId", "eventId"],
    build: (ids) => PUT(`/api/tasks/${ids.taskId}/host-events/${ids.eventId}`),
  },
  "task complete in event": {
    success: 200,
    slots: ["hostedTaskId", "eventId"],
    build: (ids) => PUT(`/api/tasks/${ids.hostedTaskId}/completed-in-event/${ids.eventId}`),
  },
  // A foreign event id names an event the task does not sit in, which the route answers 200 like a random one, so the
  // case swaps only the task.
  "task host event remove": {
    success: 200,
    slots: ["hostedTaskId"],
    build: (ids) => DELETE(`/api/tasks/${ids.hostedTaskId}/host-events/${ids.eventId}`),
  },
  "task day time set": {
    success: 200,
    slots: ["dayTimeTaskId"],
    build: (ids) => PUT(`/api/tasks/${ids.dayTimeTaskId}/day-time/2026-11-21`, { timeFrom: null, timeTo: null }),
  },
  "task host events clear": {
    success: 200,
    slots: ["hostedTaskId"],
    build: (ids) => DELETE(`/api/tasks/${ids.hostedTaskId}/host-events`, { date: "2027-10-30", timeFrom: "09:00" }),
  },
  "event occurrence materialize": {
    success: 201,
    slots: ["eventSeriesId"],
    build: (ids) => POST(`/api/events/series/${ids.eventSeriesId}/occurrences/2026-10-14`, {}),
  },
  "event series end": {
    success: 200,
    slots: ["eventSeriesId"],
    build: (ids) => POST(`/api/events/series/${ids.eventSeriesId}/end`, { from: "2026-10-20" }),
  },
  "event series split": {
    success: 201,
    slots: ["eventSeriesId"],
    build: (ids) => POST(`/api/events/series/${ids.eventSeriesId}/split`, { from: "2026-10-20" }),
  },
  "calendar item duplicate": {
    success: 201,
    slots: ["eventId"],
    build: (ids) => POST(`/api/calendar/items/${ids.eventId}/duplicate`, { date: "2026-10-20" }),
  },
  "delete item": { success: 200, slots: ["itemId"], build: (ids) => DELETE(`/api/items/${ids.itemId}`) },
  "restore item": {
    success: 200,
    slots: ["trashedItemId"],
    build: (ids) => POST(`/api/items/${ids.trashedItemId}/restore`, {}),
  },
  "query database": {
    success: 200,
    slots: ["databaseId"],
    build: (ids) => POST(`/api/databases/${ids.databaseId}/query`, {}),
  },
  "query view": { success: 200, slots: ["viewId"], build: (ids) => POST(`/api/views/${ids.viewId}/query`, {}) },
  "set relation": {
    success: 200,
    slots: ["itemId", "targetItemId"],
    build: (ids) => PUT(`/api/items/${ids.itemId}/relations/${SPACE_RELATION_KEY}`, { targetItemId: ids.targetItemId }),
  },
  "create/replace relation": {
    success: 200,
    slots: ["itemId", "targetItemId"],
    build: (ids) => PUT(`/api/items/${ids.itemId}/relations/${SPACE_RELATION_KEY}/${ids.targetItemId}`, {}),
  },
  "delete relation": {
    success: 200,
    slots: ["itemId", "targetItemId"],
    build: (ids) => DELETE(`/api/items/${ids.itemId}/relations/${SPACE_RELATION_KEY}/${ids.targetItemId}`),
  },
  "list relations": { success: 200, slots: ["itemId"], build: (ids) => GET(`/api/items/${ids.itemId}/relations`) },
  "list related collections": {
    success: 200,
    slots: ["itemId"],
    build: (ids) => GET(`/api/items/${ids.itemId}/related`),
  },
  "item delete impact": {
    success: 200,
    slots: ["itemId"],
    build: (ids) => GET(`/api/items/${ids.itemId}/delete-impact`),
  },
  "count items": {
    success: 200,
    slots: ["databaseId"],
    build: (ids) => POST("/api/items/count", { items: [{ databaseId: ids.databaseId }] }),
  },
  "database facets": {
    success: 200,
    slots: ["databaseId"],
    build: (ids) => POST(`/api/databases/${ids.databaseId}/facets`, { facets: [SPACE_PROPERTY_KEY] }),
  },
  "property catalog": {
    success: 200,
    slots: ["databaseId"],
    build: (ids) => GET(`/api/databases/${ids.databaseId}/properties`),
  },
  "property list": {
    success: 200,
    slots: ["databaseId"],
    build: (ids) => GET(`/api/properties?databaseId=${ids.databaseId}`),
  },
  "property detail": { success: 200, slots: ["propertyId"], build: (ids) => GET(`/api/properties/${ids.propertyId}`) },
  "global search": { success: 200, slots: [], build: () => GET("/api/search?q=invoice") },
  "list views": { success: 200, slots: [], build: () => GET("/api/views?limit=200") },
  "view detail": { success: 200, slots: ["viewId"], build: (ids) => GET(`/api/views/${ids.viewId}`) },
  "create database": { success: 201, slots: [], build: () => POST("/api/databases", { name: "Space created" }) },
  "rename database": {
    success: 200,
    slots: ["databaseId"],
    build: (ids) => PATCH(`/api/databases/${ids.databaseId}`, { name: "Space probe" }),
  },
  "archive database": {
    success: 200,
    slots: ["disposableDatabaseId"],
    build: (ids) => DELETE(`/api/databases/${ids.disposableDatabaseId}`),
  },
  "restore database": {
    success: 200,
    slots: ["archivedDatabaseId"],
    build: (ids) => POST(`/api/databases/${ids.archivedDatabaseId}/restore`, {}),
  },
  "create property": {
    success: 201,
    slots: ["disposableDatabaseId"],
    build: (ids) =>
      POST(`/api/databases/${ids.disposableDatabaseId}/properties`, { key: "extra", name: "Extra", type: "text" }),
  },
  "update property": {
    success: 200,
    slots: ["propertyId"],
    build: (ids) => PATCH(`/api/properties/${ids.propertyId}`, { name: "Note" }),
  },
  "delete property": {
    success: 200,
    slots: ["disposablePropertyId"],
    build: (ids) => DELETE(`/api/properties/${ids.disposablePropertyId}`),
  },
  "add property option": {
    success: 201,
    slots: ["optionPropertyId"],
    build: (ids) => POST(`/api/properties/${ids.optionPropertyId}/options`, { label: "Two" }),
  },
  "update property option": {
    success: 200,
    slots: ["optionPropertyId"],
    build: (ids) => PATCH(`/api/properties/${ids.optionPropertyId}/options/one`, { label: "Uno" }),
  },
  "remove property option": {
    success: 204,
    slots: ["optionPropertyId"],
    build: (ids) => DELETE(`/api/properties/${ids.optionPropertyId}/options/one`),
  },
  "create view": {
    success: 201,
    slots: ["databaseId"],
    build: (ids) => POST(`/api/databases/${ids.databaseId}/views`, { type: "table", name: "Another view" }),
  },
  "patch view": {
    success: 200,
    slots: ["viewId"],
    build: (ids) => PATCH(`/api/views/${ids.viewId}`, { name: "All rows" }),
  },
  "delete view": {
    success: 200,
    slots: ["disposableViewId"],
    build: (ids) => DELETE(`/api/views/${ids.disposableViewId}`),
  },
  "add/reposition curated view item": {
    success: 200,
    slots: ["curatedViewId", "itemId"],
    build: (ids) => PUT(`/api/views/${ids.curatedViewId}/items/${ids.itemId}`, { position: 0 }),
  },
  "reorder curated view item": {
    success: 200,
    slots: ["curatedViewId", "itemId"],
    build: (ids) => PATCH(`/api/views/${ids.curatedViewId}/items/${ids.itemId}`, { position: 0 }),
  },
  "remove curated view item": {
    success: 200,
    slots: ["curatedViewId", "itemId"],
    build: (ids) => DELETE(`/api/views/${ids.curatedViewId}/items/${ids.itemId}`),
  },
  "unlink value": {
    success: 200,
    slots: ["linkedItemId"],
    build: (ids) => POST(`/api/items/${ids.linkedItemId}/links/${SPACE_PROPERTY_KEY}/unlink`),
  },
  "relink value": {
    success: 200,
    slots: ["linkedItemId"],
    build: (ids) => POST(`/api/items/${ids.linkedItemId}/links/${SPACE_PROPERTY_KEY}/relink`),
  },
  "ensure page": { success: 200, slots: ["itemId"], build: (ids) => PUT(`/api/items/${ids.itemId}/page`) },
  "get page": { success: 200, slots: ["itemId"], build: (ids) => GET(`/api/items/${ids.itemId}/page`) },
  "read page markdown": { success: 200, slots: ["itemId"], build: (ids) => GET(`/api/items/${ids.itemId}/page.md`) },
  "replace page markdown": {
    success: 200,
    slots: ["itemId"],
    build: (ids) => ({
      method: "PUT",
      path: `/api/items/${ids.itemId}/page.md`,
      headers: { "Content-Type": "text/markdown", "If-Match": `"${ids.pageEtag}"` },
      body: "Replaced in a space",
    }),
  },
  "insert page markdown": {
    success: 200,
    slots: ["itemId"],
    build: (ids) => POST(`/api/items/${ids.itemId}/page/insert`, { placement: "end", markdown: "Inserted in a space" }),
  },
  "list page changes": {
    success: 200,
    slots: ["itemId"],
    // Not before the page document exists, whose history starts when it is created.
    build: (ids) => GET(`/api/items/${ids.itemId}/page/changes?since=${encodeURIComponent(new Date().toISOString())}`),
  },
  "create subpage": {
    success: 201,
    slots: ["itemId"],
    build: (ids) => POST(`/api/items/${ids.itemId}/page/subpages`, { title: "Space subpage" }),
  },
  "restore page version": {
    success: 200,
    slots: ["itemId"],
    build: (ids) => POST(`/api/items/${ids.itemId}/page/restore`, { at: new Date().toISOString() }),
  },
  "duplicate page": {
    success: 201,
    slots: ["subpageItemId"],
    build: (ids) => POST(`/api/items/${ids.subpageItemId}/page/duplicate`),
  },
  "rename page": {
    success: 200,
    slots: ["subpageItemId"],
    build: (ids) => PATCH(`/api/items/${ids.subpageItemId}/page/title`, { title: "Renamed in a space" }),
  },
  "convert page block": {
    success: 200,
    slots: ["itemId"],
    build: (ids) =>
      POST(`/api/items/${ids.itemId}/page/convert`, { blockId: ids.pageBlockId, type: "text", confirmedPageCount: 1 }),
  },
  "list trash items": { success: 200, slots: [], build: () => GET("/api/trash/items?limit=200") },
  "list trash databases": { success: 200, slots: [], build: () => GET("/api/trash/databases") },
  "restore trash": {
    success: 200,
    slots: ["trashedItemId", "archivedDatabaseId"],
    foreignStatus: 200,
    build: (ids) => POST("/api/trash/restore", { itemIds: [ids.trashedItemId], databaseIds: [ids.archivedDatabaseId] }),
  },
  "upload file": {
    success: 201,
    slots: [],
    build: () => ({
      method: "POST",
      path: "/api/files",
      body: `ID3 audio of ${randomUUID()}`,
      headers: { "Content-Type": "audio/mpeg", "X-Filename": "space.mp3" },
    }),
  },
  "upload blob": {
    success: 201,
    slots: [],
    build: () => ({
      method: "POST",
      path: "/api/blobs",
      body: pngBytesOf(`space blob ${randomUUID()}`),
      headers: { "Content-Type": "image/png" },
    }),
  },
  "download blob": { success: 200, slots: ["blobId"], build: (ids) => GET(`/api/blobs/${ids.blobId}`) },
  "request account export": { success: 202, slots: [], build: () => POST("/api/account/exports", {}) },
  "list account exports": { success: 200, slots: [], build: () => GET("/api/account/exports") },
  "download account export": {
    success: 200,
    slots: ["exportId"],
    build: (ids) => GET(`/api/account/exports/${ids.exportId}/download`),
    foreignStatus: 404,
  },
  "schema projection": { success: 200, slots: [], build: () => GET("/api/schema") },
};

/**
 * The series a case names gets the member's own values of the personal properties, so that the stored row and what the
 * member reads differ.
 */
async function giveOwnValues(spaceId: string, member: Member, run: SpaceCase, ids: SpaceRowIds): Promise<void> {
  const own = (itemId: string, values: Record<string, unknown>) =>
    sendOk(member, inSpaceForm(spaceId, PUT(`/api/items/${itemId}/personal`, { values })));
  if (run.slots.includes("recurringTaskId") || run.slots.includes("taskSeriesId")) {
    await own(ids.recurringTaskId, { alarm: true, privateNote: `of ${member.email}` });
  }
  if (run.slots.includes("eventSeriesId")) {
    await own(ids.eventSeriesId, { alertMinutes: 5, privateNote: `of ${member.email}` });
  }
}

async function joinSpaceAs(owner: Member, spaceId: string, member: Member, role: "editor" | "viewer"): Promise<void> {
  await sendOk(owner, POST(`/api/spaces/${spaceId}/invitations`, { email: member.email, role }));
  const offers = z
    .object({ invitations: z.array(z.object({ id: z.string(), role: z.string() })) })
    .parse(JSON.parse(await sendOk(member, GET("/api/space-invitations"))));
  const offer = offers.invitations.find((candidate) => candidate.role === role);
  if (!offer) throw new Error(`no ${role} invitation was offered to ${member.email}`);
  await sendOk(member, POST(`/api/space-invitations/${offer.id}/accept`));
}

async function seedSpaceWorld(): Promise<SpaceWorld> {
  const ownerTenantId = await createTestTenant(adminPool);
  await provisionTenant(pool, ownerTenantId);
  const owner = await newSpaceMember(ownerTenantId);
  const editor = await newSpaceMember();
  const viewer = await newSpaceMember();
  const onlyB = await newSpaceMember();
  const nobody = await newSpaceMember();
  const { spaceId: spaceAId } = await createSeededSpace(pool, {
    ownerUserId: owner.userId,
    name: "Space A",
    project: true,
  });
  const { spaceId: spaceBId } = await createSeededSpace(pool, {
    ownerUserId: onlyB.userId,
    name: "Space B",
    project: true,
  });
  await joinSpaceAs(owner, spaceAId, editor, "editor");
  await joinSpaceAs(owner, spaceAId, viewer, "viewer");
  return { spaceAId, spaceBId, owner, editor, viewer, onlyB, nobody, ownerTenantId };
}

/** The number of files that run the space form; entry `i` of `API_ENTRIES` belongs to part `i % SPACE_ROUTE_PARTS + 1`. */
export const SPACE_ROUTE_PARTS = 3;

/** The space form of the entries of part `part` (1-based), on a space world of the file's own. */
export function registerSpaceRoutePart(part: number): void {
  registerSpaceRoutes(
    `the space form of every route, part ${part} of ${SPACE_ROUTE_PARTS}`,
    (_entry, index) => index % SPACE_ROUTE_PARTS === part - 1,
  );
}

/** The space form of the entries `selects` names, on a space world of the file's own. */
export function registerSpaceRoutes(
  title: string,
  selects: (entry: (typeof API_ENTRIES)[number], index: number) => boolean,
): void {
  describe(title, () => {
    let otherSpaceRows: SpaceRowIds;
    let ownerRows: SpaceRowIds;

    beforeAll(async () => {
      spaceWorld = await seedSpaceWorld();
      otherSpaceRows = await spaceRowsOf(spaceWorld.spaceBId);
      ownerRows = await spaceRowsOf(spaceWorld.ownerTenantId);
    }, 120_000);

    /** An unknown space answers a member of another space and a user without one; so must a space that exists. */
    async function expectRefusedLikeUnknownSpace(caller: Member, request: Request, spaceId: string): Promise<void> {
      const refused = await send(caller, inSpaceForm(spaceId, request));
      const unknownId = randomUUID();
      const unknown = await send(caller, inSpaceForm(unknownId, request));
      expect(refused.status, refused.text).toBe(404);
      expect(masked(refused, [spaceId])).toEqual(masked(unknown, [unknownId]));
    }

    it("tells members and non-members of A apart by the control requests the cases rely on", async () => {
      const { owner, editor, viewer, onlyB, nobody, spaceAId } = spaceWorld;
      const ids = await spaceRowsOf(spaceAId);
      const request = inSpaceForm(spaceAId, GET(`/api/items/${ids.itemId}`));
      for (const member of [owner, editor, viewer]) expect((await send(member, request)).status).toBe(200);
      for (const stranger of [onlyB, nobody]) expect((await send(stranger, request)).status).toBe(404);
      // A's rows are not reachable from B's space. In the personal form a member is told where the item is and anybody
      // else learns nothing.
      expect((await send(onlyB, inSpaceForm(spaceWorld.spaceBId, GET(`/api/items/${ids.itemId}`)))).status).toBe(404);
      for (const member of [owner, editor, viewer]) {
        expect((await send(member, GET(`/api/items/${ids.itemId}`))).status).toBe(410);
      }
      for (const stranger of [onlyB, nobody]) {
        expect((await send(stranger, GET(`/api/items/${ids.itemId}`))).status).toBe(404);
      }
    });

    API_ENTRIES.forEach((entry, index) => {
      if (!selects(entry, index)) return;
      const label = `${entry.space ?? "personal only"}: ${entry.name} (${entry.method} ${entry.path})`;
      const everyone = (): Member[] => {
        const { owner, editor, viewer, onlyB, nobody } = spaceWorld;
        return [owner, editor, viewer, onlyB, nobody];
      };

      if (entry.space === undefined) {
        it(label, async () => {
          const request: Request = { method: entry.method, path: entry.path };
          for (const caller of everyone()) {
            const answer = await send(caller, inSpaceForm(spaceWorld.spaceAId, request));
            const unknownRoute = await send(
              caller,
              inSpaceForm(spaceWorld.spaceAId, {
                method: entry.method,
                path: `${entry.path.startsWith("/api/") ? "/api" : ""}/not-a-route/${randomUUID()}`,
              }),
            );
            expect(answer.status, `${caller.email}: ${answer.text}`).toBe(404);
            expect(answer).toEqual(unknownRoute);
          }
        });
        return;
      }
      const level = entry.space;

      it(label, async () => {
        const run = SPACE_CASES[entry.name];
        if (!run) throw new Error(`no space case for '${entry.name}'`);
        const { owner, editor, viewer, onlyB, nobody, spaceAId } = spaceWorld;
        const permitted = { read: [owner, editor, viewer], write: [owner, editor], owner: [owner] }[level];
        const refusals = {
          read: { members: [], code: "" },
          write: { members: [viewer], code: "space_read_only" },
          owner: { members: [editor, viewer], code: "space_owner_required" },
        }[level];

        for (const member of permitted) {
          const ids = await spaceRowsOf(spaceAId);
          await giveOwnValues(spaceAId, member, run, ids);
          await run.prepare?.(member, spaceAId, ids);
          const request = run.build(ids, member);
          const answer = await send(member, inSpaceForm(spaceAId, request));
          expect(answer.status, `${member.email}: ${answer.text}`).toBe(run.success);
          if (request.method !== "GET") {
            await expectItemsShownAsRead(answer.text, (itemId) =>
              send(member, inSpaceForm(spaceAId, GET(`/api/items/${itemId}`))),
            );
          }
        }
        // A refused request consumes nothing, so the refused callers share one set of rows.
        const refusedRows = await spaceRowsOf(spaceAId);
        for (const member of refusals.members) {
          const request = run.build(refusedRows, member);
          const before = await tenantRowsFootprint([spaceAId]);
          const refused = await send(member, inSpaceForm(spaceAId, request));
          expect(refused.status, `${member.email}: ${refused.text}`).toBe(403);
          expect(refused.text).toContain(`"${refusals.code}"`);
          expect(await tenantRowsFootprint([spaceAId]), "the refused member wrote").toEqual(before);
        }
        for (const stranger of [onlyB, nobody]) {
          const request = run.build(refusedRows, stranger);
          const before = await tenantRowsFootprint([spaceAId]);
          await expectRefusedLikeUnknownSpace(stranger, request, spaceAId);
          expect(await tenantRowsFootprint([spaceAId]), "the refused caller wrote").toEqual(before);
        }
      });

      it(`${label}: an id of space B or of the owner's personal tenant answers like an unknown id`, async () => {
        const run = SPACE_CASES[entry.name];
        if (!run) throw new Error(`no space case for '${entry.name}'`);
        const { owner, editor, onlyB, spaceAId, spaceBId } = spaceWorld;
        // The owner's own personal ids are no foreign ids to the owner, whose request follows them there, so they are
        // sent by a caller who is no part of that tenant: the editor, and where only an owner may call, B's owner in B.
        const stranger =
          level === "owner" ? { caller: onlyB, spaceId: spaceBId } : { caller: editor, spaceId: spaceAId };
        for (const slot of run.slots) {
          for (const { caller, spaceId, foreign } of [
            { caller: owner, spaceId: spaceAId, foreign: otherSpaceRows },
            { ...stranger, foreign: ownerRows },
          ]) {
            const own = await spaceRowsOf(spaceId);
            await run.prepare?.(caller, spaceId, own);
            const answer = await expectForeignLikeRandom(caller, [foreign[slot]], ([value]) =>
              inSpaceForm(spaceId, run.build({ ...own, [slot]: value! })),
            );
            if (run.foreignStatus !== undefined) {
              expect(answer.status, `${slot}: ${answer.text}`).toBe(run.foreignStatus);
            } else {
              expect(answer.status, `${slot}: ${answer.text}`).toBeGreaterThanOrEqual(400);
              expect(answer.status).toBeLessThan(500);
            }
          }
        }
      });
    });
  });
}
