// What a run of the transfer job does, as a list of steps per direction. `transferJob.ts` runs them.
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { loadModuleCatalogs, resolveCatalogLabel } from "@alldots/module-registry";
import { isSupportedLocale, type SupportedLocale } from "../auth/locales.js";
import { getUserById } from "../auth/usersStore.js";
import * as databasesStore from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { ConflictError } from "../errors.js";
import { withTransaction } from "../db/pool.js";
import { toManifestLocale } from "../manifest/catalogResolution.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getSystemTimezone } from "../systemSettings.js";
import { spaceNameOfProject } from "../tenancy/spaceProfilesStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { blobOwnerIds } from "./parts/files.js";
import { sendShareInvitations, tellRemovedMembers } from "./sendInvitations.js";
import { copyBlobs, settleBlobs } from "./prepareBlobs.js";
import { preparePagesOfShare } from "./preparePages.js";
import { readTransferFacts, readTransferSet } from "./itemSet.js";
import type { ProjectSet } from "./projectSet.js";
import { readEventsInTheWay } from "./parts/eventKinds.js";
import { moveBackFromSpace, queueSearchAfterReturn } from "./returnMove.js";
import { prepareReturnContent } from "./returnContent.js";
import { lockSharing } from "./sharedHealthRecords/follow.js";
import { shareProjectHealthRecords } from "./sharedHealthRecords/lifecycle.js";
import { fetchKeptBodies, removeMemberMailLinks } from "./returnMail.js";
import { shareProjectMail } from "./shareMail.js";
import {
  moveOutOfSpace,
  fetchLeavingKeptBodies,
  prepareLeavingContent,
  removeLeftMemberMailLinks,
} from "./moveItemOut.js";
import {
  fetchKeptBodiesBetween,
  moveBetweenTwoSpaces,
  prepareContentBetween,
  removeMemberMailLinksBetween,
  settleTakeOutsBetween,
} from "./moveItemBetween.js";
import { moveIntoSpace, queueSearchAfterShare } from "./shareMove.js";
import { deletePreparedPages } from "./transferPagesStore.js";
import { TRANSFER_PARTS } from "./transferParts.js";
import type { TransferStorages } from "./transferStorage.js";
import {
  isWayOut,
  blockedCode,
  TransferFailedError,
  type ProjectTransfer,
  type TransferDirection,
} from "./transferStore.js";

/** One run of the job on one transfer, as its steps see it. A step enters each tenant of `transfer` on its own. */
export interface TransferRun {
  readonly pool: Pool;
  /** As the run took it, or as the move left it; its `state` is `preparing` for the prepare steps and the move. */
  readonly transfer: ProjectTransfer;
  /**
   * The first statement of every transaction in which a step writes: renews the run's lease and locks the transfer to
   * the end of the transaction. Throws when the lease was lost, so the transaction writes nothing. The take-outs of
   * mail a step finishes are written without it: they are the work of a job, right with or without the lease.
   */
  readonly hold: (client: PoolClient) => Promise<void>;
  /** Records that the work advanced, in a transaction of its own; without progress a `preparing` transfer ends as `failed`. */
  readonly progress: () => Promise<void>;
  /** `progress` together with how many bytes of files there are and how many are copied. */
  readonly bytes: (total: number, done: number) => Promise<void>;
  /** The disk the files of the transfer are on. */
  readonly storage: TransferStorages;
}

/**
 * One piece of a transfer. It may run again at any time, also after it finished or stopped half-way, so it finds what
 * was done before. An error it throws is retried after a pause; in a step of the preparation or the move,
 * `TransferFailedError` ends the transfer instead.
 */
export interface TransferStep {
  name: string;
  run(run: TransferRun): Promise<void>;
}

/** The steps of one direction: `prepare` and then `move` while the transfer is `preparing`, `settle` once it moved. */
export interface TransferPlan {
  prepare: readonly TransferStep[];
  /**
   * Moves the project and writes the state `settling` with `attempts` 0 in one commit, so what follows the move has
   * attempts of its own. One that leaves the transfer `preparing` is asked again after a pause.
   */
  move?: TransferStep;
  settle: readonly TransferStep[];
}

/**
 * `itemOut` is the plan of an `item` transfer that leaves a space for its person's tenant, `itemBetween` of one that
 * goes from a space into another, `item` of one that goes into a space from the person's tenant.
 */
export type TransferSteps = Readonly<Record<TransferDirection | "itemOut" | "itemBetween", TransferPlan>>;

/** The project's name as the name of its space: trimmed, cut to the limit, and the neutral word when it has none. */
async function spaceNameOf(projectName: unknown, locale: SupportedLocale): Promise<string> {
  const name = spaceNameOfProject(projectName);
  if (name !== "") return name;
  const catalogs = await loadModuleCatalogs(new URL("../seed/systemDatabasesModuleManifest.js", import.meta.url).href);
  return resolveCatalogLabel(null, catalogs[toManifestLocale(locale)], catalogs.en, "database.projects.name");
}

/**
 * Gives the space of a share its profile, databases and time zone, each read in the owner's personal tenant. Profile and
 * seed are one commit, so a run that finds the space seeded changes nothing. The space stays `provisioning`.
 */
