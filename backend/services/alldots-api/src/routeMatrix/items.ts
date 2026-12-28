import type { RouteMatrixEntry } from "../routeMatrix.js";
import { EXAMPLE_ID } from "./exampleId.js";

/**
 * Also item creation under `/api/databases/:id/items`, the two query entries
 * (`/api/databases/:id/query`, `/api/views/:id/query`) and `/api/databases/:id/facets`.
 */
export const ITEMS_ROUTES: RouteMatrixEntry[] = [
  {
    name: "create item",
    method: "POST",
    path: `/api/databases/${EXAMPLE_ID}/items`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "write",
  },
  {
    name: "item detail",
    method: "GET",
    path: `/api/items/${EXAMPLE_ID}`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "read",
  },
  {
    name: "patch item",
    method: "PATCH",
    path: `/api/items/${EXAMPLE_ID}`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "write",
  },
  {
    name: "set personal values",
    method: "PUT",
    path: `/api/items/${EXAMPLE_ID}/personal`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "read",
  },
  {
    name: "delete item",
    method: "DELETE",
    path: `/api/items/${EXAMPLE_ID}`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "write",
  },
  {
    name: "move item to project",
    method: "POST",
    path: `/api/items/${EXAMPLE_ID}/move-to-project`,
    surface: "api",
    public: false,
    tenancy: "account",
    space: "write",
  },
  {
    name: "restore item",
    method: "POST",
    path: `/api/items/${EXAMPLE_ID}/restore`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "write",
  },
  {
    name: "query database",
    method: "POST",
    path: `/api/databases/${EXAMPLE_ID}/query`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "read",
  },
  {
    name: "query view",
    method: "POST",
    path: `/api/views/${EXAMPLE_ID}/query`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "read",
  },
  ...(["unlink", "relink"] as const).map((action): RouteMatrixEntry => ({
    name: `${action} value`,
    method: "POST",
    path: `/api/items/${EXAMPLE_ID}/links/exampleKey/${action}`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "write",
  })),
  {
    name: "set relation",
    method: "PUT",
    path: `/api/items/${EXAMPLE_ID}/relations/exampleKey`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "write",
  },
  {
    name: "create/replace relation",
    method: "PUT",
    path: `/api/items/${EXAMPLE_ID}/relations/exampleKey/${EXAMPLE_ID}`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "write",
  },
  {
    name: "delete relation",
    method: "DELETE",
    path: `/api/items/${EXAMPLE_ID}/relations/exampleKey/${EXAMPLE_ID}`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "write",
  },
  {
    name: "list relations",
    method: "GET",
    path: `/api/items/${EXAMPLE_ID}/relations`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "read",
  },
  {
    name: "list related collections",
    method: "GET",
    path: `/api/items/${EXAMPLE_ID}/related`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "read",
  },
  {
    name: "item delete impact",
    method: "GET",
    path: `/api/items/${EXAMPLE_ID}/delete-impact`,
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "read",
  },
  // prettier-ignore
  { name: "ensure page", method: "PUT", path: `/api/items/${EXAMPLE_ID}/page`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "get page", method: "GET", path: `/api/items/${EXAMPLE_ID}/page`, surface: "api", public: false, tenancy: "tenant", space: "read" },
  // prettier-ignore
  { name: "read page markdown", method: "GET", path: `/api/items/${EXAMPLE_ID}/page.md`, surface: "api", public: false, tenancy: "tenant", space: "read" },
  // prettier-ignore
  { name: "replace page markdown", method: "PUT", path: `/api/items/${EXAMPLE_ID}/page.md`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "insert page markdown", method: "POST", path: `/api/items/${EXAMPLE_ID}/page/insert`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "list page changes", method: "GET", path: `/api/items/${EXAMPLE_ID}/page/changes`, surface: "api", public: false, tenancy: "tenant", space: "read" },
  // prettier-ignore
  { name: "create subpage", method: "POST", path: `/api/items/${EXAMPLE_ID}/page/subpages`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "restore page version", method: "POST", path: `/api/items/${EXAMPLE_ID}/page/restore`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  {
    name: "count items",
    method: "POST",
    path: "/api/items/count",
    surface: "api",
    public: false,
    tenancy: "tenant",
    space: "read",
  },
  // prettier-ignore
  { name: "duplicate page", method: "POST", path: `/api/items/${EXAMPLE_ID}/page/duplicate`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "rename page", method: "PATCH", path: `/api/items/${EXAMPLE_ID}/page/title`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "convert page block", method: "POST", path: `/api/items/${EXAMPLE_ID}/page/convert`, surface: "api", public: false, tenancy: "tenant", space: "write" },
  // prettier-ignore
  { name: "database facets", method: "POST", path: `/api/databases/${EXAMPLE_ID}/facets`, surface: "api", public: false, tenancy: "tenant", space: "read" },
  {
    name: "item origin",
    method: "GET",
    path: `/api/items/${EXAMPLE_ID}/origin`,
    surface: "api",
    public: false,
    tenancy: "tenant",
  },
];
