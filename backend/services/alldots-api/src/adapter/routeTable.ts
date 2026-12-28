import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { createAdapterRequestListener, type AdapterHandler } from "./adapterRoute.js";

/**
 * Every route family compiles down to this, whether from a module manifest's `customRoutes` or a
 * family owned by this service; all go through `createAdapterRequestListener`.
 */
export interface RouteDefinition {
  method: string;
  /** A `:name` segment is captured as `ctx.params.name`. */
  path: string;
  handler: AdapterHandler;
  /**
   * Members get 403 `admin_required` and the handler runs in system scope. Required for every
   * `/api/admin/` path.
   */
  admin?: true;
  /**
   * The handler runs in system scope for any signed-in caller and enters the tenants it reads itself, as `/api/spaces`
   * reads one tenant per space.
   */
  crossTenant?: true;
  /** The largest request body read, in bytes; `createAdapterRequestListener`'s default without it. */
  maxBodyBytes?: number;
  /**
   * Also served at `/api/spaces/<id>/api/...` to a member of the space: `read` to any member, `write` to an owner or
   * editor, `owner` to the owner alone. Absent: personal requests only. Not combinable with `admin`.
   */
  space?: "read" | "write" | "owner";
}

/**
 * Returns `true` (response already written) for a matching request, `false` otherwise so the caller can fall through.
 * With `spaceId`, only a route that declares `space` can match, and the request is served in that space.
 */
export type RouteDispatcher = (req: IncomingMessage, res: ServerResponse, spaceId?: string) => boolean;

interface CompiledRoute {
  method: string;
  matcher: RegExp;
  paramNames: string[];
  space: RouteDefinition["space"];
  listener: (req: IncomingMessage, res: ServerResponse, spaceId?: string) => void;
}

function escapeRegExp(segment: string): string {
  return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Captures params in declaration order. */
function compilePath(path: string): { matcher: RegExp; paramNames: string[] } {
  const paramNames: string[] = [];
  const pattern = path
    .split("/")
    .map((segment) => {
      if (segment.startsWith(":")) {
        paramNames.push(segment.slice(1));
        return "([^/]+)";
      }
      return escapeRegExp(segment);
    })
    .join("/");
  return { matcher: new RegExp(`^${pattern}$`), paramNames };
}

function pathnameOf(req: IncomingMessage): string {
  return new URL(req.url ?? "/", "http://localhost").pathname;
}

export function mountRoutes(pool: Pool, routes: readonly RouteDefinition[]): RouteDispatcher {
  const compiled: CompiledRoute[] = routes.map((route) => {
    if (route.path.startsWith("/api/admin/") && route.admin !== true) {
      throw new Error(`Route ${route.method} ${route.path} is under /api/admin/ but is not flagged admin: true`);
    }
    if (route.space !== undefined && route.admin === true) {
      throw new Error(`Route ${route.method} ${route.path} declares both space and admin`);
    }
    const { matcher, paramNames } = compilePath(route.path);
    const listener = createAdapterRequestListener(pool, route.handler, {
      admin: route.admin === true,
      route: `${route.method} ${route.path}`,
      crossTenant: route.crossTenant === true,
      ...(route.space !== undefined ? { space: route.space } : {}),
      ...(route.maxBodyBytes !== undefined ? { maxBodyBytes: route.maxBodyBytes } : {}),
      extractParams: (req) => {
        // dispatchRoute already tested this pattern.
        const match = pathnameOf(req).match(matcher)!;
        return Object.fromEntries(paramNames.map((name, index) => [name, match[index + 1] as string]));
      },
    });
    return { method: route.method, matcher, paramNames, space: route.space, listener };
  });

  return function dispatchRoute(req: IncomingMessage, res: ServerResponse, spaceId?: string): boolean {
    const pathname = pathnameOf(req);
    const route = compiled.find((candidate) => candidate.method === req.method && candidate.matcher.test(pathname));
    // The first declared match answers: a space never falls through to a later route that also matches the path.
    if (!route || (spaceId !== undefined && route.space === undefined)) return false;
    route.listener(req, res, spaceId);
    return true;
  };
}