export const completeSpace: TransferStep = {
  name: "completeSpace",
  async run({ pool, transfer, hold, progress }) {
    const source = await runInTenant(transfer.personalTenantId, () =>
      withTransaction(pool, async (client) => {
        const projects = await databasesStore.getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
        const project = projects ? await itemsStore.getItemById(client, projects.id, transfer.projectItemId) : null;
        if (!project || project.deletedAt) throw new TransferFailedError("project_unavailable");
        const owner = await getUserById(client, transfer.ownerUserId);
        if (!owner) throw new Error("The transfer's owner does not exist");
        if (!isSupportedLocale(owner.locale)) throw new Error("Unknown value in column users.locale");
        return {
          projectName: project.properties.name,
          locale: owner.locale,
          timezone: await getSystemTimezone(client),
        };
      }),
    );
    const outcome = await provisionTenant(pool, transfer.spaceTenantId, {
      spaceProfile: { name: await spaceNameOf(source.projectName, source.locale), locale: source.locale },
      spaceTimezone: source.timezone,
      beforeSeed: hold,
    });
    if (outcome === "created") await progress();
  },
};

/** The content that goes into the space as it is now, read without locks; the move reads it again. */
async function readSharedSet({ pool, transfer }: TransferRun): Promise<ProjectSet> {
  const facts = await readTransferFacts(pool, transfer);
  return runInTenant(transfer.personalTenantId, () =>
    withTransaction(pool, async (client) => {
      const moving = await readTransferSet(client, transfer, facts, TRANSFER_PARTS);
      if (!moving) throw new TransferFailedError("project_unavailable");
      return moving.set;
    }),
  );
}

/**
 * Ends the transfer for an Event that stands in the way, at once for one that waits for a sign-in, which no wait ends.
 */
async function refuseEventsInTheWay({ pool, transfer }: TransferRun, set: ProjectSet): Promise<void> {
  const blocked = await runInTenant(transfer.personalTenantId, () =>
    withTransaction(pool, (client) => readEventsInTheWay(client, set.schema, set.itemIds)),
  );
  if (blocked) throw new TransferFailedError(blockedCode(blocked));
}

/** Nothing of an item is prepared into a space its person can no longer write to; the move checks this again. */
async function requireWriterOfSpace({ pool, transfer }: TransferRun): Promise<void> {
  const role = await runInTenant(transfer.personalTenantId, () =>
    withTransaction(pool, (client) => lockSharing(client, transfer.spaceTenantId, transfer.ownerUserId)),
  );
  if (role !== "owner" && role !== "editor") throw new TransferFailedError("space_closed");
}

/** Copies the files and prepares the pages of what moves, which stays usable meanwhile. */
export const prepareShareContent: TransferStep = {
  name: "prepareShareContent",
  async run(run) {
    if (run.transfer.direction === "item") await requireWriterOfSpace(run);
    let set: ProjectSet;
    try {
      set = await readSharedSet(run);
      await refuseEventsInTheWay(run, set);
    } catch (error) {
      if (error instanceof ConflictError && error.code === "project_not_shareable") {
        throw new TransferFailedError("project_not_shareable", { cause: error });
      }
      throw error;
    }
    const tenants = { sourceTenantId: run.transfer.personalTenantId, targetTenantId: run.transfer.spaceTenantId };
    await copyBlobs(run, tenants, blobOwnerIds(set));
    await preparePagesOfShare(run, set);
  },
};

/**
 * Deletes the files the move left without a row, then forgets what was prepared. A share keeps the list of its pages,
 * from which the return knows which originals lost their item in the space.
 */
export const settleTransferFiles: TransferStep = {
  name: "settleTransferFiles",
  async run({ pool, transfer, hold, storage }) {
    await settleBlobs(pool, transfer, storage, hold);
    if (transfer.direction !== "return" && !isWayOut(transfer)) return;
    await runInTenant(transfer.personalTenantId, () =>
      withTransaction(pool, async (client) => {
        await hold(client);
        await deletePreparedPages(client, transfer.id);
      }),
    );
  },
};

export const TRANSFER_STEPS: TransferSteps = {
  share: {
    prepare: [completeSpace, prepareShareContent],
    move: moveIntoSpace,
    settle: [
      sendShareInvitations,
      queueSearchAfterShare,
      shareProjectMail,
      settleTransferFiles,
      shareProjectHealthRecords,
    ],
  },
  item: {
    prepare: [prepareShareContent],
    move: moveIntoSpace,
    settle: [queueSearchAfterShare, shareProjectMail, settleTransferFiles, shareProjectHealthRecords],
  },
  itemOut: {
    prepare: [fetchLeavingKeptBodies, prepareLeavingContent],
    move: moveOutOfSpace,
    settle: [queueSearchAfterReturn, removeLeftMemberMailLinks, settleTransferFiles],
  },
  itemBetween: {
    prepare: [settleTakeOutsBetween, fetchKeptBodiesBetween, prepareContentBetween],
    move: moveBetweenTwoSpaces,
    settle: [queueSearchAfterShare, removeMemberMailLinksBetween, settleTransferFiles, shareProjectHealthRecords],
  },
  return: {
    prepare: [fetchKeptBodies, prepareReturnContent],
    move: moveBackFromSpace,
    settle: [tellRemovedMembers, queueSearchAfterReturn, removeMemberMailLinks, settleTransferFiles],
  },
};
