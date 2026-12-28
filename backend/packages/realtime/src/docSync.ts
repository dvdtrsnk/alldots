import type { Pool, PoolClient } from "pg";
import type { WebSocket } from "ws";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync.js";
import { runInSpace, runInTenant, type SpaceMember } from "@alldots/shared";
import {
  getDocById,
  getDocUpdateById,
  getItemsByIdsIncludingDeleted,
  isPageOpenToPerson,
  loadYDoc,
  loadYDocWithClient,
  locateMovedDocument,
  mutateYDocWithClient,
  ForbiddenError,
  NotFoundError,
  withTransaction,
  type CreatedBy,
  type MovedItemUser,
} from "@alldots/data";
import { buildBinaryFrame, readClientUpdateId, type OutboundFrame } from "./protocolV1.js";
import { sendWithBackpressure } from "./backpressure.js";
import { logger } from "./logger.js";

/**
 * Updates accepted over the binary channel are attributed to this fixed value, never to anything the client claims; the
 * authenticated origin is the socket's verified identity. Agent and system doc writes go through `createDocStore`'s
 * `origin` parameter instead.
 */
const DOC_SYNC_CREATED_BY: CreatedBy = "user";

/**
 * Per-socket cap on accepted SyncStep2/Update frames, so one socket cannot monopolize the pool with `mutateYDoc`
 * transactions. Extra frames are dropped; the client's Yjs state is untouched, so a later update carries their content.
 */
const MAX_UPDATES_PER_WINDOW = 50;
const RATE_LIMIT_WINDOW_MS = 1000;

/** Bounds one connection's fan-out membership; deliberately low, not a usage expectation. */
const MAX_OPEN_DOCS_PER_CONNECTION = 32;

/**
 * Per-process registry of `doc:open`/`doc:close` subscriptions plus the y-protocols/sync handshake and update
 * persistence. Holds no `Y.Doc` cache: every operation reconstructs from `doc_snapshots`/`doc_updates`, so Postgres is
 * the only source of truth and correctness never depends on which API process a socket landed on.
 */
export interface DocSyncRegistry {
  /**
   * Without `member`, `tenantId` is the socket's personal tenant. With one, it is a space the member holds an active
   * membership in. `null` is a space the user is no member of: the open is dropped like an unknown document.
   */
  handleOpen(
    ws: WebSocket,
    tenantId: string,
    docId: string,
    member?: SpaceMember | null,
    user?: MovedItemUser,
  ): Promise<void>;
  handleClose(ws: WebSocket, docId: string): void;
  handleSocketClosed(ws: WebSocket): void;
  /**
   * Closes the socket's documents of one space, as when its user's membership ends, and tells `user` where a page whose
   * item left the space is now.
   */
  closeSpaceDocs(ws: WebSocket, spaceId: string, user: MovedItemUser | undefined): Promise<void>;
  /**
   * `tenantId` is the socket's personal tenant and `actingUserId` its verified user; the document writes of the frame
   * are attributed to it. A document the socket opened in a space is used as the member `memberOf` names, or not at
   * all when it names none.
   */
  handleBinaryFrame(
    ws: WebSocket,
    tenantId: string,
    docId: string,
    payload: Buffer,
    actingUserId?: string,
    memberOf?: (spaceId: string) => SpaceMember | null,
  ): Promise<void>;
  fanOutDocUpdate(tenantId: string, docId: string, updateId: string): Promise<void>;
}

/** Where a socket's user uses a document, and as whom. */
type DocScope =
  { kind: "personal"; tenantId: string; userId?: string } | { kind: "space"; tenantId: string; member: SpaceMember };

/** Subscriptions are keyed by tenant as well as document, so one tenant's reference never reaches another's sockets. */
function subscriptionKey(tenantId: string, docId: string): string {
  return `${tenantId}:${docId}`;
}

function sendFrame(ws: WebSocket, docId: string, payload: Uint8Array): void {
  sendWithBackpressure(ws, buildBinaryFrame(docId, payload));
}

function runInDocScope<T>(scope: DocScope, fn: () => T): T {
  return scope.kind === "space"
    ? runInSpace(scope.tenantId, scope.member, fn)
    : runInTenant(scope.tenantId, fn, scope.userId);
}

