import { toOperationError } from "../../api/genericOperations.js";
import { sharedProjectFailureCode, type SharedProjectFailureCode } from "../../api/sharedProjectOperations.js";
import type { MessageKey } from "../../i18n/messages.js";
import type { Translate } from "../../i18n/index.js";

const FAILURE_KEYS: Record<SharedProjectFailureCode, MessageKey> = {
  not_found: "sharedProjects.failure.notFound",
  space_owner_required: "sharedProjects.failure.ownerRequired",
  space_owner_cannot_leave: "sharedProjects.failure.ownerCannotLeave",
  project_not_shared: "sharedProjects.failure.notShared",
  project_transfer_running: "sharedProjects.failure.transferRunning",
  rate_limited: "sharedProjects.failure.rateLimited",
};

/** The localized text of a refused or failed call on a shared project: its own message for a named code, else the generic one. */
export function sharedProjectFailureMessage(error: unknown, t: Translate): string {
  const code = sharedProjectFailureCode(error);
  if (code !== null) return t(FAILURE_KEYS[code]);
  return t("sharedProjects.failure.generic", { message: toOperationError(error).message });
}
