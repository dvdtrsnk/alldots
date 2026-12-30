import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { z } from "zod";
import {
  ChokePointError,
  describeModuleToolFailure,
  MaxBytesExceededError,
  ValidationError,
  withTransaction,
  getDatabaseByModuleId,
  FILES_MODULE_ID,
  attachUploadedFileWithClient,
  ingestUploadedFileWithTransaction,
  resolveUploadAttachTarget,
  type BlobStorageWriter,
} from "@alldots/data";
import { runFromEndedSpace, writeMovedPage } from "./adapter/movedPages.js";
import { openRequestScope } from "./adapter/requestScope.js";
import { optionalHeader, requireHeader } from "./adapter/requestValidation.js";
import { toShownItemEnvelope } from "./adapter/shownItems.js";
import { statusForError, toErrorResponseBody } from "./adapter/errorContract.js";
import { sendJson } from "./adapter/http.js";
import { logger } from "./logger.js";

/** An over-long `X-Filename` is refused at the edge with a 400; the storage key's name is bounded separately by `safeStorageFilename`. */
const MAX_FILENAME_BYTES = 200;

/**
 * A header carries only Latin-1, so a client with another name percent-encodes it as UTF-8 and says so with
 * `X-Filename-Encoding: percent`.
 */
function readFilename(req: IncomingMessage): string {
  const header = requireHeader(req, "X-Filename");
  if (optionalHeader(req, "X-Filename-Encoding") !== "percent") return header;
  try {
    const name = decodeURIComponent(header);
    if (/\p{Cc}/u.test(name)) {
      throw new ValidationError("'X-Filename' holds a control character", { field: "X-Filename" });
    }
    return name;
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    throw new ValidationError("'X-Filename' is not valid percent-encoded UTF-8", { field: "X-Filename" });
  }
}

/**
 * Both or neither. One without the other names the missing header; a non-UUID target names
 * `X-Attach-To-Item`. Read before the body.
 */
function readAttachHeaders(req: IncomingMessage): { targetItemId: string; relationKey: string } | null {
  const targetItemId = optionalHeader(req, "X-Attach-To-Item");
  const relationKey = optionalHeader(req, "X-Attach-Relation");
  if (targetItemId === undefined && relationKey === undefined) return null;
  if (targetItemId === undefined) {
    throw new ValidationError("'X-Attach-To-Item' is required with 'X-Attach-Relation'", { field: "X-Attach-To-Item" });
  }
  if (relationKey === undefined) {
    throw new ValidationError("'X-Attach-Relation' is required with 'X-Attach-To-Item'", {
      field: "X-Attach-Relation",
    });
  }
  if (!z.uuid().safeParse(targetItemId).success) {
    throw new ValidationError("'X-Attach-To-Item' must be an item id", { field: "X-Attach-To-Item" });
  }
  return { targetItemId, relationKey };
}

export interface FilesRequestListenerOptions {
  storage: BlobStorageWriter;
  maxFileSizeBytes: number;
}

/**
 * A bespoke listener because the body is streamed (`Content-Type` + `X-Filename` headers), while
 * `createAdapterRequestListener` buffers it as JSON.
 *
 * A form that delays filing until Save can instead upload with `POST /api/blobs` and create the
 * Files item through the generic item-create operation with `file: { blobId }`; cancelling creates
 * no item and unreferenced blobs are collected after their grace period.
 *
 * The size cap is enforced from `Content-Length` when present (before a byte is read) and always by
 * the ingest's streaming counter, so a missing or dishonest header can only under-enforce the first
 * check.
 *
 * The optional `X-Attach-To-Item` and `X-Attach-Relation` headers link the file to an item: the
 * target is resolved before the body is read and linked in the ingest transaction, so file and edge
 * commit together.
 */
