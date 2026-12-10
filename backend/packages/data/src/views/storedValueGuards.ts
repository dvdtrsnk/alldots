/**
 * Property values are not type-checked on write, so a `number` or `date` property can hold any JSON value. A cast of
 * the stored text must never fail the query: each guard below yields NULL for a value that does not read as its type.
 * `CASE` (unlike `AND`) guarantees the cast is not evaluated for such a value.
 *
 * The patterns are also applied in TypeScript to cursor values, so a stored value the SQL reads as NULL is encoded as
 * `null` and never as text the cursor check would refuse. The numeric pattern bounds its digit counts (255 is
 * Postgres's repetition limit) so every match is a number `::numeric` can hold: a cursor value is a plan-time constant,
 * and Postgres folds `numeric_in` of a constant inside a `CASE` branch before the condition is evaluated.
 */
const NUMERIC_TEXT_PATTERN = "^\\s*[-+]?(\\d{1,255}(\\.\\d{0,255})?|\\.\\d{1,255})([eE][-+]?\\d{1,4})?\\s*$";
const TIMESTAMP_TEXT_PATTERN = "^\\d{4}-\\d{2}-\\d{2}([T ][\\d:.+\\-Z]*)?$";

const NUMERIC_TEXT_RE = new RegExp(NUMERIC_TEXT_PATTERN);
const TIMESTAMP_TEXT_RE = new RegExp(TIMESTAMP_TEXT_PATTERN);

export function isNumericText(value: string): boolean {
  return NUMERIC_TEXT_RE.test(value);
}

export function isTimestampText(value: string): boolean {
  return TIMESTAMP_TEXT_RE.test(value);
}

export function guardedNumeric(valueSql: string): string {
  return `(CASE WHEN (${valueSql}) ~ '${NUMERIC_TEXT_PATTERN}' THEN (${valueSql})::numeric END)`;
}

/** `date` or `timestamptz`; a full timestamp text read as `date` keeps its calendar day. */
export function guardedDateTime(valueSql: string, type: "date" | "timestamptz"): string {
  return `(CASE WHEN (${valueSql}) ~ '${TIMESTAMP_TEXT_PATTERN}' AND pg_input_is_valid(${valueSql}, '${type}') THEN (${valueSql})::${type} END)`;
}
