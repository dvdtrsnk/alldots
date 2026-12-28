import {
  IncomingMessage,
  ServerResponse,
  type IncomingHttpHeaders,
  type OutgoingHttpHeader,
  type OutgoingHttpHeaders,
} from "node:http";
import { Socket } from "node:net";
import { ValidationError } from "@alldots/data";
import { requireJsonObjectBody } from "./adapter/requestValidation.js";
import type { RouteDefinition } from "./adapter/routeTable.js";
import { PERSONAL_TENANT } from "./syncConnectHandler.js";

export const MAX_BATCH_ENTRIES = 60;

export interface BatchReadLimits {
  /** The bodies of one answer together; an entry whose body would pass it does not fit. */
  maxBytes: number;
  /** No entry is started once the batch has run this long. */
  maxMillis: number;
}

const LIMITS: BatchReadLimits = { maxBytes: 8 * 1024 * 1024, maxMillis: 15_000 };

const SPACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The reading routes a batch may name; nothing else is run. */
const BATCHED_QUERIES = /^\/api\/databases\/[^/]+\/(query|facets)$/;
const BATCHED_READS: ReadonlySet<string> = new Set([
  "/api/habits",
  "/api/calendar/timeline",
  "/api/calendar/agenda",
  "/api/calendar/reminders",
  "/api/search",
  "/api/transcripts",
  "/api/approval-requests",
  "/api/approval-requests/count",
]);

/** What describes the outer request's own body and conditions, and so none of an entry. */
const OUTER_HEADERS: ReadonlySet<string> = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "content-type",
  "expect",
  "if-match",
  "if-none-match",
  "idempotency-key",
  "transfer-encoding",
  "upgrade",
]);

export interface BatchEntry {
  tenant: string;
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

export interface BatchAnswer {
  /** `0` for an entry that did not fit and has to be asked again. */
  status: number;
  etag: string | null;
  body: unknown;
}

const DID_NOT_FIT: BatchAnswer = { status: 0, etag: null, body: null };
const NOT_SERVED: BatchAnswer = { status: 404, etag: null, body: { error: { code: "not_found" } } };

export type Dispatch = (req: IncomingMessage, res: ServerResponse) => void;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEntry(value: unknown, index: number): BatchEntry {
  const field = `entries[${index}]`;
  if (isRecord(value)) {
    const { tenant, method, path, body } = value;
    if (
      typeof tenant === "string" &&
      (tenant === PERSONAL_TENANT || SPACE_ID.test(tenant)) &&
      typeof method === "string" &&
      typeof path === "string" &&
      (body === undefined || isRecord(body))
    ) {
      return { tenant, method, path, ...(body === undefined ? {} : { body }) };
    }
  }
  throw new ValidationError("An entry needs a tenant, a method, a path and at most an object body", { field });
}

function parseEntries(body: unknown): BatchEntry[] {
  const { entries } = requireJsonObjectBody(body);
  if (!Array.isArray(entries) || entries.length > MAX_BATCH_ENTRIES) {
    throw new ValidationError(`'entries' must be a list of at most ${MAX_BATCH_ENTRIES}`, { field: "entries" });
  }
  return entries.map(parseEntry);
}

/** Whether a batch runs the request; `pathname` is its personal form. */
export function isBatchedRead(method: string, pathname: string): boolean {
  return method === "GET" ? BATCHED_READS.has(pathname) : method === "POST" && BATCHED_QUERIES.test(pathname);
}

/** The request target of an entry in its tenant, or `null` for a request the list does not name. */
function targetOf(entry: BatchEntry): string | null {
  const url = entry.path.startsWith("/api/") ? URL.parse(entry.path, "http://localhost") : null;
  if (url === null || !isBatchedRead(entry.method, url.pathname)) return null;
  const prefix = entry.tenant === PERSONAL_TENANT ? "" : `/api/spaces/${entry.tenant}`;
  return `${prefix}${url.pathname}${url.search}`;
}

/** The request the entry's own client would have sent, with the outer request's session and origin. */
function entryRequest(outer: IncomingMessage, entry: BatchEntry, target: string): IncomingMessage {
  // A socket of its own, never connected: a request that is destroyed once read takes its socket with it.
  const request = new IncomingMessage(new Socket());
  request.method = entry.method;
  request.url = target;
  const headers: IncomingHttpHeaders = Object.fromEntries(
    Object.entries(outer.headers).filter(([name]) => !OUTER_HEADERS.has(name)),
  );
  const payload = entry.method === "POST" ? JSON.stringify(entry.body ?? {}) : null;
  if (payload !== null) {
    headers["content-type"] = "application/json";
    headers["content-length"] = String(Buffer.byteLength(payload));
    request.push(payload);
  }
  request.push(null);
  request.headers = headers;
  return request;
}

/** A response a route writes to as to any other, kept instead of sent. */
class KeptResponse extends ServerResponse {
  readonly ended: Promise<string>;
  private settle!: (body: string) => void;

  constructor(request: IncomingMessage) {
    super(request);
    this.ended = new Promise((resolve) => (this.settle = resolve));
  }

  // Kept as headers of their own, which `writeHead` of an unsent response would not leave readable.
  override writeHead(
    status: number,
    second?: string | OutgoingHttpHeaders | OutgoingHttpHeader[],
    third?: OutgoingHttpHeaders | OutgoingHttpHeader[],
  ): this {
    this.statusCode = status;
    const headers = typeof second === "object" ? second : third;
    for (const [name, value] of Object.entries(headers ?? {})) {
      if (value !== undefined) this.setHeader(name, value);
    }
    return this;
  }

  override end(body?: unknown): this {
    this.settle(typeof body === "string" ? body : "");
    return this;
  }
}

/**
 * Runs the entries one after the other through `dispatch`, so each is authenticated, checked and answered as a request
 * of its own and at most one of them reads at a time. A batch whose caller hung up stops.
 */
export async function runBatch(
  dispatch: Dispatch,
  outer: IncomingMessage,
  entries: readonly BatchEntry[],
  limits: BatchReadLimits = LIMITS,
): Promise<BatchAnswer[]> {
  const deadline = Date.now() + limits.maxMillis;
  const answers: BatchAnswer[] = [];
  let room = limits.maxBytes;
  for (const entry of entries) {
    const target = targetOf(entry);
    if (target === null) {
      answers.push(NOT_SERVED);
      continue;
    }
    if (outer.socket.destroyed || Date.now() >= deadline) {
      answers.push(DID_NOT_FIT);
      continue;
    }
    const request = entryRequest(outer, entry, target);
    const response = new KeptResponse(request);
    dispatch(request, response);
    const body = await response.ended;
    const bytes = Buffer.byteLength(body);
    if (bytes > room) {
      answers.push(DID_NOT_FIT);
      continue;
    }
    room -= bytes;
    const etag = response.getHeader("etag");
    answers.push({
      status: response.statusCode,
      etag: typeof etag === "string" ? etag : null,
      body: body === "" ? null : (JSON.parse(body) as unknown),
    });
  }
  return answers;
}

/**
 * `POST /api/batch-read`: many reads in one request. The route itself enters no tenant; each entry goes through the
 * dispatcher in the form of its tenant.
 */
export function createBatchReadRoutes(dispatch: Dispatch): RouteDefinition[] {
  return [
    {
      method: "POST",
      path: "/api/batch-read",
      crossTenant: true,
      handler: async (ctx) => ({
        status: 200,
        body: { entries: await runBatch(dispatch, ctx.req, parseEntries(ctx.body)) },
      }),
    },
  ];
}
