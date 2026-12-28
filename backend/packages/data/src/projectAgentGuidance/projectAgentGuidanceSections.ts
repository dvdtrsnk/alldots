import type { PoolClient } from "pg";
import {
  composeProjectAgentGuidanceMarkdown,
  findReservedHeading,
  GuidanceReferenceNotFoundError,
  MAX_PROJECT_AGENT_GUIDANCE_MARKDOWN_BYTES,
  parseProjectAgentGuidanceMarkdown,
  PROJECT_AGENT_GUIDANCE_SECTION_KEYS,
  type ProjectAgentGuidanceSections,
} from "@alldots/shared";
import { isAppModuleSatellite } from "../appModules/closedAppModuleDatabases.js";
import { getTenantKind, getTenantOwnerUserId, holdSpaceOwner } from "../auth/usersStore.js";
import { assertMemberMayWrite } from "../db/pool.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors.js";
import {
  clearGuidanceProposal,
  guidanceReferenceStore,
  loadGuidanceProposal,
  loadGuidanceWriter,
  projectAgentGuidanceStore,
  setGuidanceWriter,
} from "../projectAgentGuidanceStore.js";
import { projectAgentGuidanceVersionStore } from "../projectAgentGuidanceVersionStore.js";
import { guidanceDriftHeartbeatStore } from "../guidanceDrift/guidanceDriftHeartbeatStore.js";
import { agentGuidanceDriftFindingsStore } from "../guidanceDrift/agentGuidanceDriftFindingsStore.js";
import { holdLiveProject } from "../projects/projectHold.js";
import { resolveGuidanceDriftProblem } from "../semp/guidanceProblemWriter.js";
import { publishProjectAgentInvalidation } from "../projectAgent/projectAgentInvalidation.js";

const empty = (): ProjectAgentGuidanceSections => ({
  purpose: "",
  allowed: "",
  notAllowed: "",
  generalInstructions: "",
});

/**
 * The project the signed-in person's guidance routes work on: a live Projects item that is not the system project of a
 * disabled app module (a satellite), which answers `NotFoundError` as a project that does not exist. Every route that
 * reads or writes the guidance of a project, or the drift findings about it, asks here. `isAppModuleSatellite` holds the
 * switch rows `FOR SHARE` until the transaction ends, so a `PATCH /api/app-modules` that disables the app module waits
 * for a request that found the project open.
 */
export async function requireProjectOpenToPerson(tx: PoolClient, projectItemId: string): Promise<void> {
  try {
    await guidanceReferenceStore.requireProjectsItem(tx, projectItemId);
  } catch (error) {
    if (error instanceof GuidanceReferenceNotFoundError) throw new NotFoundError("Project not found");
    throw error;
  }
  if (await isAppModuleSatellite(tx, projectItemId)) throw new NotFoundError("Project not found");
}

function guidanceOwnerRequired(): ForbiddenError {
  return new ForbiddenError("Guidance owner required", undefined, "owner_violation");
}

/**
 * Who may change existing guidance: in a personal tenant only the user the row names, in a space every member who may
 * write, whoever the row names.
 */
export async function requireGuidanceEditor(
  tx: PoolClient,
  ownerUserId: string | null,
  actorUserId: string,
): Promise<void> {
  assertMemberMayWrite();
  if ((await getTenantKind(tx)) !== "space" && ownerUserId !== actorUserId) throw guidanceOwnerRequired();
}

/** The user a new guidance row names: the space's owner in a space, else the actor, who must be the tenant's user. */
async function requireNewGuidanceOwner(tx: PoolClient, actorUserId: string): Promise<string> {
  assertMemberMayWrite();
  await holdSpaceOwner(tx);
  const ownerUserId = (await getTenantKind(tx)) === "space" ? await getTenantOwnerUserId(tx) : actorUserId;
  if (ownerUserId === null) throw guidanceOwnerRequired();
  try {
    await guidanceReferenceStore.requireUser(tx, ownerUserId);
  } catch (error) {
    if (error instanceof GuidanceReferenceNotFoundError) throw guidanceOwnerRequired();
    throw error;
  }
  return ownerUserId;
}

export async function loadGuidanceSections(tx: PoolClient, projectItemId: string) {
  await requireProjectOpenToPerson(tx, projectItemId);
  const row = await projectAgentGuidanceStore.load(tx, projectItemId);
  const proposal = await loadGuidanceProposal(tx, projectItemId);
  return {
    sections: row ? parseProjectAgentGuidanceMarkdown(row.markdown) : empty(),
    updatedAt: row?.updatedAt ?? null,
    ownerUserId: row?.ownerUserId ?? null,
    proposed: proposal && { text: proposal.markdown, version: proposal.version, savedByName: proposal.byName },
  };
}

