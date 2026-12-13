/** The longest `message` of a revise, in UTF-16 code units: it becomes one entry of the card's stored history. */
export const MAX_REVISE_MESSAGE_LENGTH = 2000;

const UNPAIRED_SURROGATE = /\p{Surrogate}/u;

function isUnstorable(text: string): boolean {
  return text.includes("\u0000") || UNPAIRED_SURROGATE.test(text);
}

/**
 * Whether a JSON value holds U+0000 or an unpaired surrogate in any string or key; Postgres cannot store either in
 * jsonb (22P05, 22P02). With the `u` flag a valid surrogate pair is one character, so only an unpaired one matches.
 * Iterative, so deep nesting cannot exhaust the stack.
 */
export function containsUnstorableText(root: unknown): boolean {
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === "string") {
      if (isUnstorable(value)) return true;
    } else if (Array.isArray(value)) {
      for (const entry of value as unknown[]) pending.push(entry);
    } else if (typeof value === "object" && value !== null) {
      for (const [key, entry] of Object.entries(value)) {
        if (isUnstorable(key)) return true;
        pending.push(entry);
      }
    }
  }
  return false;
}
