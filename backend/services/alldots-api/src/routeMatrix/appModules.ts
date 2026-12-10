import type { RouteMatrixEntry } from "../routeMatrix.js";

export const APP_MODULES_ROUTES: RouteMatrixEntry[] = [
  {
    name: "get app modules",
    method: "GET",
    path: "/api/app-modules",
    surface: "api",
    public: false,
    tenancy: "tenant",
  },
  {
    name: "patch app modules",
    method: "PATCH",
    path: "/api/app-modules",
    surface: "api",
    public: false,
    tenancy: "tenant",
  },
];
