import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { Pool, PoolClient } from "pg";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import {
  getDocById,
  getItemsByIds,
  getNotificationById,
  isPageOpenToPerson,
  listActiveSpaceMemberships,
  MEMBERSHIP_CHANNEL,
  parseMembershipSignal,
  withTransaction,
} from "@alldots/data";
import { runAsSystem, runInTenant, type SpaceMember, type SpaceMemberRole } from "@alldots/shared";
import {
  AGENT_STREAM_CHANNEL,
  REALTIME_CHANNEL,
  parseAgentStreamEnvelope,
  parseRealtimeEnvelope,
  type AgentStreamMessage,
  type RealtimeMessage,
} from "./pgNotifyPublisher.js";
import { logger } from "./logger.js";
import { createAgentRunWatchRegistry, type VoiceRunWatchInput } from "./agentRunWatch.js";
import { createDocSyncRegistry } from "./docSync.js";
import { createClosedDatabaseGate, type DatabaseInvalidation } from "./closedDatabaseGate.js";
import { decodeDocId, isUuid, parseBinaryFrame, parseInboundFrame, type OutboundFrame } from "./protocolV1.js";
import { sendWithBackpressure } from "./backpressure.js";
import { createInvalidationCoalescer } from "./invalidationCoalescer.js";
import { createDocInvalidationThrottle } from "./docInvalidationThrottle.js";

/** The identity every `WS /api/sync` socket is associated with for its whole lifetime. */
export interface SyncIdentity {
  tenantId: string;
  userId: string;
  sessionId: string;
}

export interface SyncServerOptions {
  /**
   * Authenticates the upgrade request like any other route (session cookie or `Authorization: Bearer`). On `null`,
   * `handleUpgrade` responds 401 on the raw socket, so no socket ever exists for a bad credential.
   */
  authenticate: (req: IncomingMessage) => Promise<SyncIdentity | null>;
  /**
   * Called on every heartbeat tick as a fallback for a socket whose process missed its `session_revoked` notification.
   */
  revalidateSession: (sessionId: string) => Promise<boolean>;
  /** Defaults to 30 seconds. */
  heartbeatIntervalMs?: number;
}

export interface SyncServer {
  subscribeVoice(input: VoiceRunWatchInput): Promise<() => Promise<void>>;
  /** Wire this to the underlying `http.Server`'s `'upgrade'` event for the `/api/sync` path. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
  /**
   * Closes every open socket of `tenantId` with 4401 `"account deactivated"`. An upgrade of that tenant that began
   * authenticating before this call is closed the same way once it attaches. For a space, no socket is bound to it:
   * every socket stops receiving its frames and loses its documents of it.
   */
  closeTenant(tenantId: string): void;
  close(): Promise<void>;
}

/** The only `type` values a drop warning may name. */
const KNOWN_MESSAGE_TYPES: ReadonlySet<string> = new Set<RealtimeMessage["type"] | AgentStreamMessage["type"]>([
  "invalidation",
  "reset",
  "doc_update",
  "agent_run_event",
  "notification_created",
  "notification_read_state",
  "session_revoked",
  "agent_run_delta",
]);

const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;

/** Outside the 1000-1015 range reserved by the protocol. */
export const SESSION_REVOKED_CLOSE_CODE = 4401;

/**
 * RFC 6455 1012 ("Service Restart"), for both a LISTEN-connection outage and a controlled shutdown. NOTIFY is never
 * persisted, so there is nothing to replay: every client is forced through its own resume path.
 */
const SERVICE_RESTART_CLOSE_CODE = 1012;

/** `ws`'s `maxPayload` closes an over-limit connection (1009) before the frame reaches the handler. */
const MAX_INBOUND_FRAME_BYTES = 2_000_000;

/** An unresponsive socket is closed within ~90s. */
const MAX_MISSED_PONGS = 2;

/** Base and cap for the LISTEN-connection reconnect backoff after an outage. */
const LISTEN_RECONNECT_BASE_DELAY_MS = 200;
const LISTEN_RECONNECT_MAX_DELAY_MS = 5_000;

function rawDataToBuffer(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (Buffer.isBuffer(data)) return data;
  return Buffer.from(data);
}

function rejectUpgrade(socket: Duplex): void {
  socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  socket.destroy();
}