/** A space's membership re-read found the member gone, or its transaction found the document gone. */
function isGoneInSpace(scope: DocScope, err: unknown): boolean {
  return scope.kind === "space" && err instanceof NotFoundError;
}

/**
 * Whether a socket may use the document: it exists, so does its item (a trashed item's page stays openable, because it
 * is restorable), and the person is not refused the page because an app module is off. That is the check of the page
 * operations (`isPageOpenToPerson`): the item's database is not closed (one an app module owns, or an inline database
 * under an item it hides), the item is not a satellite of a disabled app module, and a subpage's root host is neither. Every use of a document asks, not only `doc:open`, because the app
 * module can be switched off while a socket has the document open. The closed databases are read from the database in
 * the caller's tenant scope, never from a cache.
 *
 * The check holds the app module's switch rows `FOR SHARE` until the caller's transaction ends where an app module can
 * close the page (a host in a database an app module owns, an inline database, or Projects, Files, Inbox or Pages), so
 * a `PATCH` that disables the app module waits for whatever the caller does after the check. It locks nothing for a
 * page that no app module can close: typing in such a page never waits for a `PATCH`.
 */
async function isDocAccessible(client: PoolClient, docId: string): Promise<boolean> {
  const doc = await getDocById(client, docId);
  if (!doc) return false;
  const [item] = await getItemsByIdsIncludingDeleted(client, [doc.itemId]);
  if (!item) return false;
  return isPageOpenToPerson(client, item.id);
}

/**
 * Runs `use` in one transaction with the check of `isDocAccessible`, which holds the switch, and returns what it
 * returned, or `null` without running it when the document is closed. Whatever reads or writes the document's content
 * goes through it, so a `PATCH` that closes the database cannot commit between the check and the read or write that it
 * allowed. `run` enters the tenant, in a space as the member.
 */
async function withAccessibleDoc<T>(
  pool: Pool,
  run: <R>(fn: () => R) => R,
  docId: string,
  use: (client: PoolClient) => Promise<T>,
): Promise<{ value: T } | null> {
  return run(() =>
    withTransaction(pool, async (client) => {
      if (!(await isDocAccessible(client, docId))) return null;
      return { value: await use(client) };
    }),
  );
}

