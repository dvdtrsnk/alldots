import { searchMentions, ValidationError } from "@alldots/data";
import type { Pool } from "pg";
import type { RouteDefinition } from "./adapter/routeTable.js";

/** In Unicode code points. */
const MAX_QUERY = 100;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 30;

/** `GET /api/mentions`: what an `@` in a chat message can name. */
export function createMentionRoutes(pool: Pool): RouteDefinition[] {
  return [
    {
      method: "GET",
      path: "/api/mentions",
      handler: async (ctx) => {
        const query = new URL(ctx.req.url ?? "/", "http://localhost").searchParams;
        const q = (query.get("q") ?? "").trim();
        if (q.includes("\u0000") || Array.from(q).length > MAX_QUERY) {
          throw new ValidationError(`'q' must be at most ${MAX_QUERY} characters without a NUL character`, {
            field: "q",
          });
        }
        const rawLimit = query.get("limit");
        if (rawLimit !== null && (!/^[1-9]\d*$/.test(rawLimit) || Number(rawLimit) > MAX_LIMIT)) {
          throw new ValidationError(`'limit' must be an integer between 1 and ${MAX_LIMIT}`, { field: "limit" });
        }
        const limit = rawLimit === null ? DEFAULT_LIMIT : Number(rawLimit);
        return { status: 200, body: { results: await searchMentions(pool, { q, limit }) } };
      },
    },
  ];
}
