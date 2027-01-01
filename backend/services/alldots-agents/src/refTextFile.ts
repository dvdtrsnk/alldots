/**
 * Text files the Files upload stores as `application/octet-stream`, which the prompt reads by their name's extension.
 */
const TEXT_EXTENSIONS = new Set(
  (
    "txt md markdown csv tsv json jsonl log yaml yml toml ini conf xml html htm css scss js jsx mjs cjs ts tsx " +
    "py rb go rs java kt kts swift c h cc cpp hpp cs php sh bash zsh sql"
  ).split(" "),
);

export function isTextFileUpload(mimeType: string, fileName: string): boolean {
  if (mimeType.toLowerCase().split(";")[0]?.trim() !== "application/octet-stream") return false;
  const dot = fileName.lastIndexOf(".");
  return dot !== -1 && TEXT_EXTENSIONS.has(fileName.slice(dot + 1).toLowerCase());
}

/** `null` for bytes that are not UTF-8 text. */
export function decodeTextFile(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}
