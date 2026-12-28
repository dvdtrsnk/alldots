import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import {
  describeModuleToolFailure,
  ChokePointError,
  MaxBytesExceededError,
  ValidationError,
  ingestUploadedBlob,
} from "@alldots/data";
import type { BlobStorageWriter } from "@alldots/data";
import { openRequestScope } from "./adapter/requestScope.js";
import { runFromEndedSpace } from "./adapter/movedPages.js";
import { requireHeader } from "./adapter/requestValidation.js";
import { statusForError, toErrorResponseBody } from "./adapter/errorContract.js";
import { sendJson } from "./adapter/http.js";
import { logger } from "./logger.js";

export interface BlobUploadRequestListenerOptions {
  storage: BlobStorageWriter;
  maxFileSizeBytes: number;
}

const MEDIA_TYPE =
  /^[!#$%&'*+.^_`|~0-9a-z-]+\/[!#$%&'*+.^_`|~0-9a-z-]+(?:\s*;\s*[!#$%&'*+.^_`|~0-9a-z-]+\s*=\s*(?:[!#$%&'*+.^_`|~0-9a-z-]+|"(?:[^"\\\r\n]|\\[^\r\n])*"))*\s*$/i;

/** Validates the complete header. */
function requireMediaType(contentType: string): string {
  const mediaType = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (!MEDIA_TYPE.test(contentType.trim())) {
    throw new ValidationError("'Content-Type' must be a media type", { field: "Content-Type" });
  }
  return mediaType;
}

/**
 * A bespoke listener so the body is streamed, not buffered; no Files item is created. The size cap
 * is enforced from `Content-Length` first and always by the streaming counter. `Content-Type` must
 * be well-formed but does not decide the stored mime type, which comes from the first bytes. A type
 * outside the allowed list answers 415 after the written bytes are removed again, so a rejected
 * request leaves nothing in storage.
 */
export function createBlobUploadRequestListener(pool: Pool, options: BlobUploadRequestListenerOptions) {
  async function handleRequest(req: IncomingMessage, res: ServerResponse, spaceId: string | undefined): Promise<void> {
    try {
      const upload = async () => {
        const contentLengthHeader = req.headers["content-length"];
        if (typeof contentLengthHeader === "string") {
          const contentLength = Number(contentLengthHeader);
          if (Number.isFinite(contentLength) && contentLength > options.maxFileSizeBytes) {
            req.resume();
            sendJson(res, 413, { error: { code: "payload_too_large" } });
            return;
          }
        }

        const mimeType = requireMediaType(requireHeader(req, "Content-Type"));
        const { blob, created } = await ingestUploadedBlob(pool, {
          mimeType,
          source: req,
          maxBytes: options.maxFileSizeBytes,
          storage: options.storage,
        });

        sendJson(res, created ? 201 : 200, {
          blobId: blob.id,
          byteSize: Number(blob.byteSize),
          mimeType: blob.mimeType,
        });
      };
      let scope: Awaited<ReturnType<typeof openRequestScope>>;
      try {
        scope = await openRequestScope(pool, req, spaceId, "write");
      } catch (error) {
        await runFromEndedSpace(pool, { req, res, spaceId }, error, upload);
        return;
      }
      await scope.run(upload);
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
