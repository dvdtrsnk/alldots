import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { z } from "zod";
import {
  assertTranscriptsAppModuleOpen,
  ChokePointError,
  MaxBytesExceededError,
  NotFoundError,
  ValidationError,
  EVENTS_MODULE_ID,
  FILES_MODULE_ID,
  getDatabaseByModuleId,
  getItemById,
  ingestUploadedFileWithTransaction,
  recordRecordingIntake,
  withTransaction,
  type BlobStorageWriter,
} from "@alldots/data";
import { openRequestScope } from "./adapter/requestScope.js";
import { uploadFromEndedSpace, writeMovedPage } from "./adapter/movedPages.js";
import { optionalHeader, requireHeader } from "./adapter/requestValidation.js";
import { statusForError, toErrorResponseBody } from "./adapter/errorContract.js";
import { sendJson } from "./adapter/http.js";
import { logger } from "./logger.js";

// Valid ISO 8601 that timestamptz refuses: Postgres has no year 0 and limits the zone offset to 15:59.
const POSTGRES_REJECTED_TIMESTAMP = /^0000-|[+-](?:1[6-9]|2\d):\d{2}$/;

export function createRecordingsRequestListener(
  pool: Pool,
  options: { storage: BlobStorageWriter; maxFileSizeBytes: number },
) {
  async function handle(req: IncomingMessage, res: ServerResponse, spaceId: string | undefined): Promise<void> {
    let streaming = false;
    try {
      const upload = async () => {
        const contentType = requireHeader(req, "Content-Type");
        if (!/^(audio|video)\/[a-z0-9!#$&^_.+-]+(?:\s*;.*)?$/i.test(contentType))
          throw new ValidationError("Invalid content type", { field: "Content-Type" });
        const filename = requireHeader(req, "X-Filename");
        if (Buffer.byteLength(filename, "utf8") > 200)
          throw new ValidationError("Invalid filename", { field: "X-Filename" });
        const rawEventId = optionalHeader(req, "X-Event-Id");
        const eventId = rawEventId === undefined ? null : z.uuid().safeParse(rawEventId);
        if (eventId !== null && !eventId.success) throw new ValidationError("Invalid event", { field: "X-Event-Id" });
        const recordedAt = optionalHeader(req, "X-Recorded-At") ?? null;
        if (
          recordedAt !== null &&
          (!z.iso.datetime({ offset: true }).safeParse(recordedAt).success ||
            POSTGRES_REJECTED_TIMESTAMP.test(recordedAt))
        )
          throw new ValidationError("Invalid recording time", { field: "X-Recorded-At" });
        const length = req.headers["content-length"];
        if (
          typeof length === "string" &&
          Number.isFinite(Number(length)) &&
          Number(length) > options.maxFileSizeBytes
        ) {
          res.shouldKeepAlive = false;
          sendJson(res, 413, { error: { code: "payload_too_large" } });
          return;
        }
        const requested = eventId === null ? null : eventId.data;
        const preflight = await withTransaction(pool, async (client) => {
          // Before the Event is looked up and before a byte of the body is read: a recording starts a transcription, so
          // while the `transcripts` app module is off the upload is refused with 403 `app_module_disabled`. The switch
          // is read again in the transaction that queues the jobs, because this one commits before the body streams.
          await assertTranscriptsAppModuleOpen(client);
          const files = await getDatabaseByModuleId(client, FILES_MODULE_ID);
          const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
          if (!files || !events) throw new Error("Recording catalog is missing");
          const event = requested ? await getItemById(client, events.id, requested) : null;
          if (requested && !event) throw new NotFoundError("Event not found");
          return { filesId: files.id, eventId: event && !event.deletedAt ? event.id : null };
        });
        streaming = true;
        const uploaded = await ingestUploadedFileWithTransaction(
          pool,
          {
            filesDatabaseId: preflight.filesId,
            filename,
            contentType,
            source: req,
            storageKeyPrefix: "files",
            maxBytes: options.maxFileSizeBytes,
            storage: options.storage,
          },
          async (client, result) => {
            // First, in the transaction that stores the item and queues the jobs: a `PATCH /api/app-modules` that
            // disabled the app module while the body streamed is seen here, and one that comes later waits for this
            // transaction (the switch rows are held `FOR SHARE`). A refusal rolls the item and the bytes back.
            await assertTranscriptsAppModuleOpen(client);
            return recordRecordingIntake(client, {
              fileItemId: result.item.id,
              eventId: preflight.eventId,
              recordedAt,
            });
          },
        );
        sendJson(res, uploaded.result.created ? 201 : 200, {
          fileItemId: uploaded.result.item.id,
          created: uploaded.result.created,
          ...uploaded.value,
        });
      };
      try {
        const { run } = await openRequestScope(pool, req, spaceId, "write");
        await run(upload);
      } catch (error) {
        // The Event is looked up before the body is read, so a refusal for it left the bytes to send again.
        const eventId = z.uuid().safeParse(req.headers["x-event-id"]);
        if (req.readableDidRead) throw error;
        if (req.headers["x-event-id"] === undefined) {
          await uploadFromEndedSpace(pool, { req, res, spaceId }, error, upload);
          return;
        }
        if (!eventId.success) throw error;
        await writeMovedPage(
          pool,
          { req, res, spaceId, itemId: eventId.data.toLowerCase() },
          error,
          async () => "",
          (_userId, work) => work(upload),
        );
      }
    } catch (error) {
      if (!streaming) res.shouldKeepAlive = false;
      if (error instanceof MaxBytesExceededError) {
        req.resume();
        sendJson(res, 413, { error: { code: "payload_too_large" } });
        return;
      }
      if (error instanceof ChokePointError) {
        sendJson(res, statusForError(error), toErrorResponseBody(error));
        return;
      }
      logger.error({ errorName: error instanceof Error ? error.name : "unknown" }, "Recording upload failed");
      sendJson(res, 500, { error: { code: "internal_error" } });
    }
  }
  return function listener(req: IncomingMessage, res: ServerResponse, spaceId?: string): void {
    handle(req, res, spaceId).catch((error: unknown) => {
      logger.error({ errorName: error instanceof Error ? error.name : "unknown" }, "Recording listener failed");
      if (res.headersSent) res.end();
      else sendJson(res, 500, { error: { code: "internal_error" } });
    });
  };
}
