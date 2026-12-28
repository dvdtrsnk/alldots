import { ValidationError } from "../errors.js";

/**
 * The `includeSubprojects` query parameter of a read that scopes content by a project, the one parser of it for every
 * such read (`GET /api/items/:id/related`, the mail thread views, the transcript list): `true` when absent, otherwise
 * exactly one occurrence that is `true` or `false`. Anything else (`1`, `TRUE`, an empty value, a repeated parameter,
 * whatever the other occurrence says) is a 400 naming the field, so a read cannot take its scope from the first of two
 * values that disagree.
 */
export function parseIncludeSubprojectsParam(searchParams: URLSearchParams): boolean {
  const values = searchParams.getAll("includeSubprojects");
  if (values.length === 0) return true;
  if (values.length === 1 && values[0] === "true") return true;
  if (values.length === 1 && values[0] === "false") return false;
  throw new ValidationError("Query parameter 'includeSubprojects' must be exactly one true or false", {
    field: "includeSubprojects",
  });
}
