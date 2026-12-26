import type { RouteMatrixEntry } from "../routeMatrix.js";
import { EXAMPLE_ID } from "./exampleId.js";

export const SPACES_ROUTES: RouteMatrixEntry[] = [
  {
    name: "create space",
    method: "POST",
    path: "/api/spaces",
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "list spaces",
    method: "GET",
    path: "/api/spaces",
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "delete space",
    method: "DELETE",
    path: `/api/spaces/${EXAMPLE_ID}`,
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "read project sharing",
    method: "GET",
    path: `/api/projects/${EXAMPLE_ID}/sharing`,
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "preview project sharing",
    method: "GET",
    path: `/api/projects/${EXAMPLE_ID}/sharing/preview`,
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "share project",
    method: "POST",
    path: `/api/projects/${EXAMPLE_ID}/sharing`,
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "end project sharing",
    method: "POST",
    path: `/api/projects/${EXAMPLE_ID}/sharing/end`,
    surface: "api",
    public: false,
    tenancy: "account",
  },
];
