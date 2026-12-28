import type { Pool } from "pg";
import { runAsSystem } from "@alldots/shared";
import { forEachMaintainedTenant, provisionTenant, type ProvisionOutcome } from "../tenancy/provisionTenant.js";

export interface SeedResult {
  tenantId: string;
  outcome: ProvisionOutcome;
}

/**
 * Provisions the system databases of every `provisioning`, `active` and `suspended` tenant, one at a
 * time, each in its own transaction; an already provisioned tenant is left as it is, and so is a project space its
 * transfer has not completed. The pool must connect as a role row-level security applies to. A failed tenant does not stop the rest; the failures are thrown
 * together as an `AggregateError`.
 */
export async function runSeed(pool: Pool): Promise<SeedResult[]> {
  return runAsSystem("deploy seed", async () => {
    const results: SeedResult[] = [];

    await forEachMaintainedTenant(pool, async (tenantId) => {
      results.push({ tenantId, outcome: await provisionTenant(pool, tenantId) });
    });

    return results;
  });
}

/** Carries the tenant id and the outcome only, never the connection string. */
export function formatSeedLine(result: SeedResult): string {
  const prefix = `seed: tenant ${result.tenantId}`;
  switch (result.outcome) {
    case "created":
      return `${prefix} created system databases`;
    case "already-provisioned":
      return `${prefix} already seeded`;
    case "left-to-transfer":
      return `${prefix} left to its project transfer`;
  }
}
