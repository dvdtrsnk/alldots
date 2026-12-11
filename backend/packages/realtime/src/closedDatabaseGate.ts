import type { Pool, PoolClient } from "pg";
import { listClosedAppModuleDatabaseIds, listRelationCounterpartDatabaseIds, withTransaction } from "@alldots/data";
import { runInTenant } from "@alldots/shared";
import type { RealtimeMessage } from "./pgNotifyPublisher.js";
import { logger } from "./logger.js";

/** The invalidations that name a database and so tell a client that something in it changed. */
export type DatabaseInvalidation = Extract<
  RealtimeMessage,
  { type: "invalidation"; scope: "item" | "relation" | "schema" }
>;

export interface ClosedDatabaseGate {
  /**
   * Calls `send` once the tenant's closed databases have been read and `message` names none of them, in the order the
   * messages of a tenant arrived. A withheld message, and one whose check failed, never calls it.
   */
  admit(tenantId: string, message: DatabaseInvalidation, send: () => void): void;
  /** Drops what is still waiting and resolves once the checks already running have finished. */
  close(): Promise<void>;
}

interface TenantQueue {
  pending: Array<{ message: DatabaseInvalidation; send: () => void }>;
}

/**
 * A relation invalidation names one end of an edge; the other end is the target of its property, or, when it names no
 * property, a database with a one-way relation into it. It is withheld when either end is closed. A schema
 * invalidation announced by an app module switch is delivered even for a closed database: it tells the client to drop
 * the database.
 */
async function decide(client: PoolClient, messages: readonly DatabaseInvalidation[]): Promise<boolean[]> {
  const closed = await listClosedAppModuleDatabaseIds(client, { lock: "" });
  if (closed.size === 0) return messages.map(() => false);
  const counterpartClosed = new Map<string, boolean>();
  const withheld: boolean[] = [];
  for (const message of messages) {
    if (message.scope === "schema") {
      withheld.push(message.appModuleSwitch !== true && closed.has(message.databaseId));
    } else if (closed.has(message.databaseId)) {
      withheld.push(true);
    } else if (message.scope === "item") {
      withheld.push(false);
    } else {
      const key = JSON.stringify([message.databaseId, message.propertyKey]);
      let reachesClosed = counterpartClosed.get(key);
      if (reachesClosed === undefined) {
        const counterparts = await listRelationCounterpartDatabaseIds(client, message.databaseId, message.propertyKey);
        reachesClosed = counterparts.some((databaseId) => closed.has(databaseId));
        counterpartClosed.set(key, reachesClosed);
      }
      withheld.push(reachesClosed);
    }
  }
  return withheld;
}

/**
 * Reads the closed databases of a tenant, in its scope and from the database, never from a cache, before a message
 * that names a database is sent. Messages that arrive while a read is running wait for it and are decided together by the next
 * read, which starts after they arrived. A failed read drops its messages: a client heals by refetching, and a frame
 * about a database that may be closed must not be sent.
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
