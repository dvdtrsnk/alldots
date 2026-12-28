import type { Pool } from "pg";
import { withheldInvalidations, withTransaction } from "@alldots/data";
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
              withheldInvalidations(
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
