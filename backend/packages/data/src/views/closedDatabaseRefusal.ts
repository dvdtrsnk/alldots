import { ForbiddenError } from "../errors.js";

/**
 * Names only the property key and database id, never an item or value. Both an agent's project and an external client
 * reach it, so the wording names neither.
 */
export function closedDatabaseRefusal(propertyKey: string, databaseId: string): ForbiddenError {
  return new ForbiddenError(
    `Property '${propertyKey}' reaches database ${databaseId}, to which the reader has no read access`,
    { resource: "database", databaseId, access: "read", field: propertyKey },
  );
}
