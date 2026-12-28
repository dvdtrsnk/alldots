import { describe, expect, it } from "vitest";
import { Pool } from "pg";
import { mountRoutes } from "../routeTable.js";
import { parseSpaceScopedTarget } from "../spacePath.js";
import type { IncomingMessage } from "node:http";

const handler = async () => ({ status: 200, body: {} });

describe("mountRoutes", () => {
  const pool = new Pool();

  it.each(["read", "write"] as const)("refuses at startup a route that declares space %s and admin", (space) => {
    expect(() => mountRoutes(pool, [{ method: "GET", path: "/api/admin/both", admin: true, space, handler }])).toThrow(
      "both space and admin",
    );
  });

  it.each(["read", "write"] as const)("mounts a space %s route", (space) => {
    expect(() => mountRoutes(pool, [{ method: "GET", path: "/api/things", space, handler }])).not.toThrow();
  });
});

describe("parseSpaceScopedTarget", () => {
  const SPACE = "0b1f4ea6-9a2c-4d6f-8a37-1c4d2b6a9e10";
  const target = (url: string) => parseSpaceScopedTarget({ url } as IncomingMessage);

  it("strips the space prefix and keeps the query string", () => {
    expect(target(`/api/spaces/${SPACE}/api/items/abc?include=path&x=%20y`)).toEqual({
      spaceId: SPACE,
      target: "/api/items/abc?include=path&x=%20y",
    });
  });

  it("lower-cases the space id", () => {
    expect(target(`/api/spaces/${SPACE.toUpperCase()}/api/search`)?.spaceId).toBe(SPACE);
  });

  it.each(["not-a-uuid", `${SPACE}0`, "%30b1f4ea6-9a2c-4d6f-8a37-1c4d2b6a9e10"])(
    "has no space id for the segment %s",
    (segment) => {
      expect(target(`/api/spaces/${segment}/api/search`)).toEqual({ spaceId: null, target: "/api/search" });
    },
  );

  it.each([
    "/api/spaces",
    `/api/spaces/${SPACE}`,
    `/api/spaces/${SPACE}/`,
    `/api/spaces/${SPACE}/mcp`,
    `/api/spaces/${SPACE}/apix/items`,
    `/api/spaces/${SPACE}/api`,
    "/api/items",
    "/other/api/spaces/x/api/items",
  ])("is not a space-scoped target: %s", (url) => {
    expect(target(url)).toBeNull();
  });
});
