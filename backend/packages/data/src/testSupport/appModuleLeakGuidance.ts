import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { composeProjectAgentGuidanceMarkdown, runInTenant, type GuidanceDriftContradiction } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { agentGuidanceDriftFindingsStore } from "../guidanceDrift/agentGuidanceDriftFindingsStore.js";
import { projectAgentGuidanceStore } from "../projectAgentGuidanceStore.js";
import type { AppModuleLeakWorld } from "./appModuleLeakFixtures.js";

/** What the guidance screen of a project shows: the purpose in its guidance and the claim of an active drift finding. */
export interface GuidanceWithDriftFinding {
  findingId: string;
  guidanceText: string;
  driftClaim: string;
}

/** A behavior contradiction that holds `claim`, which is what a drift finding shows the person. */
export function behaviorDriftContradiction(claim: string): GuidanceDriftContradiction {
  return {
    kind: "behavior",
    subject: { mcpTool: "search", databaseId: null },
    claim,
    evidence: { runIds: ["one", "two", "three"], count: 3 },
    suggestedAllowedLine: "Searching is allowed",
    suggestedNotAllowedLine: "Do not search",
    severity: "warning",
  };
}

/**
 * Guidance for the project, owned by the world's person, and an active drift finding about it, through the production
 * writes of both stores. The guidance screen reads both for the system project of an app module, which the leak matrix
 * must find closed while the app module is off. `label` makes the two texts distinct.
 */
export async function seedGuidanceWithDriftFinding(
  world: Pick<AppModuleLeakWorld, "tenantId" | "userId" | "pool">,
  projectItemId: string,
  label: string,
): Promise<GuidanceWithDriftFinding> {
  const guidanceText = `Leak guidance ${label}`;
  const driftClaim = `Leak drift ${label}`;
  return runInTenant(world.tenantId, () =>
    withTransaction(world.pool, async (client) => {
      await projectAgentGuidanceStore.upsert(client, {
        projectItemId,
        ownerUserId: world.userId,
        markdown: composeProjectAgentGuidanceMarkdown({
          purpose: guidanceText,
          allowed: "",
          notAllowed: "",
          generalInstructions: "",
        }),
      });
      const { finding } = await agentGuidanceDriftFindingsStore.upsertActive(client, {
        projectItemId,
        fingerprint: randomUUID(),
        payload: behaviorDriftContradiction(driftClaim),
        seenAt: new Date(),
      });
      return { findingId: finding.id, guidanceText, driftClaim };
    }),
  );
}