/**
 * `WS /api/sync`: the one authenticated, multiplexed connection per client, bound to a verified user/session for its
 * whole lifetime. Owns this process's single LISTEN connection on `REALTIME_CHANNEL`. Every payload is a `{ tenantId,
 * message }` envelope; an unparseable one is dropped and logged, a valid one is handled inside
 * `runInTenant(envelope.tenantId)`, and it is delivered only to the sockets of that tenant's users: the socket's own
 * personal tenant, and each space in which its user is an active member, with the `spaceId` on the frame. The spaces
 * are read when the socket connects and again, for that user's sockets, on each `MEMBERSHIP_CHANNEL` signal, which is a
 * hint and carries no authority.
 *
 * - `session_revoked` closes every socket of that exact session with 4401.
 * - `invalidation` sends a thin frame; the client refetches over REST. Item, relation and schema invalidations name no
 *   writer and go to the whole tenant, except one that names a member whose personal values changed.
 *   Owner/actor-scoped invalidations (`approvalRequest`, `agentRuns`, `notificationPreferences`, `badgeCounts`,
 *   `account`) go only to the named user and are dropped when no user is named; the other scopes go tenant-wide,
 *   narrowed to one user when the message names one. An `item`, `relation` or `schema` invalidation is dropped while a
 *   database it names is closed because its app module is off, an `inboxCards` one while a disabled app module hides
 *   its card, and a document invalidation while the page is one that module closes (`isPageOpenToPerson`); the closed
 *   databases are read from the database, in the tenant's scope, after the message arrived, never from a cache; a
 *   `relation` one names both ends of its edge and is dropped when either is closed. The `schema` invalidation of an
 *   app module switch is not checked: it is delivered even for a closed database, so a client drops it.
 * - `notification_created` / `notification_read_state` fetch the current row and send it only to its own `userId`:
 *   the one place a full row is sent, because a notification's pre-rendered `title` has no second enforcement layer.
 * - `doc_update` fans out to `docSync`, which forwards it only to sockets that have that document open, and not while
 *   it is closed by a disabled app module (`isPageOpenToPerson`).
 *
 * `agent:watch` creates an authorized, cursor-backed subscription: durable events are replayed from `agent_run_events`
 * and live references follow without a gap. Typing deltas arrive on `AGENT_STREAM_CHANNEL` and reach only those
 * watchers. `doc:open`/`doc:close` and binary sync frames are handled through `docSync`.
 */
