import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import { Pool } from "pg";
import { GENERIC_OPERATION_NAMES, runAsSystem, runInTenant, type GenericOperationName } from "@alldots/shared";
import {
  createRuntimeRolePool,
  createTestModuleItem,
  createTestTenant,
  ensureMailAccountSyncState,
  storeCredential,
} from "@alldots/data/testSupport";
import {
  createActionRegistry,
  coreAgentRunAction,
  CORE_AGENT_RUN_ACTION_ID,
  createAgentRun,
  createChokePoint,
  createCoreTaskList,
  createHeartbeat,
  createItemWithClient,
  handleObservabilityCheckSystemTask,
  handleAgentRunEventsRetentionTask,
  insertValueLink,
  listAgentRunsByHeartbeat,
  provisionTenant,
  recordTokenGatewayCall,
  reserveGatewayCall,
  settleAudioGatewayCall,
  setSempThreadInvalidationHook,
  withTransaction,
  writeNotification,
} from "@alldots/data";
import { AGENT_TASK_NAMES, CORE_TASK_NAMES, enqueueJob, runOnce, runWorker } from "@alldots/queue";
import { createVoiceChannel, type VoiceIdentity } from "../voiceChannel.js";
import { ROUTE_MATRIX, ROUTE_TENANCIES } from "../routeMatrix.js";
import {
  API_ENTRIES,
  Caller,
  GET,
  Member,
  PATCH,
  POST,
  a,
  adminPool,
  b,
  databaseIdFor,
  expectForeign404,
  expectForeignLikeRandom,
  expectText,
  inTenantTransaction,
  isRecord,
  masked,
  mcpRunCredential,
  pool,
  readIdArray,
  readString,
  registerIsolationWorld,
  seedProposalCard,
  send,
  sendOk,
  signUp,
} from "./tenantIsolationHarness.js";
import { ROUTE_CASES, ownerProbes } from "./tenantIsolationHarnessRouteCases.js";
import { MCP_CASES, mcpCall } from "./tenantIsolationHarnessMcpCases.js";
import { SPACE_CASES, SPACE_ROUTE_PARTS } from "./tenantIsolationHarnessSpaceCases.js";

/**
 * Every `surface: "api"` entry of `ROUTE_MATRIX` and every MCP generic operation is driven as
 * tenant B against tenant A's rows on a runtime-role pool with `ALLDOTS_TENANT_SCOPE=strict`. A
 * foreign id must be answered exactly like a random one (same status, body and headers once
 * requested ids are masked), a mutation must leave A's rows as A reads them, and a list, query or
 * count must contain B's own rows and none of A's ids.
 *
 * Most cases also run a positive control (A's own request, or B's request on its own row) so a
 * refusal or an empty answer cannot pass for isolation by accident.
 */
