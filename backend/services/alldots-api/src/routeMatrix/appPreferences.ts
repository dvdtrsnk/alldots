import type { RouteMatrixEntry } from "../routeMatrix.js";

export const APP_PREFERENCES_ROUTES: RouteMatrixEntry[] = [
  {
    name: "get app preferences",
    method: "GET",
    path: "/api/app-preferences",
    surface: "api",
    public: false,
    tenancy: "tenant",
  },
  {
    name: "patch app preferences",
    method: "PATCH",
    path: "/api/app-preferences",
    surface: "api",
    public: false,
    tenancy: "tenant",
  },
];
