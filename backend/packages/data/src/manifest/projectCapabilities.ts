import type { ManifestCapabilities } from "./permissionManifest.js";

/** The grants the properties of a live project give; only these properties decide them. */
export function projectCapabilities(projectProperties: Record<string, unknown>): ManifestCapabilities {
  return { email: { send: { autonomous: projectProperties.emailSendAutonomous === true } } };
}
