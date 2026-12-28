import type { Pool } from "pg";
import { z } from "zod";
import type { CustomRouteResult, RouteBody, RouteHeaders, RouteParams, RouteUser } from "../customRoute.js";
import {
  idempotencyKeyOf,
  storedItemSchema,
  withIdempotentTransaction,
  type IdempotentCodec,
} from "../idempotency/idempotentTransaction.js";
import { withTransaction } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import type { ItemRow } from "../types.js";
import { endEventSeries, splitEventSeries, type SplitEventSeriesResult } from "./eventSeriesFuture.js";

const endBodySchema = z.object({ from: z.string() }).strict();

const splitBodySchema = z.object({ from: z.string(), to: z.string().optional() }).strict();

function parseBody<T>(schema: z.ZodType<T>, body: unknown, shape: string): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const field = issue?.code === "unrecognized_keys" ? issue.keys[0] : issue?.path[0];
  throw new ValidationError(`The body must be ${shape}, each value a string`, {
    field: typeof field === "string" ? field : "body",
  });
}

/**
 * `POST /api/events/series/:seriesId/end` with `{ from }`: deletes the series' occurrences from `from` on and answers
 * 200 `{ ended: true }`, also when an earlier call already did. See `endEventSeries` for the transaction and errors.
 */
export function createEndEventSeriesRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteBody & RouteUser): Promise<CustomRouteResult<{ ended: true }>> => {
    const body = parseBody(endBodySchema, ctx.body, "{ from }");
    await withTransaction(pool, (client) =>
      endEventSeries(client, { seriesId: ctx.params.seriesId ?? "", from: body.from, userId: ctx.identity.user.id }),
    );
    return { status: 200, body: { ended: true } };
  };
}

/** A split's result: `created` answers `201`, else `200`. */
const splitCodec: IdempotentCodec<SplitEventSeriesResult> = {
  store: (result) => ({ status: result.created ? 201 : 200, body: result }),
  replay: ({ body }) => z.object({ item: storedItemSchema, created: z.boolean() }).parse(body),
};

/**
 * `POST /api/events/series/:seriesId/split` with `{ from, to? }`: 201 with the new series' item envelope, or 200 with
 * the series' own when nothing is split off. See `splitEventSeries` for the transaction and errors.
 */
export function createSplitEventSeriesRouteHandler(pool: Pool) {
  return async (
    ctx: RouteParams & RouteBody & RouteUser & Partial<RouteHeaders>,
  ): Promise<{ status: number; item: ItemRow }> => {
    const body = parseBody(splitBodySchema, ctx.body, "{ from, to? }");
    const call = {
      key: idempotencyKeyOf(ctx),
      userId: ctx.identity.user.id,
      route: "POST /api/events/series/:seriesId/split",
      request: { seriesId: ctx.params.seriesId, body },
    };
    const { item, created } = await withIdempotentTransaction(pool, call, splitCodec, (client) =>
      splitEventSeries(client, {
        seriesId: ctx.params.seriesId ?? "",
        from: body.from,
        ...(body.to === undefined ? {} : { to: body.to }),
        userId: ctx.identity.user.id,
      }),
    );
    return { status: created ? 201 : 200, item };
  };
}
