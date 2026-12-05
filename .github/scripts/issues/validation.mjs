import { diagnoseCatalog, numericIndex } from "./records.mjs";

/**
 * Validates the active issues only: `catalog` holds them plus the archived issues they reference
 * (`loadCatalog(root, { archive: "referenced" })`), which supply parents and blockers.
 */
export function validateCatalog(catalog, active = new Set(catalog.keys())) {
  numericIndex(catalog);
  return { count: active.size, errors: diagnoseCatalog(catalog, active) };
}
