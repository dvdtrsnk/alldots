import sanitizeHtml from "sanitize-html";

/** In UTF-16 code units. */
export const MAIL_PREVIEW_MAX_LENGTH = 200;

const BREAK_TAG = /<br\b[^<>]*>/gi;

/** A run of adjacent block-level tags; `[^<>]*` keeps the scan linear on hostile markup. */
const BLOCK_TAG_RUN =
  /(?:<\/?(?:p|div|hr|li|ul|ol|dl|dt|dd|h[1-6]|tr|td|th|table|section|article|header|footer|blockquote|pre)\b[^<>]*>)+/gi;

/** The three entities sanitize-html writes into text. */
const TEXT_ENTITIES: Readonly<Record<string, string>> = { "&amp;": "&", "&lt;": "<", "&gt;": ">" };

/**
 * Every tag and attribute is stripped. A line break stands for each `<br>` and each run of block tags, so the text
 * on either side is never one word; the text is not HTML-escaped and has no leading or trailing whitespace.
 */
export function htmlToPlainText(html: string): string {
  const broken = html.replace(BREAK_TAG, "\n").replace(BLOCK_TAG_RUN, "\n");
  // One pass, so `&amp;lt;` becomes `&lt;` and not `<`.
  return sanitizeHtml(broken, { allowedTags: [], allowedAttributes: {} })
    .replace(/&(?:amp|lt|gt);/g, (entity) => TEXT_ENTITIES[entity] ?? entity)
    .trim();
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/** Collapses whitespace and truncates without splitting a surrogate pair. */
export function buildMailPreview(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAIL_PREVIEW_MAX_LENGTH) return collapsed;
  let end = MAIL_PREVIEW_MAX_LENGTH;
  if (isHighSurrogate(collapsed.charCodeAt(end - 1))) end -= 1;
  return collapsed.slice(0, end);
}

/** The text part, else the converted HTML part. */
export function buildMailPreviewFromBody(
  bodyText: string | null | undefined,
  bodyHtml: string | null | undefined,
): string {
  return buildMailPreview(bodyText ?? (bodyHtml ? htmlToPlainText(bodyHtml) : ""));
}
