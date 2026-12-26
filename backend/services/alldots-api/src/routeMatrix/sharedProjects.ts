import type { RouteMatrixEntry } from "../routeMatrix.js";
import { EXAMPLE_ID } from "./exampleId.js";

export const SHARED_PROJECTS_ROUTES: RouteMatrixEntry[] = [
  {
    name: "bring a person or company into a shared project",
    method: "POST",
    path: `/api/shared-projects/${EXAMPLE_ID}/copies`,
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "list the pages sharings left at a person or company",
    method: "GET",
    path: `/api/items/${EXAMPLE_ID}/returned-pages`,
    surface: "api",
    public: false,
    tenancy: "tenant",
  },
];
