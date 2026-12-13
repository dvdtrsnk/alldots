import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

const DOCX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** A DOCX is a zip whose XML expands by orders of magnitude, so parsing runs in a worker with its own heap. */
const EXTRACTION_MAX_HEAP_MB = 1024;
const EXTRACTION_TIMEOUT_MS = 30_000;

export interface ExtractionRequest {
  format: "pdf" | "docx";
  bytes: Uint8Array;
}

export class AttachmentTextExtractionTimeoutError extends Error {
  constructor() {
    super(`Attachment text extraction exceeded ${EXTRACTION_TIMEOUT_MS} ms`);
    this.name = "AttachmentTextExtractionTimeoutError";
  }
}

// Compiled to `.js` next to this file; run from source (tests) it is the `.ts` sibling.
const workerUrl = new URL(
  `./attachmentTextExtractionWorker${extname(fileURLToPath(import.meta.url))}`,
  import.meta.url,
);

async function extractInWorker(request: ExtractionRequest): Promise<string> {
  const worker = new Worker(workerUrl, {
    workerData: request,
    resourceLimits: { maxOldGenerationSizeMb: EXTRACTION_MAX_HEAP_MB },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new AttachmentTextExtractionTimeoutError()), EXTRACTION_TIMEOUT_MS);
      worker.once("message", (text: unknown) => {
        if (typeof text === "string") resolve(text);
        else reject(new TypeError("The extraction worker returned something other than text"));
      });
      worker.once("error", reject);
      worker.once("exit", (code) => reject(new Error(`The extraction worker exited with code ${code}`)));
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

/**
 * Extracts PDF/DOCX text for the search index at ingest. Pure JS libraries rather than
 * poppler's `pdftotext`, so no OS-level binary must be installed. Throws on a parse failure or when the
 * heap or time limit is hit; the caller decides whether that may fail the ingest.
 */
export async function extractAttachmentText(contentType: string, bytes: Buffer): Promise<string | null> {
  if (contentType === "application/pdf") return extractInWorker({ format: "pdf", bytes });
  if (contentType === DOCX_CONTENT_TYPE) return extractInWorker({ format: "docx", bytes });
  return null;
}

/** Lets callers skip buffering an attachment whose type cannot be extracted. */
export function isTextExtractableContentType(contentType: string): boolean {
  return contentType === "application/pdf" || contentType === DOCX_CONTENT_TYPE;
}