export function createFilesRequestListener(pool: Pool, options: FilesRequestListenerOptions) {
  async function handleRequest(req: IncomingMessage, res: ServerResponse, spaceId: string | undefined): Promise<void> {
    try {
      const upload = async (actingUserId: string) => {
        const contentLengthHeader = req.headers["content-length"];
        if (typeof contentLengthHeader === "string") {
          const contentLength = Number(contentLengthHeader);
          if (Number.isFinite(contentLength) && contentLength > options.maxFileSizeBytes) {
            req.resume();
            sendJson(res, 413, { error: { code: "payload_too_large" } });
            return;
          }
        }

        const contentType = requireHeader(req, "Content-Type");
        const filename = readFilename(req);
        if (Buffer.byteLength(filename, "utf8") > MAX_FILENAME_BYTES) {
          throw new ValidationError(`'X-Filename' must be at most ${MAX_FILENAME_BYTES} bytes`, {
            field: "X-Filename",
          });
        }

        const attach = readAttachHeaders(req);

        // Read-only, before any byte is read: an unknown, trashed or foreign target answers the
        // same 404 and an invalid relation key 400, with nothing stored.
        const { filesDatabaseId, target } = await withTransaction(pool, async (client) => {
          const filesDatabase = await getDatabaseByModuleId(client, FILES_MODULE_ID);
          if (!filesDatabase) throw new Error("The 'files' system database is missing");
          return {
            filesDatabaseId: filesDatabase.id,
            target:
              attach && (await resolveUploadAttachTarget(client, { filesDatabaseId: filesDatabase.id, ...attach })),
          };
        });

        // In the ingest transaction, so a failure rolls the new file back and its streamed bytes
        // are deleted; an identical upload reuses its Files item and only gains the edge.
        const { result } = await ingestUploadedFileWithTransaction(
          pool,
          {
            filesDatabaseId,
            filename,
            contentType,
            source: req,
            storageKeyPrefix: "files",
            maxBytes: options.maxFileSizeBytes,
            storage: options.storage,
          },
          async (client, file) => {
            if (target) {
              await attachUploadedFileWithClient(client, target, file.item.id, file.blob.id, {
                writer: { writerKind: "user" },
                actingUserId,
              });
            }
          },
        );

        sendJson(res, result.created ? 201 : 200, await toShownItemEnvelope(pool, result.item));
      };
      try {
        const { identity, run } = await openRequestScope(pool, req, spaceId, "write");
        await run(() => upload(identity.user.id));
      } catch (error) {
        // The target is resolved before the body is read, so a refusal for it left the bytes to send again.
        // Read without its checks, which would replace a refusal that came before the upload read the headers.
        const attachId = z.uuid().safeParse(req.headers["x-attach-to-item"]);
        if (req.readableDidRead) throw error;
        if (req.headers["x-attach-to-item"] === undefined) {
          await runFromEndedSpace(pool, { req, res, spaceId }, error, (session) => upload(session.user.id));
          return;
        }
        if (!attachId.success) throw error;
        await writeMovedPage(
          pool,
          { req, res, spaceId, itemId: attachId.data.toLowerCase() },
          error,
          async () => "",
          (userId, work) => work(() => upload(userId)),
        );
      }
    } catch (err) {
      if (err instanceof MaxBytesExceededError) {
        req.resume();
        sendJson(res, 413, { error: { code: "payload_too_large" } });
        return;
      }
      if (err instanceof ChokePointError) {
        sendJson(res, statusForError(err), toErrorResponseBody(err));
        return;
      }
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      logger.error(
        { ...describeModuleToolFailure(err), method: req.method, path: pathname },
        "Unexpected error handling request",
      );
      sendJson(res, 500, { error: { code: "internal_error" } });
    }
  }

  // `http.createServer` discards an async listener's return value, so an escaping rejection would
  // crash the process.
  return function handleRequestSafely(req: IncomingMessage, res: ServerResponse, spaceId?: string): void {
    handleRequest(req, res, spaceId).catch((err: unknown) => {
      logger.error(describeModuleToolFailure(err), "Unhandled error in the request listener");
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, 500, { error: { code: "internal_error" } });
    });
  };
}
