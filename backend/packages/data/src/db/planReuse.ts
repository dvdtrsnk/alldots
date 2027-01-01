import { createHash } from "node:crypto";

/**
 * From this length on a statement is prepared under a name. The visibility conditions make a statement that reads a few
 * rows by id take tens of milliseconds to plan and a few to run; a named one is planned a few times per connection, and
 * then Postgres keeps one plan for it. A short statement plans in under a millisecond and is not worth the memory.
 */
export const MIN_PREPARED_LENGTH = 1_500;

/** A connection keeps the plans of its named statements until it closes, so the statements it can name are bounded. */
export const MAX_PREPARED_PER_CONNECTION = 100;

/**
 * One statement that selects or begins with a CTE, which may also write; a text of several statements cannot be
 * prepared.
 */
function isPreparable(text: string): boolean {
  return text.length >= MIN_PREPARED_LENGTH && /^\s*(?:SELECT|WITH)\b/i.test(text) && !text.includes(";");
}

/** The names one connection gave its statements. */
export class PreparedStatementNames {
  private readonly names = new Set<string>();

  /** The name to send `text` under, or `undefined` for a statement to send without one. */
  nameOf(text: string): string | undefined {
    if (!isPreparable(text)) return undefined;
    const name = createHash("sha256").update(text).digest("base64url");
    if (!this.names.has(name)) {
      if (this.names.size >= MAX_PREPARED_PER_CONNECTION) return undefined;
      this.names.add(name);
    }
    return name;
  }
}
