import { toOperationError } from "../../api/genericOperations.js";
import { spaceFailureCode, type SpaceFailureCode } from "../../api/spaceOperations.js";
import type { MessageKey } from "../../i18n/messages.js";
import type { Translate } from "../../i18n/index.js";

const FAILURE_KEYS: Record<SpaceFailureCode, MessageKey> = {
  space_owner_required: "spaces.failure.ownerRequired",
  space_owner_cannot_leave: "spaces.failure.ownerCannotLeave",
  space_member_is_owner: "spaces.failure.memberIsOwner",
  rate_limited: "spaces.failure.rateLimited",
  validation_failed: "spaces.failure.validationFailed",
  not_found: "spaces.failure.notFound",
};

/** The localized text of a refused or failed space call: its own message for a named code, else the generic one. */
export function spaceFailureMessage(error: unknown, t: Translate): string {
  const code = spaceFailureCode(error);
  if (code !== null) return t(FAILURE_KEYS[code]);
  return t("spaces.failure.generic", { message: toOperationError(error).message });
}
