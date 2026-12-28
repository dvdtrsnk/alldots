import { errorName } from "@alldots/shared";
import type { UserTenant } from "../tenancy/userTenants.js";
import { logger } from "./logger.js";

/**
 * For a sum or a list over the user's tenants: a space that fails is logged by id and error class, and the others are
 * answered. A failure of the personal tenant is thrown, as the answer has no way to say that it is missing.
 */
export function leaveOutFailedSpace(tenant: UserTenant, error: unknown): void {
  if (tenant.spaceId === null) throw error;
  logger.error({ errorName: errorName(error), spaceId: tenant.spaceId }, "A space was left out of the answer");
}
