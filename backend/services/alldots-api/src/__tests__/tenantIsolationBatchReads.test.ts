import { describe, expect, it } from "vitest";
import { API_ENTRIES, readThroughBatch, registerIsolationWorld } from "./tenantIsolationHarness.js";
import { ROUTE_CASES } from "./tenantIsolationHarnessRouteCases.js";
import { registerSpaceRoutes } from "./tenantIsolationHarnessSpaceCases.js";
import { isBatchedRead } from "../batchReadHandler.js";

/** The entries of `ROUTE_MATRIX` a batch runs; their cases are those of the single routes. */
const batched = API_ENTRIES.filter((entry) =>
  isBatchedRead(entry.method, new URL(entry.path, "http://localhost").pathname),
);

describe("two-tenant isolation over the reads of a batch", () => {
  registerIsolationWorld();
  readThroughBatch();

  it("covers every route a batch runs", () => {
    expect(batched.map((entry) => entry.name).sort()).toEqual([
      "approval queue",
      "approval request count",
      "calendar agenda",
      "calendar reminders",
      "calendar timeline",
      "database facets",
      "global search",
      "habits list",
      "query database",
      "transcript list",
    ]);
  });

  for (const entry of batched) {
    it(`${entry.name} (${entry.method} ${entry.path})`, async () => {
      const run = ROUTE_CASES[entry.name];
      if (!run) throw new Error(`no isolation case for '${entry.name}'`);
      await run();
    });
  }

  // A route without a space form is refused there by the same 404 as an unknown path, which only the single routes' files
  // compare header by header.
  registerSpaceRoutes(
    "the space form of the reads of a batch",
    (entry) => entry.space !== undefined && batched.includes(entry),
  );
});
