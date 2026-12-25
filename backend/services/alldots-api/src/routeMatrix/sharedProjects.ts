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
  {
    name: "list the places of shared projects",
    method: "GET",
    path: "/api/shared-projects/places",
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "write the place of a shared project",
    method: "PUT",
    path: `/api/shared-projects/${EXAMPLE_ID}/place`,
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "list the copies of the person's records in shared projects",
    method: "GET",
    path: "/api/shared-projects/copies",
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "list the person's own links to a shared project",
    method: "GET",
    path: `/api/projects/${EXAMPLE_ID}/personal-links`,
    surface: "api",
    public: false,
    tenancy: "account",
  },
];
