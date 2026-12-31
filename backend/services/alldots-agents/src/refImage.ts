import sharp from "sharp";
import type { AgentImage } from "@alldots/agent-runtime";

export const MAX_IMAGE_INPUT_BYTES = 16 * 1024 * 1024;
export const MAX_IMAGE_INPUT_PIXELS = 32_000_000;
export const MAX_IMAGE_SIDE = 1600;
export const MAX_IMAGE_OUTPUT_BYTES = 256 * 1024;

/** Tried in order until the encoded image fits the output cap; a detailed photo does not fit at the first step. */
const ENCODINGS = [
  { side: MAX_IMAGE_SIDE, quality: 75 },
  { side: MAX_IMAGE_SIDE, quality: 55 },
  { side: 1200, quality: 55 },
  { side: 900, quality: 50 },
  { side: 640, quality: 40 },
];

function supportedSignature(bytes: Buffer): boolean {
  return (
    bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
    (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") ||
    ["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString("ascii"))
  );
}

/** Decode one authorized image; failures leave no persistent derivative. */
export async function decodeRefImage(input: Buffer, signal?: AbortSignal): Promise<AgentImage | null> {
  try {
    if (input.length > MAX_IMAGE_INPUT_BYTES || signal?.aborted) return null;
    if (!supportedSignature(input) || signal?.aborted) return null;
    for (const { side, quality } of ENCODINGS) {
      const output = await sharp(input, { failOn: "warning", limitInputPixels: MAX_IMAGE_INPUT_PIXELS, pages: 1 })
        .rotate()
        .resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality })
        .timeout({ seconds: 5 })
        .toBuffer();
      if (signal?.aborted) return null;
      if (output.length <= MAX_IMAGE_OUTPUT_BYTES)
        return { type: "image", data: output.toString("base64"), mimeType: "image/jpeg" };
    }
    return null;
  } catch {
    return null;
  }
}
