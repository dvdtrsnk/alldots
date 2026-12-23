import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { CALENDAR_FEED_PATH_PREFIX, hashToken, NotFoundError, serveSpaceCalendarFeed } from "@alldots/data";
import { errorName } from "@alldots/shared";
import { NO_STORE, sendJson } from "./adapter/http.js";
import { createClientIpThrottle, type ClientIpThrottle } from "./clientIpThrottle.js";
import { logger } from "./logger.js";

/** A generated token is 32 random bytes in base64url. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** The shape of a token wherever it stands in a path, any of its characters percent-encoded. A UUID is shorter. */
const TOKEN_SHAPE = /(?:[A-Za-z0-9_-]|%[0-9A-Fa-f]{2}){43,}/g;

export interface CalendarFeedRequestListenerOptions {
  /** Defaults to one fresh limiter per listener. */
  clientIpThrottle?: ClientIpThrottle;
}

export function isCalendarFeedPath(pathname: string): boolean {
  return pathname.startsWith(CALENDAR_FEED_PATH_PREFIX);
}

/**
 * The path as a log may hold it. The token of a feed's path, a member's credential, is replaced: all that follows the
 * feed prefix, and in any other path, such as another spelling of a feed's, every part that has the shape of a token.
 */
export function loggablePath(pathname: string): string {
  return isCalendarFeedPath(pathname)
    ? `${CALENDAR_FEED_PATH_PREFIX}[token]`
    : pathname.replace(TOKEN_SHAPE, "[token]");
}

function sendNotFound(res: ServerResponse): void {
  sendJson(res, 404, { error: { code: "not_found" } });
}

/**
 * `GET /api/calendar/feeds/:token`, unauthenticated by design: the token in the path is the credential of a member's
 * link to a space's calendar, compared by its hash. A token that is no link's, a malformed one, a link whose member's
 * account is not `active` and one whose member is no longer an active member of the space answer the same 404. Every
 * well-formed token counts under `calendarFeed` per hash of the token before anything is read; over the limit it
 * answers 429 with `Retry-After`.
 */
export function createCalendarFeedRequestListener(pool: Pool, options: CalendarFeedRequestListenerOptions = {}) {
  const throttle = options.clientIpThrottle ?? createClientIpThrottle();

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    const token = pathname.slice(CALENDAR_FEED_PATH_PREFIX.length);
    if (req.method !== "GET" || !TOKEN_PATTERN.test(token)) {
      sendNotFound(res);
      return;
    }
    const tokenHash = hashToken(token);
    const acquisition = throttle.tryAcquire("calendarFeed", tokenHash);
    if (!acquisition.granted) {
      sendJson(res, 429, { error: { code: "rate_limited" } }, { "Retry-After": String(acquisition.retryAfterSeconds) });
      return;
    }
    let calendar: string | null;
    try {
      calendar = await serveSpaceCalendarFeed(pool, token, new Date());
    } catch (err) {
      if (!(err instanceof NotFoundError)) throw err;
      calendar = null;
    }
    if (calendar === null) {
      sendNotFound(res);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": NO_STORE });
    res.end(calendar);
  }

  return function handleRequestSafely(req: IncomingMessage, res: ServerResponse): void {
    handleRequest(req, res).catch((err: unknown) => {
      logger.error({ errorName: errorName(err) }, "Unhandled error in the calendar feed listener");
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, 500, { error: { code: "internal_error" } });
    });
  };
}