describe("two-tenant isolation over every REST route (issue #1053)", () => {
  registerIsolationWorld();

  it("serves durable thread headers and complete cursor pages", async () => {
    const fixture = await inTenantTransaction(a.tenantId, async (client) => {
      const threads = await client.query<{ id: string; kind: string }>(
        `INSERT INTO semp_threads (kind, subject_inbox_item_id, heartbeat_id, title)
         VALUES ('chat', NULL, NULL, 'A chat'), ('item', $1, NULL, NULL), ('tick', NULL, $2, NULL)
         RETURNING id, kind`,
        [a.itemId, a.heartbeatId],
      );
      const chat = threads.rows.find((row) => row.kind === "chat");
      if (!chat) throw new Error("Missing chat fixture");
      const messages = await client.query<{ id: string }>(
        `INSERT INTO semp_messages (thread_id, role, text, created_at)
         SELECT $1, 'user', 'history', '2020-01-01T00:00:00.123456Z'::timestamptz
         FROM generate_series(1, 5) RETURNING id`,
        [chat.id],
      );
      return { threads: threads.rows, ids: messages.rows.map((row) => row.id), chatId: chat.id };
    });
    await runAsSystem("test:retention", () => handleAgentRunEventsRetentionTask(pool));
    for (const thread of fixture.threads) {
      const answer = await send(a.member, GET(`/api/semp/threads/${thread.id}`));
      expect(answer.status).toBe(200);
      const body: unknown = JSON.parse(answer.text);
      expect(body).toMatchObject({
        id: thread.id,
        kind: thread.kind,
        subject: thread.kind === "item" ? { inboxItemId: a.itemId, proposalId: null } : null,
      });
      expect(body).toHaveProperty("createdAt");
      expect(body).toHaveProperty("lastActivityAt");
      if (!isRecord(body)) throw new Error("Invalid thread response");
      if (thread.kind === "tick") {
        // The tick thread's own heartbeat header, and no active run (the fixture's run is the
        // user's).
        expect({ heartbeat: body.heartbeat, activeRun: body.activeRun }).toEqual({
          heartbeat: {
            id: a.heartbeatId,
            name: "Isolation heartbeat",
            rule: { kind: "interval", minutes: 5 },
            enabled: true,
            projectItemId: a.projectItemId,
            projectName: null,
            canTrigger: true,
          },
          activeRun: null,
        });
      } else {
        expect(body).not.toHaveProperty("heartbeat");
        expect(body).not.toHaveProperty("activeRun");
      }
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const suffix = cursor === null ? "" : `&before=${encodeURIComponent(cursor)}`;
      const answer = await send(a.member, GET(`/api/semp/threads/${fixture.chatId}/messages?limit=2${suffix}`));
      expect(answer.status).toBe(200);
      const body: unknown = JSON.parse(answer.text);
      if (
        !isRecord(body) ||
        !Array.isArray(body.rows) ||
        !(body.nextCursor === null || typeof body.nextCursor === "string")
      )
        throw new Error("Invalid message response");
      for (const row of body.rows) {
        if (!isRecord(row) || typeof row.id !== "string") throw new Error("Invalid message row");
        expect(row).toMatchObject({
          role: "user",
          text: "history",
          system: null,
          context: [],
          replyToMessageId: null,
          agentRunId: null,
          eventFromId: null,
          status: null,
        });
        seen.push(row.id);
      }
      cursor = body.nextCursor;
    } while (cursor !== null && seen.length <= 5);
    expect(seen).toHaveLength(5);
    expect(new Set(seen)).toEqual(new Set(fixture.ids));
    for (const query of ["before=garbage", "limit=0", "limit=101", "limit=1.5"]) {
      expect((await send(a.member, GET(`/api/semp/threads/${fixture.chatId}/messages?${query}`))).status).toBe(400);
    }
  });

  it("isolates voice identities and deactivation across tenants", async () => {
    const identities: VoiceIdentity[] = [];
    const voice = createVoiceChannel(pool, {
      handler: {
        onStart(identity, _frame, sender) {
          identities.push(identity);
          sender.sendControl({ type: "ready" });
        },
        onAudio() {},
        onControl() {},
        onClose() {},
      },
    });
    const voiceHttp = createServer((_req, res) => res.writeHead(404).end());
    voiceHttp.on("upgrade", (req, socket, head) => voice.handleUpgrade(req, socket, head));
    await new Promise<void>((resolve) => voiceHttp.listen(0, "127.0.0.1", resolve));
    const address = voiceHttp.address();
    if (!address || typeof address === "string") throw new Error("Missing voice address");
    const open = async (member: Member) => {
      const ws = new WebSocket(`ws://127.0.0.1:${address.port}/api/voice`, { headers: member.headers });
      await new Promise<void>((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("error", reject);
      });
      const ready = new Promise<void>((resolve) => ws.once("message", () => resolve()));
      ws.send(JSON.stringify({ type: "start", language: "en" }));
      await ready;
      return ws;
    };
    try {
      const first = await open(a.member),
        second = await open(b.member);
      expect(identities).toMatchObject([
        { tenantId: a.tenantId, userId: a.member.userId },
        { tenantId: b.tenantId, userId: b.member.userId },
      ]);
      const firstClosed = new Promise<number>((resolve) => first.once("close", resolve));
      voice.closeTenant(a.tenantId);
      expect(await firstClosed).toBe(4401);
      expect(second.readyState).toBe(WebSocket.OPEN);
      const secondClosed = new Promise<void>((resolve) => second.once("close", () => resolve()));
      second.close();
      await secondClosed;
    } finally {
      await voice.close();
      await new Promise<void>((resolve) => voiceHttp.close(() => resolve()));
    }
  });

  it("has exactly one case per surface: api entry", () => {
    const entryNames = new Set(API_ENTRIES.map((route) => route.name));
    const missing = [...entryNames].filter((name) => !(name in ROUTE_CASES));
    const unknown = Object.keys(ROUTE_CASES).filter((name) => !entryNames.has(name));
    expect(missing, "api entries without an isolation case").toEqual([]);
    expect(unknown, "isolation cases naming no api entry").toEqual([]);
  });

  it("classifies every entry consistently with its public and admin flags", () => {
    const tenancies: readonly string[] = ROUTE_TENANCIES;
    const unknownTenancy = ROUTE_MATRIX.filter((route) => !tenancies.includes(route.tenancy)).map((r) => r.name);
    const anonymousMismatch = ROUTE_MATRIX.filter((route) => (route.tenancy === "anonymous") !== route.public).map(
      (r) => r.name,
    );
    const adminMismatch = ROUTE_MATRIX.filter((route) => (route.tenancy === "admin") !== (route.admin === true)).map(
      (r) => r.name,
    );
    expect(unknownTenancy).toEqual([]);
    expect(anonymousMismatch).toEqual([]);
    expect(adminMismatch).toEqual([]);
  });

  it("refuses user PATCHes of every proposal card-state key while allowing the owner's user property", async () => {
    const path = `/api/items/${a.proposalItemId}`;
    const before = await sendOk(a.member, GET(path));
    const version = readString(before, "updatedAt");
    const values: Record<string, unknown> = {
      aiProposal: {},
      userOverrides: {},
      userEditedKeys: [],
      aiVersion: 1,
      reason: "reason",
      recognizedTypeId: "type",
      typeCandidates: [],
      candidates: [],
      invalidReason: {},
      referencedItemIds: [],
      results: [],
      spaceConfirm: {},
      context: {},
    };
    for (const [key, value] of Object.entries(values)) {
      const response = await send(a.member, PATCH(path, { properties: { [key]: value }, ifVersion: version }));
      expect(response.status, key).toBe(403);
      expect(await sendOk(a.member, GET(path)), key).toBe(before);
    }
    const foreign = await send(b.member, PATCH(path, { properties: { reason: "foreign" }, ifVersion: version }));
    expect(foreign.status).toBe(404);
    expect(await sendOk(a.member, GET(path))).toBe(before);

    const created = await sendOk(a.member, POST(`/api/databases/${a.databaseId}/items`, { properties: {} }));
    const ownPath = `/api/items/${readString(created, "id")}`;
    const changed = await sendOk(
      a.member,
      PATCH(ownPath, {
        properties: { [a.propertyKey]: "allowed" },
        ifVersion: readString(created, "version"),
      }),
    );
    expect(JSON.parse(changed)).toMatchObject({ properties: { [a.propertyKey]: "allowed" } });
  });

  it("returns flat confirmed results and an unchanged replay through authenticated HTTP", async () => {
    const proposalId = await seedProposalCard(a, {
      proposal: {
        entityKind: "database",
        target: await databaseIdFor(a.tenantId, "tasks"),
        properties: { name: "Confirmed task" },
      },
    });
    const path = `/api/proposals/${proposalId}/confirm`;
    await expectForeign404(b.member, [proposalId], ([id]) => POST(`/api/proposals/${id}/confirm`, {}));
    const first = await send(a.member, POST(path, {}));
    expect(first.status).toBe(200);
    const firstBody: unknown = JSON.parse(first.text);
    expect(firstBody).toMatchObject({
      id: proposalId,
      properties: { status: "confirmed" },
      results: [{ ref: "primary", databaseKey: "tasks", role: "primary", followUp: null, blockIds: [] }],
    });
    expect(firstBody).not.toHaveProperty("item");
    const replay = await send(a.member, POST(path, {}));
    expect(replay.status).toBe(200);
    expect(JSON.parse(replay.text)).toEqual(firstBody);
  });

  it.each(["confirm", "reject"] as const)(
    "answers a stale ifVersion on %s with 409 and the current card, and keeps the replay of a decided card at 200",
    async (action) => {
      const cardId = await seedProposalCard(a, {
        proposal: {
          entityKind: "database",
          target: await databaseIdFor(a.tenantId, "tasks"),
          properties: { name: "Versioned task" },
        },
      });
      const path = `/api/proposals/${cardId}/${action}`;
      const decided = action === "confirm" ? "confirmed" : "rejected";
      const stale = "999999999";
      const current = readString(await sendOk(a.member, GET(`/api/items/${cardId}`)), "version");

      const conflict = await send(a.member, POST(path, { ifVersion: stale }));
      expect(conflict.status).toBe(409);
      expect(JSON.parse(conflict.text)).toMatchObject({
        error: {
          code: "version_conflict",
          details: { currentItem: { id: cardId, version: current, properties: { status: "proposed" } } },
        },
      });
      expect(await sendOk(a.member, GET(`/api/items/${cardId}`))).toContain('"status":"proposed"');

      const first = await send(a.member, POST(path, { ifVersion: current }));
      expect(first.status).toBe(200);
      expect(JSON.parse(first.text)).toMatchObject({ id: cardId, properties: { status: decided } });
      const replay = await send(a.member, POST(path, { ifVersion: stale }));
      expect(replay.status).toBe(200);
      expect(JSON.parse(replay.text)).toEqual(JSON.parse(first.text));

      // The other decision is incompatible with the stored status, whatever ifVersion says.
      const other = action === "confirm" ? "reject" : "confirm";
      const refused = await send(a.member, POST(`/api/proposals/${cardId}/${other}`, { ifVersion: stale }));
      expect(refused.status).toBe(400);
      expect(JSON.parse(refused.text)).toMatchObject({
        error: { code: "validation_failed", details: { field: "status", currentStatus: decided } },
      });
    },
  );

  it("lists A's own approval request and unread notification for A", async () => {
    expect(readIdArray(await sendOk(a.member, GET("/api/approval-requests")), "rows")).toEqual([a.approvalRequestId]);
    const notifications = await sendOk(a.member, GET("/api/notifications/unread"));
    expect(readIdArray(notifications, "notifications")).toEqual([a.notificationId]);
  });

  it("projects a safe mailbox stall notification through authenticated tenant-scoped HTTP", async () => {
    const fixtures = [];
    for (let i = 0; i < 2; i++) {
      const tenantId = await createTestTenant(adminPool);
      await provisionTenant(pool, tenantId);
      const member = await signUp(tenantId, "member");
      const mailboxItemId = await runInTenant(tenantId, () => createTestModuleItem(pool, "mailboxes"));
      await inTenantTransaction(tenantId, async (client) => {
        await ensureMailAccountSyncState(client, { itemId: mailboxItemId, syncMode: "imap" });
        await storeCredential(client, {
          itemId: mailboxItemId,
          credentialType: "app_password",
          plaintext: "fake-password",
        });
        await enqueueJob(client, CORE_TASK_NAMES.MAIL_ACCOUNT_SYNC, { mailboxItemId }, { maxAttempts: 1 });
      });
      fixtures.push({ tenantId, member, mailboxItemId });
    }
    const [owner, foreign] = fixtures;
    if (!owner || !foreign) throw new Error("Expected two mailbox fixtures");
    const marker = `synthetic-provider-error-${randomUUID()}`;
    for (const fixture of fixtures) {
      await inTenantTransaction(fixture.tenantId, (client) =>
        writeNotification(client, {
          userId: fixture.member.userId,
          kind: "mail_sync_stalled",
          linkHref: null,
          sourceTable: "tenant_observability_checks",
          sourceId: randomUUID(),
          transitionInstance: "legacy",
          payload: { mailboxItemId: fixture.mailboxItemId, lastError: marker },
        }),
      );
    }
    const tasks = createCoreTaskList(pool, createActionRegistry(), undefined, {
      createImapClient: async () => {
        throw new Error(marker);
      },
    });
    const sync = tasks[CORE_TASK_NAMES.MAIL_ACCOUNT_SYNC];
    if (!sync) throw new Error("Missing mail sync task");
    await runOnce({ pgPool: pool, taskList: { [CORE_TASK_NAMES.MAIL_ACCOUNT_SYNC]: sync } });
    for (const fixture of fixtures) {
      const state = await inTenantTransaction(fixture.tenantId, (client) =>
        client.query<{ last_error: string | null }>(
          "SELECT last_error FROM mail_account_sync_state WHERE item_id = $1",
          [fixture.mailboxItemId],
        ),
      );
      expect(state.rows).toEqual([{ last_error: marker }]);
    }
    await runAsSystem("mail-stall-http-test", () =>
      handleObservabilityCheckSystemTask(pool, { job: { id: randomUUID() } }),
    );
    for (const [fixture, other] of [
      [owner, foreign],
      [foreign, owner],
    ] as const) {
      const response = await sendOk(fixture.member, GET("/api/notifications/unread"));
      expectText(response, [], [marker, other.mailboxItemId]);
      expect(JSON.parse(response)).toMatchObject({
        notifications: expect.arrayContaining([
          expect.objectContaining({
            kind: "mail_sync_stalled",
            payload: { mailboxItemId: fixture.mailboxItemId, reason: "other" },
          }),
        ]),
      });
      const storedLegacy = await inTenantTransaction(fixture.tenantId, (client) =>
        client.query<{ payload: unknown }>(
          "SELECT payload FROM notifications WHERE kind = 'mail_sync_stalled' AND transition_instance = 'legacy'",
        ),
      );
      expect(storedLegacy.rows).toEqual([{ payload: { mailboxItemId: fixture.mailboxItemId, lastError: marker } }]);
    }
  }, 120_000);

  it("returns localized active Inbox type fields over authenticated HTTP", async () => {
    for (const [locale, targetLabel] of [
      ["cs", "Úkoly"],
      ["en", "Tasks"],
    ] as const) {
      const tenantId = await createTestTenant(adminPool);
      await provisionTenant(pool, tenantId);
      const typesId = await databaseIdFor(tenantId, "inboxItemTypes");
      const fixture = await inTenantTransaction(tenantId, async (client) => {
        const create = (properties: Record<string, unknown>) =>
          createItemWithClient(client, { databaseId: typesId, properties });
        const task = await create({
          name: "Task",
          emoji: "☑️",
          status: "active",
          processingMethod: "database",
          targetDatabase: "tasks",
        });
        const note = await create({ name: "Note", emoji: "📝", status: "active", processingMethod: "pageContent" });
        const unknown = await create({
          name: "Old",
          emoji: "❔",
          status: "active",
          processingMethod: "database",
          targetDatabase: "tasks",
        });
        const archived = await create({
          name: "Archived",
          emoji: "🗑️",
          status: "archived",
          processingMethod: "pageContent",
        });
        // Reproduces a stored select value outside the option set.
        const changed = await client.query<{ id: string }>(
          "UPDATE items SET properties = jsonb_set(properties, '{targetDatabase}', to_jsonb($3::text)) WHERE database_id = $1 AND id = $2 RETURNING id",
          [typesId, unknown.id, "legacyUnknown"],
        );
        expect(changed.rows).toHaveLength(1);
        return { task, note, unknown, archived };
      });
      const caller = await signUp(tenantId, "member", locale);
      const body: unknown = JSON.parse(await sendOk(caller, GET("/api/inbox-types")));
      expect(body).toMatchObject({
        types: expect.arrayContaining([
          {
            id: fixture.task.id,
            emoji: "☑️",
            label: "Task",
            processingMethod: "database",
            targetDatabaseKey: "tasks",
            targetLabel,
          },
          {
            id: fixture.note.id,
            emoji: "📝",
            label: "Note",
            processingMethod: "pageContent",
            targetDatabaseKey: null,
            targetLabel: null,
          },
          {
            id: fixture.unknown.id,
            emoji: "❔",
            label: "Old",
            processingMethod: "database",
            targetDatabaseKey: "legacyUnknown",
            targetLabel: "legacyUnknown",
          },
        ]),
      });
      expect(readIdArray(JSON.stringify(body), "types")).not.toContain(fixture.archived.id);
    }
  });

  it("returns localized model and operation breakdowns over authenticated HTTP", async () => {
    for (const [locale, expectedModel, expectedOperation] of [
      ["cs", "Diarizace", "Rozpoznání mluvčích"],
      ["en", "Diarization", "Speaker recognition"],
    ] as const) {
      const tenantId = await createTestTenant(adminPool);
      const caller = await signUp(tenantId, "member", locale);
      await runInTenant(tenantId, async () => {
        const invocation = await createAgentRun(pool, { triggeredBy: "user", task: "usage", unit: "invocation" });
        const session = await createAgentRun(pool, { triggeredBy: "user", task: "usage", unit: "session" });
        for (const run of [invocation, session]) {
          await recordTokenGatewayCall(pool, {
            provider: "anthropic",
            model: "claude-sonnet-5",
            inputTokens: 10,
            outputTokens: 5,
            costUsd: 1,
            agentRunId: run.id,
            operation: "agent_turn",
          });
        }
        const audio = await reserveGatewayCall(pool, {
          provider: "pyannoteai",
          model: "pyannote-3",
          estimatedCostUsd: 1,
          operation: "transcription_diarize",
        });
        await settleAudioGatewayCall(pool, audio.id, { audioSeconds: 60, costUsd: 1 });
      });
      const clock = await adminPool.query<{ now: Date }>("SELECT now() AS now");
      const instant = clock.rows[0]?.now.getTime();
      if (instant === undefined) throw new Error("Missing database time");
      const range = new URLSearchParams({
        from: new Date(instant - 86_400_000).toISOString(),
        to: new Date(instant + 86_400_000).toISOString(),
      });
      const answer = await send(caller, GET(`/api/ai-usage?${range.toString()}`));
      expect(answer.status).toBe(200);
      const body: unknown = JSON.parse(answer.text);
      if (
        !isRecord(body) ||
        !Array.isArray(body.byModel) ||
        !Array.isArray(body.byOperation) ||
        !Array.isArray(body.rows)
      )
        throw new Error("Invalid usage response");
      expect(body).toMatchObject({ totalCostUsd: 3, estimated: false });
      expect(body.byModel).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            provider: "anthropic",
            model: "claude-sonnet-5",
            displayName: "Claude Sonnet",
            callCount: 2,
            inputTokens: 20,
            outputTokens: 10,
            audioSeconds: null,
            costUsd: 2,
            operations: ["agent_turn"],
          }),
          expect.objectContaining({
            provider: "pyannoteai",
            model: "pyannote-3",
            displayName: expectedModel,
            callCount: 1,
            inputTokens: null,
            outputTokens: null,
            audioSeconds: 60,
            costUsd: 1,
            operations: ["transcription_diarize"],
          }),
        ]),
      );
      expect(body.byModel).toHaveLength(2);
      expect(body.byModel.every((entry: unknown) => isRecord(entry) && !("runUnit" in entry))).toBe(true);
      expect(body.byOperation).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            operation: "transcription_diarize",
            label: expectedOperation,
            costUsd: 1,
            callCount: 1,
          }),
        ]),
      );
      expect(body.rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ model: "claude-sonnet-5", runUnit: "invocation", callCount: 1 }),
          expect.objectContaining({ model: "claude-sonnet-5", runUnit: "session", callCount: 1 }),
          expect.objectContaining({ model: "pyannote-3", nativeUnit: "audio_seconds", audioSeconds: 60 }),
        ]),
      );
    }
  });

  it("triggers an automation over authenticated HTTP and rejects a second request while its worker runs", async () => {
    const heartbeat = await inTenantTransaction(b.tenantId, (client) =>
      createHeartbeat(client, {
        projectItemId: b.projectItemId,
        name: "Manual worker evidence",
        rule: { kind: "interval", minutes: 5 },
        actionId: CORE_AGENT_RUN_ACTION_ID,
        actionConfig: { task: "manual evidence" },
      }),
    );
    const path = `/api/heartbeats/${heartbeat.id}/trigger`;
    const first = await send(b.member, POST(path, {}));
    expect(first.status).toBe(202);
    const firstBody: unknown = JSON.parse(first.text);
    if (!isRecord(firstBody) || typeof firstBody.jobKey !== "string") throw new Error("Missing job key");
    expect(firstBody.activeRun).toBeNull();
    let releaseRun: () => void = () => {};
    let signalStarted: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const workerPool = await createRuntimeRolePool(adminPool, "alldots_data");
    workerPool.options.max = 5;
    workerPool.options.connectionTimeoutMillis = 2000;
    workerPool.options.statement_timeout = 3000;
    workerPool.options.query_timeout = 4000;
    const registry = createActionRegistry();
    registry.set(
      CORE_AGENT_RUN_ACTION_ID,
      coreAgentRunAction(workerPool, async () => {
        signalStarted();
        await gate;
        return { result: "done" };
      }),
    );
    const task = createCoreTaskList(workerPool, registry)[AGENT_TASK_NAMES.HEARTBEAT_FIRE_AGENT];
    if (!task) {
      const failure = new Error("Missing heartbeat worker task");
      let cleanupFailure: { error: unknown } | undefined;
      try {
        await workerPool.end();
      } catch (cleanup) {
        cleanupFailure = { error: cleanup };
      }
      if (cleanupFailure)
        throw new AggregateError([failure, cleanupFailure.error], "Worker setup cleanup failed", { cause: failure });
      throw failure;
    }
    const observer = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      max: 1,
      connectionTimeoutMillis: 2000,
      statement_timeout: 3000,
      query_timeout: 4000,
    });
    const invalidations: Array<{ tenantId: string; threadId: string }> = [];
    setSempThreadInvalidationHook((event) => invalidations.push(event));
    let runner: Awaited<ReturnType<typeof runWorker>> | undefined;
    let running: Promise<{ ok: true } | { ok: false; error: unknown }> | undefined;
    let failure: { error: unknown } | undefined;
    let runningFailureObserved = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      runner = await runWorker({
        pgPool: workerPool,
        taskList: { [AGENT_TASK_NAMES.HEARTBEAT_FIRE_AGENT]: task },
        concurrency: 1,
        pollInterval: 50,
        noHandleSignals: true,
      });
      running = runner.promise.then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      const startOutcome = await Promise.race([
        started.then(() => ({ kind: "started" as const })),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Worker did not start")), 5000);
        }),
        running.then((result) => ({ kind: "settled" as const, result })),
      ]);
      if (startOutcome.kind === "settled") {
        if (!startOutcome.result.ok) {
          runningFailureObserved = true;
          throw startOutcome.result.error;
        }
        throw new Error("Worker stopped before start");
      }
      const runs = await runInTenant(b.tenantId, () => listAgentRunsByHeartbeat(pool, heartbeat.id));
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({ status: "running", actorUserId: b.member.userId, parentRunId: null });
      expect(invalidations).toEqual([{ tenantId: b.tenantId, threadId: runs[0]?.threadId }]);
      const second = await send(b.member, POST(path, {}));
      expect(second.status).toBe(409);
      expect(JSON.parse(second.text)).toMatchObject({
        error: {
          code: "heartbeat_running",
          details: {
            activeRun: {
              id: runs[0]?.id,
              status: "running",
              triggeredBy: "heartbeat",
              threadId: runs[0]?.threadId,
            },
          },
        },
      });
    } catch (error) {
      failure = { error };
    }
    if (timer) clearTimeout(timer);
    releaseRun();
    const cleanupErrors: unknown[] = [];
    try {
      const deadline = Date.now() + 5000;
      for (;;) {
        const job = await observer.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM graphile_worker.jobs WHERE key = $1",
          [firstBody.jobKey],
        );
        if (job.rows[0]?.count === 0) break;
        if (Date.now() >= deadline) throw new Error("Worker did not finish publishing its job outcome");
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
      }
    } catch (error) {
      cleanupErrors.push(error);
    }
    if (runner) {
      try {
        await runner.stop();
      } catch (error) {
        cleanupErrors.push(error);
      }
      if (running) {
        const result = await running;
        if (!result.ok && !runningFailureObserved) cleanupErrors.push(result.error);
      }
    }
    try {
      await workerPool.end();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await observer.end();
    } catch (error) {
      cleanupErrors.push(error);
    }
    setSempThreadInvalidationHook(() => {});
    if (cleanupErrors.length)
      throw new AggregateError(
        failure ? [failure.error, ...cleanupErrors] : cleanupErrors,
        "HTTP worker cleanup failed",
        { cause: failure?.error },
      );
    if (failure) throw failure.error;
    const runs = await runInTenant(b.tenantId, () => listAgentRunsByHeartbeat(pool, heartbeat.id));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      status: "done",
      parentRunId: null,
      actorUserId: b.member.userId,
      heartbeatOccurrenceId: null,
      retryOfRunId: null,
      attempt: 1,
    });
  });

  it("drains an owned worker when heartbeat setup fails before the action", async () => {
    const heartbeat = await inTenantTransaction(b.tenantId, (client) =>
      createHeartbeat(client, {
        projectItemId: b.projectItemId,
        name: "Pre-action failure",
        rule: { kind: "interval", minutes: 5 },
        actionId: CORE_AGENT_RUN_ACTION_ID,
        actionConfig: { task: "not invoked" },
      }),
    );
    const answer = await send(b.member, POST(`/api/heartbeats/${heartbeat.id}/trigger`, {}));
    expect(answer.status).toBe(202);
    const body: unknown = JSON.parse(answer.text);
    if (!isRecord(body) || typeof body.jobKey !== "string") throw new Error("Missing job key");
    const owned = await createRuntimeRolePool(adminPool, "alldots_data");
    owned.options.max = 5;
    owned.options.connectionTimeoutMillis = 2000;
    owned.options.statement_timeout = 3000;
    owned.options.query_timeout = 4000;
    const observer = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      max: 1,
      connectionTimeoutMillis: 2000,
      statement_timeout: 3000,
      query_timeout: 4000,
    });
    let signalFailure: () => void = () => {};
    const observed = new Promise<void>((resolve) => {
      signalFailure = resolve;
    });
    const injected = new Error("pre-action connection failure");
    let injectedOnce = false;
    const actionPool = new Proxy(owned, {
      get(target, property, receiver) {
        if (property === "connect" && !injectedOnce)
          return () => {
            injectedOnce = true;
            signalFailure();
            return Promise.reject(injected);
          };
        const value: unknown = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    let invoked = false;
    const registry = createActionRegistry();
    registry.set(
      CORE_AGENT_RUN_ACTION_ID,
      coreAgentRunAction(actionPool, async () => {
        invoked = true;
        return { result: "unexpected" };
      }),
    );
    const task = createCoreTaskList(actionPool, registry)[AGENT_TASK_NAMES.HEARTBEAT_FIRE_AGENT];
    let runner: Awaited<ReturnType<typeof runWorker>> | undefined;
    let running: Promise<{ ok: true } | { ok: false; error: unknown }> | undefined;
    let failure: { error: unknown } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!task) throw new Error("Missing heartbeat worker task");
      runner = await runWorker({
        pgPool: owned,
        taskList: { [AGENT_TASK_NAMES.HEARTBEAT_FIRE_AGENT]: task },
        concurrency: 1,
        pollInterval: 50,
        noHandleSignals: true,
      });
      running = runner.promise.then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      await Promise.race([
        observed,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Pre-action failure did not occur")), 5000);
        }),
      ]);
      const deadline = Date.now() + 5000;
      for (;;) {
        const row = await observer.query<{ last_error: string | null }>(
          "SELECT last_error FROM graphile_worker.jobs WHERE key = $1",
          [body.jobKey],
        );
        if (row.rows[0]?.last_error?.includes(injected.message)) break;
        if (Date.now() >= deadline) throw new Error("Worker did not publish its setup failure");
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
      }
    } catch (error) {
      failure = { error };
    }
    if (timer) clearTimeout(timer);
    const errors: unknown[] = [];
    if (runner) {
      try {
        await runner.stop();
      } catch (error) {
        errors.push(error);
      }
      if (running) {
        const result = await running;
        if (!result.ok) errors.push(result.error);
      }
    }
    try {
      await owned.end();
    } catch (error) {
      errors.push(error);
    }
    try {
      await observer.end();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length)
      throw new AggregateError(failure ? [failure.error, ...errors] : errors, "Pre-action worker cleanup failed", {
        cause: failure?.error,
      });
    if (failure) throw failure.error;
    expect(invoked).toBe(false);
    expect(await runInTenant(b.tenantId, () => listAgentRunsByHeartbeat(pool, heartbeat.id))).toEqual([]);
    const row = await adminPool.query<{ last_error: string | null }>(
      "SELECT last_error FROM graphile_worker.jobs WHERE key = $1",
      [body.jobKey],
    );
    expect(row.rows[0]?.last_error).toContain(injected.message);
  });

  it("bounds the owned job observer when its database read is blocked", async () => {
    const observer = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      max: 2,
      connectionTimeoutMillis: 1000,
      statement_timeout: 400,
      query_timeout: 1500,
    });
    let release: () => void = () => {};
    let announce: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      announce = resolve;
    });
    const holder = runInTenant(b.tenantId, () =>
      withTransaction(observer, async (client) => {
        await client.query("LOCK TABLE graphile_worker._private_jobs IN ACCESS EXCLUSIVE MODE");
        announce();
        await gate;
      }),
    ).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    let failure: { error: unknown } | undefined;
    let holderFailureObserved = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        locked.then(() => ({ kind: "locked" as const })),
        holder.then((outcome) => ({ kind: "settled" as const, outcome })),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Observer lock did not start")), 2000);
        }),
      ]);
      if (result.kind === "settled") {
        if (!result.outcome.ok) {
          holderFailureObserved = true;
          throw result.outcome.error;
        }
        throw new Error("Observer lock ended too early");
      }
      let refusal: unknown;
      try {
        await observer.query("SELECT count(*) FROM graphile_worker.jobs");
        throw new Error("Blocked observer unexpectedly completed");
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toMatchObject({ code: "57014" });
    } catch (error) {
      failure = { error };
    }
    if (timer) clearTimeout(timer);
    release();
    const held = await holder;
    const errors: unknown[] = [];
    if (!held.ok && !holderFailureObserved) errors.push(held.error);
    try {
      const result = await observer.query<{ count: number }>("SELECT count(*)::int AS count FROM graphile_worker.jobs");
      expect(result.rows[0]?.count).toEqual(expect.any(Number));
    } catch (error) {
      errors.push(error);
    }
    try {
      await observer.end();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length)
      throw new AggregateError(failure ? [failure.error, ...errors] : errors, "Observer cleanup failed", {
        cause: failure?.error,
      });
    if (failure) throw failure.error;
  });

  it("refuses disabled and item-event automations over authenticated HTTP", async () => {
    const heartbeats = await inTenantTransaction(b.tenantId, async (client) => {
      const disabled = await createHeartbeat(client, {
        projectItemId: b.projectItemId,
        name: "Disabled manual evidence",
        rule: { kind: "interval", minutes: 5 },
        actionId: CORE_AGENT_RUN_ACTION_ID,
        enabled: false,
      });
      const event = await createHeartbeat(client, {
        projectItemId: b.projectItemId,
        name: "Event manual evidence",
        rule: { kind: "onItemEvent", databaseId: b.databaseId, event: "create" },
        actionId: CORE_AGENT_RUN_ACTION_ID,
      });
      return { disabled, event };
    });
    for (const [heartbeat, code] of [
      [heartbeats.disabled, "heartbeat_disabled"],
      [heartbeats.event, "heartbeat_event_triggered"],
    ] as const) {
      const answer = await send(b.member, POST(`/api/heartbeats/${heartbeat.id}/trigger`, {}));
      expect(answer.status).toBe(409);
      expect(JSON.parse(answer.text)).toMatchObject({ error: { code } });
      expect(await runInTenant(b.tenantId, () => listAgentRunsByHeartbeat(pool, heartbeat.id))).toEqual([]);
      const jobs = await runInTenant(b.tenantId, () =>
        pool.query<{ count: number }>("SELECT count(*)::int AS count FROM graphile_worker.jobs WHERE key = $1", [
          `heartbeat-fire:manual:${heartbeat.id}`,
        ]),
      );
      expect(jobs.rows[0]?.count).toBe(0);
    }
  });

  it("validates notification preferences over HTTP without changing stored values", async () => {
    const path = "/api/notification-preferences";
    const beforeText = await sendOk(a.member, GET(path));
    const before: unknown = JSON.parse(beforeText);
    if (!isRecord(before) || typeof before.approvals !== "boolean") throw new Error("Invalid preferences response");
    try {
      const changed: unknown = JSON.parse(await sendOk(a.member, PATCH(path, { approvals: false })));
      expect(changed).toMatchObject({ approvals: false });
      const persisted = await sendOk(a.member, GET(path));
      expect(JSON.parse(persisted)).toEqual(changed);
      for (const [body, field] of [
        [{ problemsLevel: "invalid" }, "problemsLevel"],
        [{ approvals: true, "private-key-sentinel": "private-value-sentinel" }, "body"],
      ] as const) {
        const errorLog = vi.spyOn(logger, "error");
        const warnLog = vi.spyOn(logger, "warn");
        let answer: Awaited<ReturnType<typeof send>>;
        try {
          answer = await send(a.member, PATCH(path, body));
          expect(errorLog).not.toHaveBeenCalled();
          expect(warnLog).not.toHaveBeenCalled();
        } finally {
          errorLog.mockRestore();
          warnLog.mockRestore();
        }
        expect(answer.status).toBe(400);
        expect(JSON.parse(answer.text)).toMatchObject({ error: { code: "validation_failed", details: { field } } });
        expectText(answer.text, [], ["private-key-sentinel", "private-value-sentinel"]);
        expect(await sendOk(a.member, GET(path))).toBe(persisted);
      }
    } finally {
      await sendOk(a.member, PATCH(path, { approvals: before.approvals }));
    }
  });

  it("serves app modules to a user session only, refuses an invalid PATCH without changing stored values and never echoes an unknown key", async () => {
    const path = "/api/app-modules";
    for (const caller of [null, mcpRunCredential]) {
      const attempts = [await send(caller, GET(path)), await send(caller, PATCH(path, { modules: { books: true } }))];
      expect(attempts.map((attempt) => attempt.status)).toEqual([401, 401]);
    }
    expect(JSON.parse(await sendOk(a.member, GET(path)))).toEqual({
      modules: [
        { key: "books", enabled: false },
        { key: "movies", enabled: false },
        { key: "recipes", enabled: false },
        { key: "transcripts", enabled: true },
        { key: "finance", enabled: false },
        { key: "habits", enabled: false },
        { key: "appBlocking", enabled: false },
      ],
    });

    const persisted = await sendOk(a.member, GET(path));
    for (const [body, field] of [
      [{ modules: { books: "yes" } }, "modules.books"],
      [{ modules: {} }, "modules"],
      [{ modules: { books: true, "private-key-sentinel": true } }, "modules"],
      [{ modules: { books: true }, mode: "all" }, "body"],
    ] as const) {
      const errorLog = vi.spyOn(logger, "error");
      const warnLog = vi.spyOn(logger, "warn");
      let answer: Awaited<ReturnType<typeof send>>;
      try {
        answer = await send(a.member, PATCH(path, body));
        expect(errorLog).not.toHaveBeenCalled();
        expect(warnLog).not.toHaveBeenCalled();
      } finally {
        errorLog.mockRestore();
        warnLog.mockRestore();
      }
      expect(answer.status).toBe(400);
      expect(JSON.parse(answer.text)).toMatchObject({ error: { code: "validation_failed", details: { field } } });
      expectText(answer.text, [], ["private-key-sentinel"]);
      expect(await sendOk(a.member, GET(path))).toBe(persisted);
    }
  });

  it("serves the project database grants to a user session only and applies a patch to the project's agent", async () => {
    const path = `/api/projects/${b.projectItemId}/database-grants`;
    const healthId = await databaseIdFor(b.tenantId, "healthRecords");
    const tasksId = await databaseIdFor(b.tenantId, "tasks");
    const grants = async (): Promise<string[]> => {
      const { rows } = await adminPool.query<{ database_id: string; access: string }>(
        "SELECT database_id, access FROM agent_database_grants WHERE project_item_id = $1 ORDER BY database_id",
        [b.projectItemId],
      );
      return rows.map((row) => `${row.database_id} ${row.access}`);
    };
    const accessIn = (text: string, databaseId: string): unknown => {
      const rows: unknown = JSON.parse(text);
      const parsed = z.object({ rows: z.array(z.object({ databaseId: z.string(), access: z.string() })) }).parse(rows);
      return parsed.rows.find((row) => row.databaseId === databaseId)?.access;
    };
    const patch = (caller: Caller | null, body: unknown) => send(caller, PATCH(path, body));

    // Neither route answers without a session, nor to the run credential of the project's own agent.
    for (const caller of [null, mcpRunCredential]) {
      const attempts = [await send(caller, GET(path)), await patch(caller, { databaseId: healthId, access: "write" })];
      expect(attempts.map((attempt) => attempt.status)).toEqual([401, 401]);
    }
    expect(await grants()).toEqual([]);

    // A session sees the sensitive database closed, opens it, and the project's agent is let in.
    expect(accessIn(await sendOk(b.member, GET(path)), healthId)).toBe("none");
    const opened = await patch(b.member, { databaseId: healthId, access: "write" });
    expect(opened.status, opened.text).toBe(200);
    expect(JSON.parse(opened.text)).toMatchObject({ databaseId: healthId, key: "healthRecords", access: "write" });
    expect(await grants()).toEqual([`${healthId} write`]);
    expect(accessIn(await sendOk(b.member, GET(path)), healthId)).toBe("write");
    const record = readString(
      await sendOk(b.member, POST(`/api/databases/${healthId}/items`, { properties: { name: "Grants probe" } })),
      "id",
    );
    const agentRead = () => send(mcpRunCredential, mcpCall("item.get", { itemId: record }));
    const allowed = await agentRead();
    expect(allowed.status, allowed.text).toBe(200);
    expect(allowed.text).toContain(record);

    // Closing it again removes the row and the same agent call is refused.
    expect((await patch(b.member, { databaseId: healthId, access: "none" })).status).toBe(200);
    expect(await grants()).toEqual([]);
    const refused = await agentRead();
    expectText(refused.text, ['"code":"forbidden"'], ["Grants probe"]);

    // An open system database and a malformed body are 400 and store nothing.
    expect((await patch(b.member, { databaseId: tasksId, access: "none" })).status).toBe(400);
    expect((await patch(b.member, { databaseId: healthId, access: "admin" })).status).toBe(400);
    expect(await grants()).toEqual([]);
  });

  it("routes no area overview: it answers like an unknown route", async () => {
    const id = randomUUID();
    const unknown = await send(b.member, GET(`/api/not-a-route/${id}/overview`));
    const overview = await send(b.member, GET(`/api/areas/${id}/overview`));
    expect(overview.status).toBe(404);
    expect(overview).toEqual(unknown);
  });

  it("omits a historical foreign blob from an authenticated item envelope", async () => {
    const path = `/api/items/${a.fileItemId}`;
    const ownText = await sendOk(a.member, GET(path));
    const own: unknown = JSON.parse(ownText);
    if (!isRecord(own) || !isRecord(own.properties)) throw new Error("expected item properties");
    expect(own).toHaveProperty("blobs.file.blobId", a.blobId);
    const original = own.properties;
    const historical = { ...original, file: { blobId: b.blobId } };
    // Writes invalid JSONB the blob-reference guard would refuse; the fixture is tenant-scoped.
    async function replaceProperties(properties: Record<string, unknown>) {
      await inTenantTransaction(a.tenantId, async (client) => {
        const result = await client.query("UPDATE items SET properties = $3::jsonb WHERE tenant_id = $1 AND id = $2", [
          a.tenantId,
          a.fileItemId,
          JSON.stringify(properties),
        ]);
        expect(result.rowCount).toBe(1);
      });
    }
    try {
      await replaceProperties(historical);
      const answer = await send(a.member, GET(path));
      expect(answer.status).toBe(200);
      const body: unknown = JSON.parse(answer.text);
      expect(body).toMatchObject({ properties: historical });
      expect(body).not.toHaveProperty("blobs");
    } finally {
      await replaceProperties(original);
    }
  });

  it("isolates link operations through HTTP and MCP on the runtime role", async () => {
    const cp = createChokePoint(pool);
    const setup = (tenantId: string) =>
      runInTenant(tenantId, async () => {
        const database = await cp.createDatabase({ name: "Link isolation" });
        await cp.createProperty({ databaseId: database.id, key: "note", name: "Note", type: "text" });
        const source = await cp.createItem({ databaseId: database.id, properties: { note: "source" } });
        const target = await cp.createItem({ databaseId: database.id, properties: { note: "target" } });
        await withTransaction(pool, (client) =>
          insertValueLink(client, {
            itemId: target.id,
            propertyKey: "note",
            ruleKey: "test",
            sources: [{ kind: "item", sourceItemId: source.id, sourcePropertyKey: "note" }],
          }),
        );
        return target.id;
      });
    const foreign = await setup(a.tenantId);
    const own = await setup(b.tenantId);
    const readForeign = () => send(a.member, GET(`/api/items/${foreign}?include=links`));
    const before = await readForeign();
    expect(before.status).toBe(200);
    for (const action of ["unlink", "relink"]) {
      await expectForeign404(b.member, [foreign], ([id]) => POST(`/api/items/${id}/links/note/${action}`));
      expect((await send(b.member, POST(`/api/items/${own}/links/note/${action}`))).status).toBe(200);
      expect(await readForeign()).toEqual(before);
    }
    for (const caller of [b.member, mcpRunCredential]) {
      for (const action of ["unlink", "relink"] as const) {
        const operation: GenericOperationName = action === "unlink" ? "link.unlink" : "link.relink";
        const refused = await expectForeignLikeRandom(caller, [foreign], ([itemId]) =>
          mcpCall(operation, { itemId, propertyKey: "note" }),
        );
        expect(refused.status).toBe(200);
        expect(refused.text).toContain('"error"');
        // An agent run that ends an active link is asked for approval first, so the member ends the
        // link and the run's unlink is the no-op of an already broken one.
        if (caller === mcpRunCredential && action === "unlink") {
          await send(b.member, POST(`/api/items/${own}/links/note/unlink`));
        }
        const allowed = await send(caller, mcpCall(operation, { itemId: own, propertyKey: "note" }));
        expect(allowed.status).toBe(200);
        expect(allowed.text).not.toContain('"error"');
        expect(await readForeign()).toEqual(before);
      }
    }
  });

  it("answers A's own ids differently from random ids on every probed route, so a foreign answer is a real refusal", async () => {
    // Positive control for the tenant cases: for each id they probe, A naming its own row must take
    // another branch than A naming a random id. Mutating probes are idempotent for A's rows or
    // undone right after; the destructive routes share their ids with a read probed here.
    for (const probe of ownerProbes()) {
      const random = probe.ids.map(() => randomUUID());
      const own = await send(a.member, probe.build(probe.ids));
      const unknown = await send(a.member, probe.build(random));
      const label = `${probe.label}: ${own.status} ${own.text.slice(0, 200)}`;
      expect.soft(masked(own, probe.ids), label).not.toEqual(masked(unknown, random));
      if (probe.status !== undefined) expect.soft(own.status, label).toBe(probe.status);
      if (probe.contains !== undefined) {
        expect
          .soft(
            probe.contains.filter((value) => !own.text.includes(value)),
            label,
          )
          .toEqual([]);
      }
      await probe.undo?.();
    }
    a.itemVersion = readString(await sendOk(a.member, GET(`/api/items/${a.itemId}`)), "updatedAt");
  });

  for (const entry of API_ENTRIES) {
    const run = ROUTE_CASES[entry.name];
    it(`${entry.tenancy}: ${entry.name} (${entry.method} ${entry.path})`, async () => {
      if (!run) throw new Error(`no isolation case for '${entry.name}'`);
      await run();
    });
  }

  it("has a case for exactly the entries that declare a space", () => {
    expect(Object.keys(SPACE_CASES).sort()).toEqual(
      API_ENTRIES.filter((entry) => entry.space !== undefined)
        .map((entry) => entry.name)
        .sort(),
    );
  });

  it("has a case for every generic operation", () => {
    expect(Object.keys(MCP_CASES).sort()).toEqual([...GENERIC_OPERATION_NAMES].sort());
  });

  it("is accompanied by the files that run the MCP operations and every part of the space form", async () => {
    const parts = Array.from({ length: SPACE_ROUTE_PARTS }, (_, index) => index + 1);
    const registrations = [
      { file: "tenantIsolationMcpOperations.test.ts", call: "registerMcpOperationCases();" },
      ...parts.map((part) => ({
        file: `tenantIsolationSpaceRoutes${part}.test.ts`,
        call: `registerSpaceRoutePart(${part});`,
      })),
    ];
    for (const { file, call } of registrations) {
      const text = await readFile(fileURLToPath(new URL(file, import.meta.url)), "utf8");
      const registered = text.split("\n").map((line) => line.trim());
      expect(registered, `${file} does not run its cases`).toContain(call);
      expect(registered, `${file} does not set up its world`).toContain("registerIsolationWorld();");
    }
  });
});
