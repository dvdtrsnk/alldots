import type { RouteMatrixEntry } from "../routeMatrix.js";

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
];