export async function createSyncServer(pool: Pool, options: SyncServerOptions): Promise<SyncServer> {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_INBOUND_FRAME_BYTES });
  const identityByClient = new WeakMap<WebSocket, SyncIdentity>();
  // The spaces a socket's user is an active member of, with their role, as the last read found them.
  const spacesByClient = new WeakMap<WebSocket, ReadonlyMap<string, SpaceMemberRole>>();
  // Orders the reads of one user's spaces: a read applies to a socket only when no later read has.
  let spacesGeneration = 0;
  const spacesGenerationByClient = new WeakMap<WebSocket, number>();
  let membershipSignalCount = 0;
  let refreshesInFlight = 0;
  const heldMessages: Array<() => void> = [];
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const agentRunWatch = createAgentRunWatchRegistry(pool);
  const docSync = createDocSyncRegistry(pool);
  const closedDatabaseGate = createClosedDatabaseGate(pool);
  let closed = false;
  // Per-tenant close counter, so an upgrade can tell whether its tenant was closed after it began authenticating.
  let tenantCloseCount = 0;
  const lastTenantClose = new Map<string, number>();

  const invalidationCoalescer = createInvalidationCoalescer();

  /** The socket's user and the role the last read found for them in `spaceId`, or `null` when they are no active member. */
  function memberOf(client: WebSocket, spaceId: string): SpaceMember | null {
    const identity = identityByClient.get(client);
    const role = spacesByClient.get(client)?.get(spaceId);
    return identity === undefined || role === undefined ? null : { userId: identity.userId, role };
  }

  /** A frame of the socket's own personal tenant as it is; one of a space with that space's id. */
  function labelled(client: WebSocket, tenantId: string, frame: OutboundFrame): OutboundFrame {
    return identityByClient.get(client)?.tenantId === tenantId ? frame : { ...frame, spaceId: tenantId };
  }

  function deliver(client: WebSocket, tenantId: string, unlabelled: OutboundFrame): void {
    const frame = labelled(client, tenantId, unlabelled);
    if (frame.type === "invalidate" && (frame.scope === "item" || frame.scope === "relation")) {
      invalidationCoalescer.enqueue(client, frame);
      return;
    }
    sendWithBackpressure(client, JSON.stringify(frame));
  }

  /**
   * Replaces the spaces of a socket with what a read that began at `generation` found, unless a later read has applied
   * already. A space deactivated after that read began is left out, and each space the socket no longer has loses its
   * documents and its queued frames.
   */
  function applySpaces(
    client: WebSocket,
    read: ReadonlyMap<string, SpaceMemberRole>,
    generation: number,
    closesBefore: number,
  ): void {
    if ((spacesGenerationByClient.get(client) ?? 0) >= generation) return;
    spacesGenerationByClient.set(client, generation);
    const next = new Map([...read].filter(([spaceId]) => (lastTenantClose.get(spaceId) ?? 0) <= closesBefore));
    const previous = spacesByClient.get(client);
    spacesByClient.set(client, next);
    for (const spaceId of previous?.keys() ?? []) {
      if (!next.has(spaceId)) forgetSpace(client, spaceId);
    }
  }

  function forgetSpace(client: WebSocket, spaceId: string): void {
    const identity = identityByClient.get(client);
    const user = identity && { userId: identity.userId, personalTenantId: identity.tenantId };
    docSync.closeSpaceDocs(client, spaceId, user).catch((err: unknown) => {
      logger.error({ err }, "Sync server could not say where a closed page went");
    });
    invalidationCoalescer.discardSpace(client, spaceId);
  }

  async function readSpaces(userId: string): Promise<Map<string, SpaceMemberRole>> {
    // An identity whose user is no uuid is no account of this database, so it belongs to no space.
    if (!isUuid(userId)) return new Map();
    const memberships = await runAsSystem("realtime:memberships", () => listActiveSpaceMemberships(pool, userId));
    return new Map(memberships.map((membership) => [membership.tenantId, membership.role]));
  }

  /**
   * Reads the user's spaces again and applies them to each open socket of theirs at once. A read that fails closes those
   * sockets, which read the spaces again when they reconnect: a socket must not keep a membership that ended.
   */
  async function refreshSpacesOf(userId: string): Promise<void> {
    const clients = [...wss.clients].filter((client) => identityByClient.get(client)?.userId === userId);
    if (clients.length === 0) return;
    const generation = ++spacesGeneration;
    const closesBefore = tenantCloseCount;
    refreshesInFlight += 1;
    try {
      let read: Map<string, SpaceMemberRole>;
      try {
        read = await readSpaces(userId);
      } catch (err) {
        logger.error({ err }, "Sync server failed to read a user's spaces");
        for (const client of clients) {
          if (client.readyState === client.OPEN) client.close(SERVICE_RESTART_CLOSE_CODE, "membership read failed");
        }
        return;
      }
      for (const client of clients) {
        if (identityByClient.has(client)) {
          applySpaces(client, read, generation, closesBefore);
          sendWithBackpressure(client, JSON.stringify({ type: "spaces" } satisfies OutboundFrame));
        }
      }
    } finally {
      refreshesInFlight -= 1;
      releaseHeldMessages();
    }
  }

  /**
   * Runs `handle` now, or, while a read of a user's spaces is in flight, after it and in the order the messages arrived,
   * so that a message committed after a membership change never reaches the sockets by the spaces from before it.
   */
  function whenSpacesSettled(handle: () => void): void {
    if (refreshesInFlight === 0 && heldMessages.length === 0) handle();
    else heldMessages.push(handle);
  }

  function releaseHeldMessages(): void {
    while (refreshesInFlight === 0) {
      const handle = heldMessages.shift();
      if (handle === undefined) return;
      try {
        handle();
      } catch (err) {
        logger.error({ err }, "Sync server failed to handle a held realtime message");
      }
    }
  }

  function attachClient(ws: WebSocket, identity: SyncIdentity): void {
    identityByClient.set(ws, identity);

    // `ws` emits protocol faults (e.g. a frame over `maxPayload`) after closing the connection itself; without an
    // `'error'` listener the emitter would throw and crash the process over one client's bad frame.
    ws.on("error", (err: unknown) => {
      logger.error({ err }, "Sync server client socket error");
    });

    // Frames outside the protocol-v1 catalog are dropped without affecting this or any other connection.
    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        const frame = parseBinaryFrame(rawDataToBuffer(data));
        if (!frame) return;
        const docId = decodeDocId(frame.docId);
        if (!docId) return;
        docSync
          .handleBinaryFrame(ws, identity.tenantId, docId, frame.payload, identity.userId, (spaceId) =>
            memberOf(ws, spaceId),
          )
          .catch((err: unknown) => {
            logger.error({ err }, "Sync server failed to handle a doc binary frame");
          });
        return;
      }
      const frame = parseInboundFrame(rawDataToBuffer(data).toString("utf8"));
      if (!frame) return;
      switch (frame.type) {
        case "doc:open": {
          const user = { userId: identity.userId, personalTenantId: identity.tenantId };
          const open =
            frame.spaceId === undefined
              ? docSync.handleOpen(ws, identity.tenantId, frame.docId, undefined, user)
              : docSync.handleOpen(ws, frame.spaceId, frame.docId, memberOf(ws, frame.spaceId), user);
          open.catch((err: unknown) => {
            logger.error({ err }, "Sync server failed to handle doc:open");
          });
          return;
        }
        case "doc:close":
          docSync.handleClose(ws, frame.docId);
          return;
        case "agent:watch":
          agentRunWatch
            .watch(ws, identity.tenantId, identity.userId, frame.runId, frame.afterEventId)
            .catch((err: unknown) => {
              logger.error({ err }, "Sync server failed to watch an agent run");
            });
          return;
        case "agent:unwatch":
          agentRunWatch.unwatch(ws, frame.runId);
          return;
        default:
          return;
      }
    });

    // RFC 6455 control-frame ping, answered by browsers and `URLSession` without client code. A connection that misses
    // `MAX_MISSED_PONGS` consecutive pongs is dropped without waiting for a close handshake.
    let missedPongs = 0;
    ws.on("pong", () => {
      missedPongs = 0;
    });

    const heartbeat = setInterval(() => {
      if (missedPongs >= MAX_MISSED_PONGS) {
        clearInterval(heartbeat);
        ws.terminate();
        return;
      }
      missedPongs += 1;
      if (ws.readyState === ws.OPEN) ws.ping();

      // Fallback for a lost `session_revoked` NOTIFY.
      runAsSystem("realtime:revalidate", () => options.revalidateSession(identity.sessionId))
        .then((active) => {
          if (!active && ws.readyState === ws.OPEN) ws.close(SESSION_REVOKED_CLOSE_CODE, "session revoked");
        })
        .catch((err: unknown) => {
          logger.error({ err }, "Sync heartbeat session revalidation failed");
        });
    }, heartbeatIntervalMs);

    ws.on("close", () => {
      clearInterval(heartbeat);
      identityByClient.delete(ws);
      invalidationCoalescer.discard(ws);
      agentRunWatch.handleSocketClosed(ws);
      docSync.handleSocketClosed(ws);
    });
  }

  async function connectListenClient(): Promise<PoolClient> {
    return runAsSystem("realtime:listen", async () => {
      const client = await pool.connect();
      try {
        await client.query(`LISTEN ${REALTIME_CHANNEL}`);
        await client.query(`LISTEN ${AGENT_STREAM_CHANNEL}`);
        await client.query(`LISTEN ${MEMBERSHIP_CHANNEL}`);
      } catch (err) {
        client.release(true);
        throw err;
      }
      return client;
    });
  }

  let listenClient: PoolClient = await connectListenClient();
  // `onError` and `close()` can race to release the same broken connection.
  let listenClientActive = true;

  /**
   * An open socket that receives the frames of `tenantId`: its personal tenant, or a space its user is an active member
   * of, narrowed to one user's sockets when `userId` is given.
   */
  function isRecipient(client: WebSocket, tenantId: string, userId?: string): boolean {
    const identity = identityByClient.get(client);
    return (
      identity !== undefined &&
      client.readyState === client.OPEN &&
      (identity.tenantId === tenantId || spacesByClient.get(client)?.has(tenantId) === true) &&
      (userId === undefined || identity.userId === userId)
    );
  }

  /** Sends to the open sockets that receive `tenantId`, narrowed to one user's sockets when `userId` is given. */
  function sendToTenant(tenantId: string, frame: OutboundFrame, userId?: string): void {
    for (const client of wss.clients) {
      if (isRecipient(client, tenantId, userId)) deliver(client, tenantId, frame);
    }
  }

  /**
   * Sends an invalidation that names a database (and an item of it), or a proposal card, once the gate has found that
   * database open and the item or card not hidden by a disabled app module, to the sockets that receive `tenantId`
   * (narrowed to `userId`) that were open when the message arrived and still are, with the spaces they still have.
   * Without such a socket nothing is read, because every process hears every tenant's messages.
   */
  function sendUnlessClosed(
    tenantId: string,
    message: DatabaseInvalidation,
    frame: OutboundFrame,
    userId?: string,
  ): void {
    const recipients = [...wss.clients].filter((client) => isRecipient(client, tenantId, userId));
    if (recipients.length === 0) return;
    closedDatabaseGate.admit(tenantId, message, () => {
      for (const client of recipients) {
        if (isRecipient(client, tenantId, userId)) deliver(client, tenantId, frame);
      }
    });
  }

  async function resolveDocInvalidation(tenantId: string, docId: string) {
    return runInTenant(tenantId, () =>
      withTransaction(pool, async (client) => {
        const doc = await getDocById(client, docId);
        if (!doc) return null;
        const [item] = await getItemsByIds(client, [doc.itemId]);
        if (!item) return null;
        if (!(await isPageOpenToPerson(client, item.id))) return null;
        return {
          type: "invalidate",
          scope: "doc",
          docId,
          itemId: item.id,
          databaseId: item.databaseId,
          lastEditedAt: doc.lastEditedAt,
        } as const;
      }),
    );
  }

  const docInvalidations = createDocInvalidationThrottle(
    resolveDocInvalidation,
    (tenantId, frame) => sendToTenant(tenantId, frame),
    () => logger.error({ stage: "doc_invalidation" }, "Sync server failed to invalidate a document"),
  );

  function closeAll(code: number, reason: string): void {
    for (const client of wss.clients) {
      if (client.readyState === client.OPEN) client.close(code, reason);
    }
  }

  /** Shared by `notification_created` and `notification_read_state`: both send the notification's current state. */
  async function forwardNotification(tenantId: string, userId: string, notificationId: string): Promise<void> {
    const notification = await getNotificationById(pool, notificationId);
    // Deleted, the fetch lost a race, or the notification belongs to a disabled app module: the client converges on
    // its next refetch, so dropping is safe.
    if (!notification) return;
    // Ownership is re-checked against the fetched row: a mismatched payload must never cause cross-user delivery.
    if (notification.userId !== userId) return;
    sendToTenant(tenantId, { type: "notification", notification }, userId);
  }

  const agentEventDeliveryTails = new Map<string, { promise: Promise<void> }>();

  function enqueueAgentEvent(tenantId: string, runId: string, eventId: string): void {
    const entry = { promise: Promise.resolve() };
    const preceding = agentEventDeliveryTails.get(runId)?.promise ?? Promise.resolve();
    entry.promise = preceding
      .then(() => agentRunWatch.forwardEvent(tenantId, runId, eventId))
      .catch((err: unknown) => {
        // Keeps this run's delivery queue usable without delaying other runs or pretending the fault was forwarded.
        logger.error({ err }, "Sync server failed to forward an agent run event");
      })
      .then(() => {
        if (agentEventDeliveryTails.get(runId) === entry) agentEventDeliveryTails.delete(runId);
      });
    agentEventDeliveryTails.set(runId, entry);
  }

  /**
   * Logs a dropped envelope by channel and inner `type`; the type is logged only when it is a catalog literal, so an
   * invalid payload cannot put arbitrary text in the log.
   */
  function dropWithoutTenant(channel: string, raw: unknown): void {
    let type: unknown;
    if (typeof raw === "object" && raw !== null) {
      const inner = (raw as { message?: unknown }).message ?? raw;
      if (typeof inner === "object" && inner !== null) type = (inner as { type?: unknown }).type;
    }
    logger.warn(
      { channel, type: typeof type === "string" && KNOWN_MESSAGE_TYPES.has(type) ? type : undefined },
      "realtime_message_without_tenant",
    );
  }

  const onNotification = (msg: { channel: string; payload?: string }) => {
    if (msg.payload === undefined) return;

    if (msg.channel === MEMBERSHIP_CHANNEL) {
      const signal = parseMembershipSignal(msg.payload);
      if (!signal) {
        // Only the channel is logged: an invalid payload is arbitrary text.
        logger.warn({ channel: msg.channel }, "realtime_membership_payload_invalid");
        return;
      }
      membershipSignalCount += 1;
      refreshSpacesOf(signal.userId).catch((err: unknown) => {
        logger.error({ err }, "Sync server failed to apply a membership signal");
      });
      return;
    }

    if (msg.channel !== AGENT_STREAM_CHANNEL && msg.channel !== REALTIME_CHANNEL) return;

    let rawParsed: unknown;
    try {
      rawParsed = JSON.parse(msg.payload);
    } catch {
      dropWithoutTenant(msg.channel, undefined);
      return;
    }

    if (msg.channel === AGENT_STREAM_CHANNEL) {
      const envelope = parseAgentStreamEnvelope(rawParsed);
      if (!envelope) {
        dropWithoutTenant(msg.channel, rawParsed);
        return;
      }
      agentRunWatch.forwardDelta(envelope.tenantId, envelope.message);
      return;
    }

    const envelope = parseRealtimeEnvelope(rawParsed);
    if (!envelope) {
      dropWithoutTenant(msg.channel, rawParsed);
      return;
    }
    const { tenantId, message: parsed } = envelope;

    const handle = () =>
      runInTenant(tenantId, () => {
        switch (parsed.type) {
          case "session_revoked": {
            const revokedSessionId = parsed.sessionId;
            for (const client of wss.clients) {
              const identity = identityByClient.get(client);
              if (
                identity?.sessionId === revokedSessionId &&
                identity.tenantId === tenantId &&
                client.readyState === client.OPEN
              ) {
                client.close(SESSION_REVOKED_CLOSE_CODE, "session revoked");
              }
            }
            return;
          }
          case "reset": {
            // A device reads everything again after `spaces`; no client sees a frame of the reset itself.
            for (const client of wss.clients) {
              if (isRecipient(client, tenantId)) sendWithBackpressure(client, JSON.stringify({ type: "spaces" }));
            }
            return;
          }
          case "invalidation": {
            if (parsed.scope === "sempThread") {
              sendToTenant(tenantId, { type: "invalidate", scope: "sempThread", threadId: parsed.threadId });
              return;
            }
            if (parsed.scope === "approvalRequest") {
              // Owner-only: a message without an owner is dropped, never widened to the tenant.
              if (parsed.userId === undefined) {
                logger.warn({ type: parsed.type, scope: parsed.scope }, "realtime_approval_request_without_owner");
                return;
              }
              sendToTenant(
                tenantId,
                { type: "invalidate", scope: "approvalRequest", approvalRequestId: parsed.approvalRequestId },
                parsed.userId,
              );
              return;
            }
            if (parsed.scope === "mailThread") {
              sendToTenant(
                tenantId,
                { type: "invalidate", scope: "mailThread", threadId: parsed.threadId },
                parsed.userId,
              );
              return;
            }
            if (parsed.scope === "agentRuns") {
              // Actor-only: a message without a user is dropped, never widened to the tenant.
              if (parsed.userId === undefined) {
                logger.warn({ type: parsed.type, scope: parsed.scope }, "realtime_agent_runs_without_user");
                return;
              }
              sendToTenant(
                tenantId,
                {
                  type: "invalidate",
                  scope: "agentRuns",
                  projectItemId: parsed.projectItemId,
                  agentRunId: parsed.agentRunId,
                },
                parsed.userId,
              );
              return;
            }
            if (parsed.scope === "projectAgent") {
              sendToTenant(tenantId, {
                type: "invalidate",
                scope: "projectAgent",
                projectItemId: parsed.projectItemId,
              });
              return;
            }
            if (parsed.scope === "sempStatus") {
              sendToTenant(tenantId, { type: "invalidate", scope: "sempStatus" });
              return;
            }
            if (parsed.scope === "overview") {
              sendToTenant(tenantId, { type: "invalidate", scope: "overview" });
              return;
            }
            if (parsed.scope === "mcpServers") {
              sendToTenant(tenantId, { type: "invalidate", scope: "mcpServers" });
              return;
            }
            if (parsed.scope === "appModules") {
              sendToTenant(tenantId, { type: "invalidate", scope: "appModules" });
              return;
            }
            if (
              parsed.scope === "notificationPreferences" ||
              parsed.scope === "badgeCounts" ||
              parsed.scope === "account"
            ) {
              sendToTenant(tenantId, { type: "invalidate", scope: parsed.scope }, parsed.userId);
              return;
            }
            if (parsed.scope === "inboxCards") {
              sendUnlessClosed(
                tenantId,
                parsed,
                { type: "invalidate", scope: "inboxCards", op: parsed.op, cardId: parsed.cardId },
                parsed.userId,
              );
              return;
            }
            if (parsed.scope === "relation") {
              sendUnlessClosed(
                tenantId,
                parsed,
                {
                  type: "invalidate",
                  scope: "relation",
                  databaseId: parsed.databaseId,
                  itemId: parsed.itemId,
                  propertyKey: parsed.propertyKey,
                  op: parsed.op,
                },
                parsed.userId,
              );
              return;
            }
            const frame: OutboundFrame =
              parsed.scope === "item"
                ? {
                    type: "invalidate",
                    scope: "item",
                    databaseId: parsed.databaseId,
                    itemId: parsed.itemId,
                    op: parsed.op,
                    updatedAt: parsed.updatedAt,
                  }
                : { type: "invalidate", scope: "schema", databaseId: parsed.databaseId };
            if (parsed.scope === "schema" && parsed.appModuleSwitch === true) {
              // The announcement of an app module switch: it tells a client to drop or load the database, so it is never
              // checked against the closed databases, and it does not wait for a read that may fail.
              sendToTenant(tenantId, frame, parsed.userId);
              return;
            }
            sendUnlessClosed(tenantId, parsed, frame, parsed.userId);
            return;
          }
          case "notification_created": {
            forwardNotification(tenantId, parsed.userId, parsed.notificationId).catch((err: unknown) => {
              logger.error({ err }, "Sync server failed to forward a created notification");
            });
            return;
          }
          case "notification_read_state": {
            for (const notificationId of parsed.notificationIds) {
              forwardNotification(tenantId, parsed.userId, notificationId).catch((err: unknown) => {
                logger.error({ err }, "Sync server failed to forward a notification read-state update");
              });
            }
            return;
          }
          case "agent_run_event": {
            enqueueAgentEvent(tenantId, parsed.agentRunId, parsed.eventId);
            return;
          }
          case "doc_update": {
            docInvalidations.enqueue(tenantId, parsed.docId);
            docSync.fanOutDocUpdate(tenantId, parsed.docId, parsed.updateId).catch((err: unknown) => {
              logger.error({ err }, "Sync server failed to fan out a doc update");
            });
            return;
          }
          default:
            return;
        }
      });
    // A message that follows a membership change is delivered by the spaces that change leaves.
    whenSpacesSettled(handle);
  };
  function detachListenClient(): void {
    if (!listenClientActive) return;
    listenClientActive = false;
    heldMessages.length = 0;
    listenClient.off("notification", onNotification);
    listenClient.off("error", onError);
    listenClient.release(true);
  }

  /**
   * Retries with capped exponential backoff until success or `close()`. On success every socket is closed with 1012, as
   * at the outage start: one that connected during the gap cannot tell what it missed.
   */
  async function reconnectListen(): Promise<void> {
    let delay = LISTEN_RECONNECT_BASE_DELAY_MS;
    while (!closed) {
      try {
        const client = await connectListenClient();
        if (closed) {
          // `close()` ran while this attempt was in flight; the client must not become the active `listenClient`.
          client.release(true);
          return;
        }
        listenClient = client;
        listenClientActive = true;
        listenClient.on("notification", onNotification);
        listenClient.on("error", onError);
        closeAll(SERVICE_RESTART_CLOSE_CODE, "listen connection restored");
        return;
      } catch (err) {
        logger.error({ err }, "Sync server failed to reconnect its LISTEN connection");
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay = Math.min(delay * 2, LISTEN_RECONNECT_MAX_DELAY_MS);
      }
    }
  }

  listenClient.on("notification", onNotification);

  // Losing the LISTEN connection loses NOTIFYs that are never persisted, so every socket is forced to resume. Without
  // this handler a dropped connection would crash the process.
  const onError = (err: unknown) => {
    logger.error({ err }, "Sync server LISTEN connection error");
    detachListenClient();
    agentRunWatch.resetVoice();
    closeAll(SERVICE_RESTART_CLOSE_CODE, "listen connection lost");
    if (!closed) {
      reconnectListen().catch((reconnectErr: unknown) => {
        logger.error({ err: reconnectErr }, "Sync server LISTEN reconnect loop failed unexpectedly");
      });
    }
  };
  listenClient.on("error", onError);

  return {
    async subscribeVoice(input) {
      if (closed || !listenClientActive) throw new Error("Voice run watch unavailable");
      return agentRunWatch.subscribeVoice(input);
    },
    handleUpgrade(req, socket, head) {
      // Node removes its own socket error listener before emitting 'upgrade'; until `ws` takes the socket over, a
      // reset during authentication would otherwise be an uncaught exception.
      socket.once("error", (err: unknown) => {
        logger.warn({ errorName: err instanceof Error ? err.name : typeof err }, "Sync upgrade socket error");
      });
      const closesBefore = tenantCloseCount;
      runAsSystem("realtime:upgrade", async () => {
        const identity = await options.authenticate(req);
        if (!identity) return null;
        // The socket does not exist yet, so a signal that arrives while its spaces are read is applied to it below.
        const signalsBefore = membershipSignalCount;
        const generation = ++spacesGeneration;
        return { identity, generation, signalsBefore, spaces: await readSpaces(identity.userId) };
      })
        .then((authenticated) => {
          if (!authenticated) {
            rejectUpgrade(socket);
            return;
          }
          const { identity, generation, signalsBefore, spaces } = authenticated;
          // `close()` may have run during authentication: its close-frame loop is done, so an attached client would
          // never get a close frame and `wss.close()` would wait forever.
          if (closed) {
            rejectUpgrade(socket);
            return;
          }
          wss.handleUpgrade(req, socket, head, (ws) => {
            attachClient(ws, identity);
            applySpaces(ws, spaces, generation, closesBefore);
            // `closeTenant` ran for this tenant during authentication and never saw this socket.
            if ((lastTenantClose.get(identity.tenantId) ?? 0) > closesBefore) {
              ws.close(SESSION_REVOKED_CLOSE_CODE, "account deactivated");
            }
            if (membershipSignalCount !== signalsBefore) {
              refreshSpacesOf(identity.userId).catch((err: unknown) => {
                logger.error({ err }, "Sync server failed to apply a membership signal");
              });
            }
          });
        })
        .catch((err: unknown) => {
          logger.error({ err }, "Sync upgrade authentication failed");
          rejectUpgrade(socket);
        });
    },
    closeTenant(tenantId) {
      agentRunWatch.closeTenant(tenantId);
      lastTenantClose.set(tenantId, ++tenantCloseCount);
      for (const client of wss.clients) {
        const identity = identityByClient.get(client);
        if (identity?.tenantId === tenantId && client.readyState === client.OPEN) {
          client.close(SESSION_REVOKED_CLOSE_CODE, "account deactivated");
        }
        const spaces = spacesByClient.get(client);
        if (spaces?.has(tenantId)) {
          spacesByClient.set(client, new Map([...spaces].filter(([spaceId]) => spaceId !== tenantId)));
          forgetSpace(client, tenantId);
        }
      }
    },
    async close() {
      closed = true;
      agentRunWatch.close();
      const docInvalidationsClosed = docInvalidations.close();
      const closedDatabaseGateClosed = closedDatabaseGate.close();
      detachListenClient();
      // A delivered 1012 close frame (not `terminate()`) tells each client to reconnect elsewhere. The `noServer` `wss`
      // does not wait on handshakes, so an unresponsive client is dropped by `ws`'s close timeout instead of hanging.
      closeAll(SERVICE_RESTART_CLOSE_CODE, "server shutting down");
      const results = await Promise.allSettled([
        new Promise<void>((resolve, reject) => wss.close((err) => (err ? reject(err) : resolve()))),
        docInvalidationsClosed,
        closedDatabaseGateClosed,
      ]);
      const failures: unknown[] = [];
      for (const result of results) if (result.status === "rejected") failures.push(result.reason);
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "Sync server shutdown failed");
    },
  };
}