export async function saveGuidanceSections(
  tx: PoolClient,
  input: {
    actorUserId: string;
    projectItemId: string;
    sections: ProjectAgentGuidanceSections;
    expectedUpdatedAt: string | null;
    /** A line added to the text: it confirms nothing another person wrote and leaves a proposed text waiting. */
    amends?: boolean;
  },
) {
  await requireProjectOpenToPerson(tx, input.projectItemId);
  const reserved = findReservedHeading(input.sections);
  if (reserved)
    throw new ValidationError("Reserved heading in section", {
      field: `sections.${reserved}`,
      reason: "reserved_heading",
    });
  const nulSection = PROJECT_AGENT_GUIDANCE_SECTION_KEYS.find((key) => input.sections[key].includes("\u0000"));
  if (nulSection)
    throw new ValidationError("Guidance must not contain NUL characters", {
      field: `sections.${nulSection}`,
      reason: "invalid_characters",
    });
  const markdown = composeProjectAgentGuidanceMarkdown(input.sections);
  if (Buffer.byteLength(markdown, "utf8") > MAX_PROJECT_AGENT_GUIDANCE_MARKDOWN_BYTES) {
    throw new ValidationError("Guidance is too long", { field: "sections", reason: "too_long" });
  }
  await holdLiveProject(tx, input.projectItemId);
  const existing = await projectAgentGuidanceStore.loadForUpdate(tx, input.projectItemId);
  const current = {
    sections: existing ? parseProjectAgentGuidanceMarkdown(existing.markdown) : empty(),
    updatedAt: existing?.updatedAt ?? null,
    ownerUserId: existing?.ownerUserId ?? null,
  };
  if (existing) await requireGuidanceEditor(tx, existing.ownerUserId, input.actorUserId);
  if (current.updatedAt !== input.expectedUpdatedAt) throw new ConflictError("Guidance changed", { current });
  if (!existing && !markdown) return { sections: empty(), updatedAt: null };
  const ownerUserId = existing?.ownerUserId ?? (await requireNewGuidanceOwner(tx, input.actorUserId));
  if (!markdown) {
    await projectAgentGuidanceStore.delete(tx, input.projectItemId);
    await projectAgentGuidanceVersionStore.recordClearing(tx, input.projectItemId, input.actorUserId);
    await guidanceDriftHeartbeatStore.disableDriftHeartbeat(tx, input.projectItemId);
    const findings = await agentGuidanceDriftFindingsStore.listActive(tx, input.projectItemId);
    for (const finding of findings) {
      const { transitionedToResolved } = await agentGuidanceDriftFindingsStore.resolve(tx, finding.id, new Date());
      // The drift heartbeat is disabled above, so no later drift run would close the finding's problem.
      if (transitionedToResolved)
        await resolveGuidanceDriftProblem(tx, { projectItemId: input.projectItemId, fingerprint: finding.fingerprint });
    }
    return { sections: empty(), updatedAt: null };
  }
  const unconfirmed = input.amends ? await unconfirmedWriter(tx, input.projectItemId, input.actorUserId) : undefined;
  const saved = await projectAgentGuidanceStore.upsert(tx, {
    projectItemId: input.projectItemId,
    ownerUserId,
    markdown,
  });
  if (unconfirmed !== undefined) await setGuidanceWriter(tx, input.projectItemId, unconfirmed);
  if (!input.amends) await clearGuidanceProposal(tx, input.projectItemId);
  await guidanceDriftHeartbeatStore.upsertDriftHeartbeat(tx, input.projectItemId);
  return { sections: parseProjectAgentGuidanceMarkdown(saved.markdown), updatedAt: saved.updatedAt };
}

/**
 * Who stays the writer of the text once the tenant's owner adds a line to it: another person who wrote it, or nobody
 * known. `undefined` when the one acting becomes the writer.
 */
async function unconfirmedWriter(
  tx: PoolClient,
  projectItemId: string,
  actorUserId: string,
): Promise<string | null | undefined> {
  const ownerUserId = await getTenantOwnerUserId(tx);
  if (actorUserId !== ownerUserId) return undefined;
  const writer = await loadGuidanceWriter(tx, projectItemId);
  return writer === ownerUserId ? undefined : writer;
}

/** The owner's answer to a proposed text: it becomes the project's instructions, or it goes. */
export async function decideGuidanceProposal(
  tx: PoolClient,
  input: { actorUserId: string; projectItemId: string; decision: "accept" | "discard" },
) {
  await requireProjectOpenToPerson(tx, input.projectItemId);
  await holdLiveProject(tx, input.projectItemId);
  const existing = await projectAgentGuidanceStore.loadForUpdate(tx, input.projectItemId);
  if (existing) await requireGuidanceEditor(tx, existing.ownerUserId, input.actorUserId);
  const proposal = await loadGuidanceProposal(tx, input.projectItemId);
  if (!existing || !proposal) {
    throw new ConflictError("No proposed instructions", {
      current: await loadGuidanceSections(tx, input.projectItemId),
    });
  }
  await clearGuidanceProposal(tx, input.projectItemId);
  if (input.decision === "accept") {
    await projectAgentGuidanceStore.upsert(tx, {
      projectItemId: input.projectItemId,
      ownerUserId: existing.ownerUserId,
      markdown: proposal.markdown,
    });
    await guidanceDriftHeartbeatStore.upsertDriftHeartbeat(tx, input.projectItemId);
  } else if (!existing.markdown) {
    // A row that held only the proposed text goes with it.
    await projectAgentGuidanceStore.delete(tx, input.projectItemId);
  } else {
    publishProjectAgentInvalidation(tx, input.projectItemId);
  }
  return loadGuidanceSections(tx, input.projectItemId);
}
