/** The key of a person's base that holds, by original company, the id of the edge the copy got for it. */
export const COMPANY_EDGES_KEY = "companyEdges";

/** The key of an offer that holds the options its values use, as the tenant of the original has them. */
export const OFFERED_OPTIONS_KEY = "@options";

/**
 * The key of a base that holds, for each field a member holds otherwise, what the original had at the last run. A member
 * who puts that value back gives the field back to the original.
 */
export const ORIGINAL_VALUES_KEY = "originalValues";
