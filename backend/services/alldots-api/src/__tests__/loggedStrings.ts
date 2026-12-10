/** Every string a log call carries, including the message and stack of an Error, which JSON.stringify drops. */
export function loggedStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value instanceof Error) return [value.name, value.message, value.stack ?? "", ...loggedStrings(value.cause)];
  if (Array.isArray(value)) return value.flatMap(loggedStrings);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(loggedStrings);
  return [];
}
