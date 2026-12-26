import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { currentTenantScope } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import type { ItemRow } from "../types.js";
import {
  findIdempotentResponse,
  hashIdempotentRequest,
  readIdempotencyKeyHeader,
  runIdempotent,
  type IdempotentResponse,
} from "./idempotentResponsesStore.js";

/** What identifies one idempotent call: its key, its user, its route template and what was asked. */
export interface IdempotentCall {
  /** `undefined` runs the write as an ordinary one. */
  key: string | undefined;
  userId: string | undefined;
  /** The route template or operation name, never a resolved path. */
  route: string;
  /** The resolved path parameters and the body; a repeat with the same key and another request is a 400. */
  request: unknown;
}

/** How a write's result is stored and read back from a stored response. */
export interface IdempotentCodec<T> {
  store(result: T): IdempotentResponse;
  replay(response: IdempotentResponse): T;
}

/** The `Idempotency-Key` header of a route context, read as `readIdempotencyKeyHeader` does. */
export function idempotencyKeyOf(ctx: {
  req?: { headers: Record<string, string | string[] | undefined> };
}): string | undefined {
  return readIdempotencyKeyHeader(ctx.req?.headers);
}

/**
 * Runs `write` in one transaction. With a key it runs through `runIdempotent` on the same client, so the write and its
 * stored response commit together: a repeat with the same key and request answers the first result and writes
 * nothing, the same key with another request is a 400. The first call answers through `codec.replay` too, so both
 * answer the same.
 */
export async function withIdempotentTransaction<T>(
  pool: Pool,
  call: IdempotentCall,
  codec: IdempotentCodec<T>,
  write: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const { key, userId } = call;
  if (key === undefined) return withTransaction(pool, write);
  if (userId === undefined) throw new Error(`An idempotent ${call.route} needs the authenticated user`);
  const response = await withTransaction(pool, (client) =>
    runIdempotent(
      client,
      {
        tenantScope: currentTenantScope(),
        userId,
        key,
        route: call.route,
        requestHash: hashIdempotentRequest(call.request),
      },
      async () => codec.store(await write(client)),
    ),
  );
  return codec.replay(response);
}

/**
 * The stored answer of the call, `null` when there is none. For an operation of several transactions, which reads it
 * before its first one changes anything and ends with `withIdempotentTransaction`.
 */
export async function findIdempotentAnswer<T>(
  pool: Pool,
  call: IdempotentCall,
  codec: IdempotentCodec<T>,
): Promise<T | null> {
  const { key, userId, route } = call;
  if (key === undefined) return null;
  if (userId === undefined) throw new Error(`An idempotent ${route} needs the authenticated user`);
  const stored = await withTransaction(pool, (client) =>
    findIdempotentResponse(client, { userId, key, route, requestHash: hashIdempotentRequest(call.request) }),
  );
  return stored === null ? null : codec.replay(stored);
}

/** An item as a write answers it, read back from a stored response. */
export const storedItemSchema = z.object({
  id: z.string(),
  databaseId: z.string(),
  properties: z.record(z.string(), z.unknown()),
  computed: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string(),
  deletedAt: z.string().nullable(),
  version: z.string(),
  createdBy: z.string().nullable(),
  lastEditedBy: z.string().nullable(),
  fromInbox: z.boolean().optional(),
  sharedRecord: z
    .object({ userId: z.string(), displayName: z.string().nullable(), mine: z.boolean(), canRemove: z.boolean() })
    .nullable()
    .optional(),
});

const storedItemResultSchema = z.object({ item: storedItemSchema });

/** The codec of a write whose result is one item, answered with `200`. */
export const itemCodec: IdempotentCodec<ItemRow> = {
  store: (item) => ({ status: 200, body: { item } }),
  replay: ({ body }) => storedItemResultSchema.parse(body).item,
};

/** The codec of a write that answers `{ status, item }`. */
export const itemResultCodec: IdempotentCodec<{ status: number; item: ItemRow }> = {
  store: ({ status, item }) => ({ status, body: { item } }),
  replay: ({ status, body }) => ({ status, item: storedItemResultSchema.parse(body).item }),
};

/** The codec of a write whose result is a JSON object `schema` describes. */
export function schemaCodec<S extends z.ZodType<object>>(schema: S, status = 200): IdempotentCodec<z.infer<S>> {
  return {
    store: (result) => ({ status, body: result }),
    replay: ({ body }) => schema.parse(body),
  };
}