export function createDocSyncRegistry(pool: Pool): DocSyncRegistry {
  const subscribersByDoc = new Map<string, Set<WebSocket>>();
  // The tenant of each document the socket has subscribed to, and `null` for one whose open is still being checked.
  const openDocsByClient = new WeakMap<WebSocket, Map<string, string | null>>();
  // The space of each document in a space whose open is still being checked. `closeSpaceDocs` removes the entries of a
  // space the socket lost, so an open that finishes afterwards does not subscribe.
  const openingSpaceDocsByClient = new WeakMap<WebSocket, Map<string, string>>();
  const updateRateByClient = new WeakMap<WebSocket, { count: number; windowStart: number }>();

  function isRateLimited(ws: WebSocket): boolean {
    const now = Date.now();
    const state = updateRateByClient.get(ws);
    if (!state || now - state.windowStart >= RATE_LIMIT_WINDOW_MS) {
      updateRateByClient.set(ws, { count: 1, windowStart: now });
      return false;
    }
    state.count += 1;
    if (state.count === MAX_UPDATES_PER_WINDOW + 1) {
      logger.warn("Sync server dropped a doc update: socket exceeded the per-second rate limit");
    }
    return state.count > MAX_UPDATES_PER_WINDOW;
  }

  function subscribe(ws: WebSocket, tenantId: string, docId: string): void {
    const key = subscriptionKey(tenantId, docId);
    let subscribers = subscribersByDoc.get(key);
    if (!subscribers) {
      subscribers = new Set();
      subscribersByDoc.set(key, subscribers);
    }
    subscribers.add(ws);

    let openDocs = openDocsByClient.get(ws);
    if (!openDocs) {
      openDocs = new Map();
      openDocsByClient.set(ws, openDocs);
    }
    openDocs.set(docId, tenantId);
  }

  function unsubscribe(ws: WebSocket, docId: string): void {
    const openDocs = openDocsByClient.get(ws);
    const tenantId = openDocs?.get(docId);
    if (tenantId !== undefined && tenantId !== null) {
      const key = subscriptionKey(tenantId, docId);
      const subscribers = subscribersByDoc.get(key);
      if (subscribers) {
        subscribers.delete(ws);
        if (subscribers.size === 0) subscribersByDoc.delete(key);
      }
    }
    openDocs?.delete(docId);
    openingSpaceDocsByClient.get(ws)?.delete(docId);
  }

  /** The tenant of a document the socket has subscribed to, not merely reserved. */
  function subscribedTenant(ws: WebSocket, docId: string): string | undefined {
    return openDocsByClient.get(ws)?.get(docId) ?? undefined;
  }

  /**
   * Reserves `docId` against the cap synchronously: concurrent `doc:open` frames would otherwise all read the same
   * stale count after `getDocById`. Returns `false` when the cap is hit; the caller must undo a fresh reservation if
   * the doc does not exist. A reservation authorizes nothing; `handleBinaryFrame` accepts frames only after
   * `subscribe`.
   */
  function reserveOpenSlot(ws: WebSocket, docId: string): boolean {
    let openDocs = openDocsByClient.get(ws);
    if (openDocs?.has(docId)) return true;
    if ((openDocs?.size ?? 0) >= MAX_OPEN_DOCS_PER_CONNECTION) return false;
    if (!openDocs) {
      openDocs = new Map();
      openDocsByClient.set(ws, openDocs);
    }
    openDocs.set(docId, null);
    return true;
  }

  /** `withAccessibleDoc` in the socket's scope; a space member who is gone finds the document closed. */
  async function readWhileAccessible<T>(
    scope: DocScope,
    docId: string,
    use: (client: PoolClient) => Promise<T>,
  ): Promise<{ value: T } | null> {
    try {
      return await withAccessibleDoc(pool, (fn) => runInDocScope(scope, fn), docId, use);
    } catch (err) {
      if (isGoneInSpace(scope, err)) return null;
      throw err;
    }
  }

  /** Tells a socket that asks for a page whose item left the tenant where it is now. */
  async function tellMoved(
    ws: WebSocket,
    user: MovedItemUser | undefined,
    tenantId: string,
    docId: string,
  ): Promise<void> {
    if (user === undefined) return;
    const spaceId = tenantId === user.personalTenantId ? null : tenantId;
    const moved = await locateMovedDocument(pool, user, spaceId, docId);
    if (!moved) return;
    const frame: OutboundFrame = { type: "doc:moved", docId, ...moved, ...(spaceId === null ? {} : { spaceId }) };
    sendWithBackpressure(ws, JSON.stringify(frame));
  }

  return {
    async handleOpen(ws, tenantId, docId, member, user) {
      // Enforced before any `await`; see `reserveOpenSlot`.
      if (!reserveOpenSlot(ws, docId)) {
        logger.warn("Sync server rejected doc:open: socket exceeded the per-connection subscription limit");
        return;
      }

      // An unknown docId, another tenant's (invisible under RLS), a space the user is no member of and one that an app
      // module that is off closes are dropped alike. The socket ends up without the document, also when it already had
      // it open: a re-sent `doc:open` of a document that has closed since ends that subscription.
      if (member === null) {
        unsubscribe(ws, docId);
        await tellMoved(ws, user, tenantId, docId);
        return;
      }
      const scope: DocScope =
        member === undefined ? { kind: "personal", tenantId } : { kind: "space", tenantId, member };
      if (scope.kind === "space") {
        let opening = openingSpaceDocsByClient.get(ws);
        if (!opening) {
          opening = new Map();
          openingSpaceDocsByClient.set(ws, opening);
        }
        opening.set(docId, scope.tenantId);
      }
      let accessible: boolean;
      try {
        accessible = await runInDocScope(scope, () =>
          withTransaction(pool, (client) => isDocAccessible(client, docId)),
        );
      } catch (err) {
        if (!isGoneInSpace(scope, err)) throw err;
        accessible = false;
      }
      if (!accessible) {
        unsubscribe(ws, docId);
        await tellMoved(ws, user, tenantId, docId);
        return;
      }

      // The socket may have closed during the query, after its `handleSocketClosed` found nothing to clean up;
      // subscribing now would leak it in `subscribersByDoc`. No `await` follows before `subscribe`.
      if (ws.readyState !== ws.OPEN) {
        openDocsByClient.get(ws)?.delete(docId);
        return;
      }

      // The socket lost the space while the check ran: its reservation is released without a subscription.
      if (scope.kind === "space" && openingSpaceDocsByClient.get(ws)?.get(docId) !== scope.tenantId) {
        const openDocs = openDocsByClient.get(ws);
        if (openDocs?.get(docId) === null) openDocs.delete(docId);
        return;
      }

      subscribe(ws, scope.tenantId, docId);

      // As y-websocket's reference server: send our SyncStep1 immediately on open, so a client with offline edits
      // replies with a SyncStep2 carrying only what the server is missing.
      let ydoc: Y.Doc;
      try {
        ydoc = await runInDocScope(scope, () => loadYDoc(pool, docId));
      } catch (err) {
        if (!isGoneInSpace(scope, err)) throw err;
        unsubscribe(ws, docId);
        return;
      }
      if (subscribedTenant(ws, docId) !== scope.tenantId) return;
      const encoder = encoding.createEncoder();
      syncProtocol.writeSyncStep1(encoder, ydoc);
      sendFrame(ws, docId, encoding.toUint8Array(encoder));
    },

    handleClose(ws, docId) {
      unsubscribe(ws, docId);
    },

    handleSocketClosed(ws) {
      const openDocs = openDocsByClient.get(ws);
      if (!openDocs) return;
      // `unsubscribe` drops emptied `subscribersByDoc` entries; copy the ids first because it mutates the map.
      for (const docId of [...openDocs.keys()]) {
        unsubscribe(ws, docId);
      }
      openDocsByClient.delete(ws);
    },

    async closeSpaceDocs(ws, spaceId, user) {
      for (const [docId, tenantId] of [...(openingSpaceDocsByClient.get(ws) ?? [])]) {
        if (tenantId === spaceId) openingSpaceDocsByClient.get(ws)?.delete(docId);
      }
      const closed = [...(openDocsByClient.get(ws) ?? [])].filter(([, tenantId]) => tenantId === spaceId);
      for (const [docId] of closed) unsubscribe(ws, docId);
      for (const [docId] of closed) await tellMoved(ws, user, spaceId, docId);
    },

    async handleBinaryFrame(ws, tenantId, docId, payload, actingUserId, memberOf) {
      // Binary frames are accepted only for a document the socket has subscribed to, not merely reserved: a
      // reservation is taken before the tenant-scoped `getDocById` resolves, so a frame sent meanwhile could target a
      // doc the socket's user cannot see. The dropped frame's content reaches the server through the client's reply to
      // the later SyncStep1.
      const subscribed = subscribedTenant(ws, docId);
      if (subscribed === undefined) return;
      let scope: DocScope;
      if (subscribed === tenantId) {
        scope = { kind: "personal", tenantId, userId: actingUserId };
      } else {
        const member = memberOf?.(subscribed);
        if (member === undefined) return;
        if (member === null) {
          unsubscribe(ws, docId);
          const user = actingUserId === undefined ? undefined : { userId: actingUserId, personalTenantId: tenantId };
          await tellMoved(ws, user, subscribed, docId);
          return;
        }
        scope = { kind: "space", tenantId: subscribed, member };
      }

      let decoder: decoding.Decoder;
      let messageType: number;
      try {
        decoder = decoding.createDecoder(payload);
        messageType = decoding.readVarUint(decoder);
      } catch {
        return;
      }

      switch (messageType) {
        case syncProtocol.messageYjsSyncStep1: {
          let clientStateVector: Uint8Array;
          try {
            clientStateVector = decoding.readVarUint8Array(decoder);
          } catch {
            return;
          }
          // A document that closed since this socket opened it is not read: the socket loses the subscription, as for
          // an unknown document. The check and the read of the content are one transaction that holds the switch.
          // Compaction only merges content forward, so any client state vector yields a correct diff against the full
          // doc.
          const answer = await readWhileAccessible(scope, docId, async (client) => {
            const ydoc = await loadYDocWithClient(client, docId);
            const encoder = encoding.createEncoder();
            syncProtocol.writeSyncStep2(encoder, ydoc, clientStateVector);
            return encoding.toUint8Array(encoder);
          });
          if (!answer) {
            unsubscribe(ws, docId);
            const user = actingUserId === undefined ? undefined : { userId: actingUserId, personalTenantId: tenantId };
            await tellMoved(ws, user, subscribed, docId);
            return;
          }
          sendFrame(ws, docId, answer.value);
          return;
        }
        case syncProtocol.messageYjsSyncStep2:
        case syncProtocol.messageYjsUpdate: {
          // A viewer reads the page and writes nothing: the update is refused without a write or a fan-out, and the
          // socket keeps receiving the other members' updates.
          if (scope.kind === "space" && scope.member.role === "viewer") return;
          if (isRateLimited(ws)) return;
          let update: Uint8Array;
          try {
            update = decoding.readVarUint8Array(decoder);
          } catch {
            return;
          }
          // Absent or invalid means stored but never acknowledged.
          const clientUpdateId = readClientUpdateId(decoder);
          // `mutateYDocWithClient` persists the diff as a `doc_updates` row before the after-commit NOTIFY that
          // `fanOutDocUpdate` reacts to. A known or no-op update writes no row and no NOTIFY, so duplicates are
          // idempotent. The update is a write the person requested, so it is refused, unacknowledged, when its
          // database is closed, and a write that passed the check holds the app module's switch until it commits.
          let written: { value: unknown } | null;
          try {
            written = await readWhileAccessible(scope, docId, (client) =>
              mutateYDocWithClient(client, docId, DOC_SYNC_CREATED_BY, (ydoc) => {
                Y.applyUpdate(ydoc, update, DOC_SYNC_CREATED_BY);
              }),
            );
          } catch (err) {
            // Unacknowledged, as a viewer's: the member's role changed to viewer since the socket last read it, or the
            // page belongs to a copy of a health record.
            if (
              scope.kind === "space" &&
              err instanceof ForbiddenError &&
              (err.code === "space_read_only" || err.code === "health_record_locked")
            )
              return;
            throw err;
          }
          if (!written) {
            unsubscribe(ws, docId);
            const user = actingUserId === undefined ? undefined : { userId: actingUserId, personalTenantId: tenantId };
            await tellMoved(ws, user, subscribed, docId);
            return;
          }
          // Reached only after the transaction committed; a replay that added nothing is durable too, so it is
          // acknowledged.
          if (clientUpdateId !== null) {
            const ack: OutboundFrame = {
              type: "doc:ack",
              docId,
              clientUpdateId,
              ...(scope.kind === "space" ? { spaceId: scope.tenantId } : {}),
            };
            sendWithBackpressure(ws, JSON.stringify(ack));
          }
          return;
        }
        default:
          // Outside the y-protocols/sync catalog (e.g. awareness on the wrong channel): dropped.
          return;
      }
    },

    async fanOutDocUpdate(tenantId, docId, updateId) {
      const subscribers = subscribersByDoc.get(subscriptionKey(tenantId, docId));
      if (!subscribers || subscribers.size === 0) return;

      // The bytes are the page's content. A document that closed since its subscribers opened it is sent to none of
      // them, and they lose the subscription. The check and the read of the bytes are one transaction that holds the
      // switch.
      const read = await withAccessibleDoc(
        pool,
        (fn) => runInTenant(tenantId, fn),
        docId,
        async (client) => {
          const updateBytes = await getDocUpdateById(client, docId, updateId);
          const encoder = encoding.createEncoder();
          if (updateBytes) {
            syncProtocol.writeUpdate(encoder, updateBytes);
          } else {
            // A concurrent compaction already merged and deleted the row. `doc_snapshots` still holds its content, so
            // send a full resync instead; applying it is a no-op for a subscriber that already had it.
            const ydoc = await loadYDocWithClient(client, docId);
            syncProtocol.writeSyncStep2(encoder, ydoc);
          }
          return buildBinaryFrame(docId, encoding.toUint8Array(encoder));
        },
      );
      if (!read) {
        for (const client of [...subscribers]) unsubscribe(client, docId);
        return;
      }

      for (const client of subscribers) {
        sendWithBackpressure(client, read.value);
      }
    },
  };
}
