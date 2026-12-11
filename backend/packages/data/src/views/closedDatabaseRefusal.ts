import { ForbiddenError } from "../errors.js";

/**
 * The closed app-module databases of a reader that is told nothing of them, the signed-in person: a refusal that
 * reaches one does not name it.
 */
export class ConcealedDatabaseIds extends Set<string> {}

/**
 * Names only the property key, and the database id unless `closed` is concealed, never an item or value. An agent's
 * project, an external client and the person reach it, so the wording names none of them.
 */
export function closedDatabaseRefusal(
  propertyKey: string,
  databaseId: string,
  closed: ReadonlySet<string>,
): ForbiddenError {
  if (closed instanceof ConcealedDatabaseIds) {
    return new ForbiddenError(`Property '${propertyKey}' reaches a database to which the reader has no read access`, {
      resource: "database",
      access: "read",
      field: propertyKey,
    });
  }
  return new ForbiddenError(
    `Property '${propertyKey}' reaches database ${databaseId}, to which the reader has no read access`,
    { resource: "database", databaseId, access: "read", field: propertyKey },
  );
}
