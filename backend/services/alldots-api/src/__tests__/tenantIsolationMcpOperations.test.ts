import { describe } from "vitest";
import { registerIsolationWorld } from "./tenantIsolationHarness.js";
import { registerMcpOperationCases } from "./tenantIsolationHarnessMcpCases.js";

describe("two-tenant isolation over every MCP generic operation", () => {
  registerIsolationWorld();
  registerMcpOperationCases();
});
