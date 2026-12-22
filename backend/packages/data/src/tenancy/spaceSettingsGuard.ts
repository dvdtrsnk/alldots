// Keeps the one System settings item of a space to its owner's change of the space (`updateSpace`). Its properties
// belong to `SPACE_SETTINGS_OWNER_PROCESS`, and a system database without a user-owned property refuses a person's or an
// agent's create and patch whole; ownership says nothing about the trash, which the hooks here refuse. The purge
// takes trashed items only, so it needs no guard.
import type { PoolClient } from "pg";
import { getTenantKind } from "../auth/usersStore.js";
import type {
  ItemDeleteApprovalGuard,
  ItemDeleteApprovalRefusal,
  ItemDeleteHook,
  ItemRestorePreLockHook,
} from "../chokePoint/hooks.js";
import { ForbiddenError } from "../errors.js";
import { SYSTEM_SETTINGS_MODULE_ID } from "../systemSettings.js";

/** Owner of every System settings property of a space. After the seed only `updateSpace` writes them, and only the zone. */
export const SPACE_SETTINGS_OWNER_PROCESS = "spaceSettings";

const SPACE_SETTINGS_REFUSAL: ItemDeleteApprovalRefusal = {
  message: "The settings of a space are changed by its owner through the space itself",
  code: "owner_violation",
};

async function assertNotSpace(client: PoolClient): Promise<void> {
  if ((await getTenantKind(client)) !== "space") return;
  throw new ForbiddenError(SPACE_SETTINGS_REFUSAL.message, undefined, SPACE_SETTINGS_REFUSAL.code);
}

/** The settings item of a space is never trashed, whoever asks. */
export const spaceSettingsItemDeleteHook: ItemDeleteHook = async ({ client, database }) => {
  if (database.ownerModuleId === SYSTEM_SETTINGS_MODULE_ID) await assertNotSpace(client);
};

/** Before the row is locked, so a restore of the live item is refused too instead of answered as done. */
export const spaceSettingsItemRestorePreLockHook: ItemRestorePreLockHook = ({ client }) => assertNotSpace(client);

/** An agent's trash is refused when it is asked for, so no approval request is queued for it. */
export const spaceSettingsDeleteApprovalGuard: ItemDeleteApprovalGuard = async ({ client }) =>
  (await getTenantKind(client)) === "space" ? SPACE_SETTINGS_REFUSAL : null;
