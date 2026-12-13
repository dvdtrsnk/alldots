import type { Pool, PoolClient } from "pg";
import { listAppModuleHiddenItemIds, listClosedAppModuleDatabaseIds, withTransaction } from "@alldots/data";
import { runInTenant } from "@alldots/shared";
import type { RealtimeMessage } from "./pgNotifyPublisher.js";
import { logger } from "./logger.js";

/**
 * The invalidations the gate decides: those that name a database, and an item of it unless they are about its schema,
 * and the `inboxCards` ones, which name a proposal card (an item of the open Processing proposals database) and no
 * database.
 */
export type DatabaseInvalidation = Extract<
  RealtimeMessage,
  { type: "invalidation"; scope: "item" | "relation" | "schema" | "inboxCards" }
>;

export interface ClosedDatabaseGate {
  /**
   * Calls `send` once the tenant's closed databases have been read and `message` names none of them and no item that a
   * disabled app module hides, in the order the messages of a tenant arrived. A withheld message, and one whose check
   * failed, never calls it.
   */
  admit(tenantId: string, message: DatabaseInvalidation, send: () => void): void;
  /** Drops what is still waiting and resolves once the checks already running have finished. */
  close(): Promise<void>;
}

interface TenantQueue {
  pending: Array<{ message: DatabaseInvalidation; send: () => void }>;
}

/** The item an invalidation names, in lower case: the card of an `inboxCards` one; a `schema` invalidation names none. */
function itemOf(message: DatabaseInvalidation): string | undefined {
  switch (message.scope) {
    case "schema":
      return undefined;
    case "inboxCards":
      return message.cardId.toLowerCase();
    default:
      return message.itemId.toLowerCase();
  }
}

/** The databases an invalidation names, which an `inboxCards` one does not. */
function databaseIdsOf(message: DatabaseInvalidation): string[] {
  switch (message.scope) {
    case "inboxCards":
      return [];
    case "relation":
      return [message.databaseId, message.counterpartDatabaseId];
    default:
      return [message.databaseId];
  }
}

/**
 * A message is withheld when the database it names is closed; a relation invalidation names both ends of its edge and
 * is withheld when either is. An `item` or `relation` invalidation also names an item, and is withheld when a disabled
 * app module hides that item although its own database is open (`listAppModuleHiddenItemIds`): a Pages subpage under a
 * hidden host, a satellite such as the system project of a closed database or a Files item only it links to, and what
 * hangs under a satellite. An `inboxCards` invalidation names only its card, which is hidden when it targets a closed
 * database or is a recording card or the card of a transcript while Transcripts is off. A schema invalidation announced
 * by an app module switch never reaches the gate, because it tells the client to drop or load the database (see
 * `syncServer.ts`).
 */
async function decide(client: PoolClient, messages: readonly DatabaseInvalidation[]): Promise<boolean[]> {
  const closed = await listClosedAppModuleDatabaseIds(client, { lock: "" });
  const namesClosedDatabase = (message: DatabaseInvalidation): boolean =>
    databaseIdsOf(message).some((databaseId) => closed.has(databaseId));
  // Every way an item is hidden starts at a closed database, so no item is looked up while there is none.
  const itemIds =
    closed.size === 0
      ? []
      : messages.filter((message) => !namesClosedDatabase(message)).flatMap((message) => itemOf(message) ?? []);
  const hidden = await listAppModuleHiddenItemIds(client, itemIds, { lock: "" });
  return messages.map((message) => {
    const itemId = itemOf(message);
    return namesClosedDatabase(message) || (itemId !== undefined && hidden.has(itemId));
  });
}

/**
 * Reads the closed databases of a tenant, and the hidden items among those its messages name, in its scope and from the
 * database, never from a cache, before a message that names a database is sent. Messages that arrive while a read is
 * running wait for it and are decided together by the next read, which starts after they arrived. A failed read drops
 * its messages: a client heals by refetching, and a frame about a database or an item that may be closed must not be
 * sent.
 */
export function createClosedDatabaseGate(pool: Pool): ClosedDatabaseGate {
  const queues = new Map<string, TenantQueue>();
  const running = new Set<Promise<void>>();
  let closed = false;

  async function drain(tenantId: string, queue: TenantQueue): Promise<void> {
    try {
      while (queue.pending.length > 0 && !closed) {
        const batch = queue.pending.splice(0);
        let withheld: boolean[];
        try {
          withheld = await runInTenant(tenantId, () =>
            withTransaction(pool, (client) =>
              decide(
                client,
                batch.map(({ message }) => message),
              ),
            ),
          );
        } catch (err) {
          logger.error({ err }, "Sync server failed to check an invalidation against the closed databases");
          continue;
        }
        if (closed) return;
        batch.forEach(({ send }, index) => {
          if (!withheld[index]) send();
        });
      }
    } finally {
      queues.delete(tenantId);
    }
  }

  return {
    admit(tenantId, message, send) {
      if (closed) return;
      let queue = queues.get(tenantId);
      if (queue) {
        queue.pending.push({ message, send });
        return;
      }
      queue = { pending: [{ message, send }] };
      queues.set(tenantId, queue);
      const drained: Promise<void> = drain(tenantId, queue)
        .catch((err: unknown) => {
          logger.error({ err }, "Sync server failed to send an invalidation after its closed database check");
        })
        .finally(() => running.delete(drained));
      running.add(drained);
    },
    async close() {
      closed = true;
      await Promise.all(running);
    },
  };
}
