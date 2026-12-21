import { describe } from "vitest";
import { registerIsolationWorld } from "./tenantIsolationHarness.js";
import { registerSpaceRoutePart } from "./tenantIsolationHarnessSpaceCases.js";

describe("two-tenant isolation over the space form of every route, part 1", () => {
  registerIsolationWorld();
  registerSpaceRoutePart(1);
});
