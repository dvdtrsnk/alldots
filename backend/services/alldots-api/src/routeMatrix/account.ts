import type { RouteMatrixEntry } from "../routeMatrix.js";
import { EXAMPLE_ID } from "./exampleId.js";

export const ACCOUNT_ROUTES: RouteMatrixEntry[] = [
  {
    name: "request account export",
    method: "POST",
    path: "/api/account/exports",
    surface: "api",
    public: false,
    space: "owner",
    tenancy: "tenant",
  },
  {
    name: "list account exports",
    method: "GET",
    path: "/api/account/exports",
    surface: "api",
    public: false,
    space: "owner",
    tenancy: "tenant",
  },
  {
    name: "download account export",
    method: "GET",
    path: `/api/account/exports/${EXAMPLE_ID}/download`,
    surface: "api",
    public: false,
    space: "owner",
    tenancy: "tenant",
  },
  {
    name: "account summary",
    method: "GET",
    path: "/api/account/summary",
    surface: "api",
    public: false,
    tenancy: "tenant",
  },
  {
    name: "delete own account",
    method: "POST",
    path: "/api/account/delete",
    surface: "api",
    public: false,
    tenancy: "tenant",
  },
  {
    name: "request email change",
    method: "POST",
    path: "/api/account/email-change/request",
    surface: "api",
    public: false,
    tenancy: "account",
  },
  {
    name: "confirm email change",
    method: "POST",
    path: "/api/account/email-change/confirm",
    surface: "api",
    public: true,
    tenancy: "anonymous",
    publicReason:
      "The single-use token mailed to the new address is the credential; the link may be opened without a session.",
  },
  {
    name: "update profile",
    method: "PATCH",
    path: "/api/account/profile",
    surface: "api",
    public: false,
    tenancy: "account",
  },
];
