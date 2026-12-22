import type { RouteMatrixEntry } from "../routeMatrix.js";
import { EXAMPLE_ID } from "./exampleId.js";

export const MCP_SERVERS_ROUTES: RouteMatrixEntry[] = [
  {
    name: "mcp server sync",
    method: "POST",
    path: `/api/mcp-servers/${EXAMPLE_ID}/sync`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "owner",
  },
  {
    name: "list mcp servers",
    method: "GET",
    path: "/api/mcp-servers",
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "owner",
  },
  {
    name: "copy mcp server to space",
    method: "POST",
    path: `/api/mcp-servers/${EXAMPLE_ID}/copy-to-space`,
    surface: "api",
    public: false,
    tenancy: "tenant",
  },
];
