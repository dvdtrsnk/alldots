import { parentPort, workerData } from "node:worker_threads";
import mammoth from "mammoth";
import { PDFParse } from "pdf-parse";
import type { ExtractionRequest } from "./attachmentTextExtraction.js";

function isExtractionRequest(value: unknown): value is ExtractionRequest {
  return (
    typeof value === "object" &&
    value !== null &&
    "format" in value &&
    (value.format === "pdf" || value.format === "docx") &&
    "bytes" in value &&
    value.bytes instanceof Uint8Array
  );
}

async function extract({ format, bytes }: ExtractionRequest): Promise<string> {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (format === "docx") return (await mammoth.extractRawText({ buffer: data })).value;
  const parser = new PDFParse({ data });
  try {
    return (await parser.getText()).text;
  } finally {
    await parser.destroy();
  }
}

const request: unknown = workerData;
if (!isExtractionRequest(request)) throw new TypeError("The extraction worker was started without a request");
parentPort?.postMessage(await extract(request));
