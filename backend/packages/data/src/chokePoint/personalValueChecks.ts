import { ValidationError } from "../errors.js";
import type { PropertyRow } from "../types.js";
import type { WriterIdentity } from "./writerKind.js";
import { assertSelectValuesKnown } from "./itemWrites.js";

/**
 * The type check of one personal value: `null` clears; a checkbox is a boolean, a number a finite number, a longText a
 * string and a select one of the property's options. The seed marks no other type personal.
 */
export function assertPersonalValueType(
  property: Pick<PropertyRow, "key" | "type" | "config">,
  value: unknown,
  writer: WriterIdentity,
  properties: readonly PropertyRow[],
): void {
  if (value === null) return;
  switch (property.type) {
    case "checkbox":
      if (typeof value !== "boolean") throw typeError(property.key, "a boolean");
      return;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) throw typeError(property.key, "a number");
      return;
    case "longText":
      if (typeof value !== "string") throw typeError(property.key, "a string");
      return;
    case "select":
      assertSelectValuesKnown([...properties], { [property.key]: value }, null, writer);
      return;
    default:
      throw new ValidationError(`Property '${property.key}' holds no personal value of its type`, {
        field: property.key,
      });
  }
}

function typeError(key: string, expected: string): ValidationError {
  return new ValidationError(`Property '${key}' must be ${expected} or null`, { field: key });
}
