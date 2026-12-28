import type { RouteMatrixEntry } from "../routeMatrix.js";

export const SYNC_ROUTES: RouteMatrixEntry[] = [
  {
    name: "sync (WS upgrade)",
    method: "GET",
    path: "/api/sync",
    surface: "ws",
    public: false,
    tenancy: "tenant",
  },
  {
    name: "sync changes since a cursor",
    method: "GET",
    path: "/api/sync/changes",
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "read",
  },
  {
    name: "sync connect of every tenant",
    method: "GET",
    path: "/api/sync/connect",
    surface: "api",
    public: false,
    tenancy: "tenant",
  },
  {
    name: "batch of reads",
    method: "POST",
    path: "/api/batch-read",
    surface: "api",
    public: false,
    tenancy: "tenant",
  },
];
