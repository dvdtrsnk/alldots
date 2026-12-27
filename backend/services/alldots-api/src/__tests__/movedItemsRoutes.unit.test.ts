// Every writing route says what happens to a request whose item moved, so a new one cannot be forgotten.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import {
  createCollectionMetadataResolver,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  resolveModuleRuleKinds,
  type PasswordResetMailer,
} from "@alldots/data";
import { createGenericApplicationService } from "@alldots/application";
import { FILTERED_READS, FOLLOWING_ROUTES, STAYING_ROUTES } from "../adapter/movedItems.js";
import { createResourceRouteDefinitions, type AppOptions } from "../app.js";

const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };

describe("the classification of writing routes", () => {
  const pool = new Pool();
  let writing: string[];

  beforeAll(async () => {
    const moduleRegistry = await loadFullModuleRegistry();
    const options: AppOptions = {
      passwordResetMailer: noopMailer,
      appBaseUrl: "https://app.example.test",
      setupToken: "moved-items-routes-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), "moved-items-routes")),
      maxFileSizeBytes: 1024,
    };
    const resolver = await createCollectionMetadataResolver(moduleRegistry);
    const routes = [
      ...(await moduleRegistry.getCustomRouteDefinitions()),
      ...createResourceRouteDefinitions(
        pool,
        options,
        () => resolveModuleRuleKinds(moduleRegistry),
        createGenericApplicationService(pool, resolver),
        resolver,
        () => {},
      ),
    ];
    writing = routes.filter((route) => route.method !== "GET").map((route) => `${route.method} ${route.path}`);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("names every writing route as one that follows a moved item or one that stays", () => {
    expect(
      writing.filter((route) => ![FOLLOWING_ROUTES, STAYING_ROUTES, FILTERED_READS].some((set) => set.has(route))),
    ).toEqual([]);
  });

  it("names no route that is not mounted and none twice", () => {
    expect([...FOLLOWING_ROUTES, ...STAYING_ROUTES].filter((route) => !writing.includes(route))).toEqual([]);
    expect([...FOLLOWING_ROUTES].filter((route) => STAYING_ROUTES.has(route))).toEqual([]);
  });
});
