// The move of a shared project from its owner's personal tenant into the project's space, and the search work after it.
// The lock order is the one of docs/architecture/transactions-and-side-effects.md.
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { enqueueRemindersResync } from "../calendar/remindersResync.js";
import { lockTrashPurge } from "../chokePoint/itemTrash.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError } from "../errors.js";
import {
  listProposalsNamingItems,
  lockProposalsNamingItems,
  settleProposalsOfSharedProject,
} from "../inbox/proposalReferenceInvalidation.js";
import { lockProjectTreeShared } from "../projects/projectTree.js";
import { enqueueItemSearchReindex, enqueueTenantSearchReindex } from "../search/itemSearchFanout.js";
import { publishSyncReset } from "../sync/syncChangeLog.js";
import { lockTaskTreeShared } from "../tasks/taskTree.js";
import { publishSpaceActivated } from "../tenancy/membershipSignal.js";
import { setSpaceProject } from "../tenancy/spaceProfilesStore.js";
import { transitionTenantStatus } from "../tenancy/tenantsStore.js";
import { listCopies } from "./copiesStore.js";
import { logger } from "./logger.js";
import { moveBetweenOwnTenants, type TransferHalf } from "./moveBetweenOwnTenants.js";
import { readEventsInTheWay } from "./parts/eventKinds.js";
import type { PartInsert } from "./parts/part.js";
import { listOwnEndsOfSpaceLinks } from "./personalSpaceLinksStore.js";
import { isSameSet, readProjectSet, type ProjectSet } from "./projectSet.js";
import { planSharedHealthRecords } from "./sharedHealthRecords/lifecycle.js";
import { readSystemSchema, type SystemSchema } from "./systemSchema.js";
import { assignMovedTasks } from "./assignMovedTasks.js";
import { TRANSFER_PARTS } from "./transferParts.js";
import { enqueueProjectTransfer } from "./transferQueue.js";
import { NotPreparedError } from "./transferStorage.js";
import type { TransferRun, TransferStep } from "./transferSteps.js";
import { blockedCode, settleTransfer, TransferFailedError } from "./transferStore.js";
import { listUnclassified, listUnclassifiedTasks } from "./transferTables.js";

/** How often in one run the move starts anew because the project changed while its rows were being locked. */
const SET_ATTEMPTS = 3;
/** So many documents of the owner's tenant are queued in one transaction. */
const SEARCH_BATCH = 500;

/** The project's content changed between the first read and the locks. */
class ProjectSetChangedError extends Error {
  constructor() {
    super("The project changed while its rows were being locked");
    this.name = "ProjectSetChangedError";
  }
}

/**
 * Moves the project, makes its space `active` and the transfer `settling`, all in one transaction. A project with
 * content no part can move ends the transfer, and so does one in the trash; an owner whose account is not active leaves
 * the transfer `preparing`.
 */
export const moveIntoSpace: TransferStep = {
  name: "moveIntoSpace",
  async run(run) {
    const target = await runInTenant(run.transfer.spaceTenantId, () => withTransaction(run.pool, readTargetSchema));
    for (let attempt = 1; ; attempt += 1) {
      try {
        await moveOnce(run, target);
        return;
      } catch (error) {
        // The transfer stays `preparing`; the job prepares what is missing and comes again.
        if (error instanceof NotPreparedError) {
          logger.info({ transferId: run.transfer.id, errorName: error.name }, "Project is not prepared for its move");
          return;
        }
        if (error instanceof ProjectSetChangedError && attempt < SET_ATTEMPTS) continue;
        if (error instanceof ConflictError && error.code === "project_not_shareable") {
          logger.info({ transferId: run.transfer.id, details: error.details }, "Project cannot be shared yet");
          throw new TransferFailedError("project_not_shareable", { cause: error });
        }
        throw error;
      }
    }
  },
};

/** The space's own schema, once every table and job of this version is known to the move. */
async function readTargetSchema(client: PoolClient): Promise<SystemSchema> {
  const unknown = [...(await listUnclassified(client)), ...listUnclassifiedTasks()];
  if (unknown.length > 0) throw new Error(`The move of a project does not know: ${unknown.join(", ")}`);
  return readSystemSchema(client);
}

async function moveOnce({ pool, transfer, hold }: TransferRun, target: SystemSchema): Promise<void> {
  await moveBetweenOwnTenants(pool, transfer.id, {
    readHalf: async (half) => {
      await hold(half.client);
      const { set, cardIds } = await lockProject(half);
      // Reads the items' names, so before they are gone.
      await settleProposalsOfSharedProject(half.client, cardIds, set.itemIds, half.transfer.spaceTenantId);
      // Reads the edges to the projects, so before a part turns them into the owner's pointers.
      const source = await readSystemSchema(half.client);
      await planSharedHealthRecords(half.client, source, half.transfer.spaceTenantId, set.itemIds);
      const inserts: PartInsert[] = [];
      for (const part of [...TRANSFER_PARTS].reverse()) inserts.unshift(await part.take(half, set, target));
      for (const part of TRANSFER_PARTS) await part.release?.(half);
      const copies = await readAllCopies(half);
      await publishSyncReset(half.client);
      await enqueueRemindersResync(half.client, half.transfer.personalTenantId);
      return { inserts, copies, itemIds: set.itemIds };
    },
    writeHalf: async (half, { inserts, copies, itemIds }) => {
      const { client, transfer: moving } = half;
      for (const insert of inserts) await insert(half, copies);
      await assignMovedTasks(client, itemIds, moving.ownerUserId);
      await setSpaceProject(client, moving.projectItemId);
      await transitionTenantStatus(client, moving.spaceTenantId, ["provisioning"], "active");
      await publishSpaceActivated(client, moving.spaceTenantId);
      await publishSyncReset(client);
      await enqueueRemindersResync(client, moving.spaceTenantId);
      // This run goes on with what is left; the job takes over at the end of its lease if it dies.
      await enqueueProjectTransfer(client, moving.id, { runAt: await settleTransfer(client, moving.id) });
    },
  });
}

/** Every copy of the space, by original, as the owner's tenant keeps it. */
async function readAllCopies({ client, transfer }: TransferHalf): Promise<Map<string, string>> {
  const copies = new Map<string, string>();
  for (const kind of ["person", "company", "file", "page"] as const) {
    for (const [original, copy] of await listCopies(client, transfer.spaceTenantId, kind)) copies.set(original, copy);
  }
  return copies;
}

/**
 * Locks everything the project consists of, then reads it again: nothing can join or leave it until the commit. The
 * edges are locked too, because one is removed without a lock on either item; the second read then misses it.
 */
async function lockProject({ client, transfer }: TransferHalf): Promise<{ set: ProjectSet; cardIds: string[] }> {
  await lockTrashPurge(client);
  const seen = await readProjectSet(client, transfer.projectItemId, TRANSFER_PARTS);
  if (!seen) throw new TransferFailedError("project_unavailable");
  for (const part of TRANSFER_PARTS) await part.guard?.(client, seen);
  const cardIds = await lockProposalsNamingItems(client, seen.itemIds);
  // Before the items, as a write of a select value locks its column.
  await client.query(
    `SELECT id FROM properties
      WHERE tenant_id = app_tenant_default() AND database_id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
    [seen.databaseIds],
  );
  await lockRows(client, "items", seen.itemIds);
  await lockRows(client, "databases", seen.databaseIds);
  await lockTaskTreeShared(client);
  await lockProjectTreeShared(client);
  await client.query(
    `SELECT id FROM item_relations
      WHERE tenant_id = app_tenant_default() AND (item_a = ANY($1::uuid[]) OR item_b = ANY($1::uuid[]))
      ORDER BY id FOR UPDATE`,
    [seen.itemIds],
  );
  const set = await readProjectSet(client, transfer.projectItemId, TRANSFER_PARTS);
  if (!set || !isSameSet(seen, set)) throw new ProjectSetChangedError();
  const blocked = await readEventsInTheWay(client, set.schema, set.itemIds);
  if (blocked) throw new TransferFailedError(blockedCode(blocked));
  const locked = new Set(cardIds);
  const named = await listProposalsNamingItems(client, set.itemIds);
  if (named.some((id) => !locked.has(id))) throw new ProjectSetChangedError();
  return { set, cardIds };
}

async function lockRows(client: PoolClient, table: "items" | "databases", ids: readonly string[]): Promise<void> {
  // The type of `table` is the closed list of what is interpolated.
  const result = await client.query(
    `SELECT id FROM ${table} WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
    [ids],
  );
  if (result.rowCount !== ids.length) throw new ProjectSetChangedError();
}

/**
 * Queues the search work of both tenants: every document of the space, and those of the owner that may have quoted a moved item.
 * It is no part of the move, since a queued document takes the tenant's search-flush lock, for which every write of an
 * edge waits.
 */
export const queueSearchAfterShare: TransferStep = {
  name: "queueSearchAfterShare",
  async run({ pool, transfer, hold, progress }) {
    await runInTenant(transfer.spaceTenantId, () =>
      withTransaction(pool, async (client) => {
        await hold(client);
        await enqueueTenantSearchReindex(client);
      }),
    );
    const itemIds = await runInTenant(transfer.personalTenantId, () =>
      listItemsThatLostAnEdge(pool, transfer.spaceTenantId),
    );
    for (let start = 0; start < itemIds.length; start += SEARCH_BATCH) {
      await runInTenant(transfer.personalTenantId, () =>
        withTransaction(pool, async (client) => {
          await hold(client);
          for (const itemId of itemIds.slice(start, start + SEARCH_BATCH)) {
            await enqueueItemSearchReindex(client, { kind: "item", itemId });
          }
        }),
      );
      await progress();
    }
  },
};

async function listItemsThatLostAnEdge(pool: Pool, spaceTenantId: string): Promise<string[]> {
  return withTransaction(pool, async (client) => {
    const people = await listCopies(client, spaceTenantId, "person");
    const companies = await listCopies(client, spaceTenantId, "company");
    const files = await listCopies(client, spaceTenantId, "file");
    const ends = await listOwnEndsOfSpaceLinks(client, spaceTenantId);
    return [...new Set([...people.keys(), ...companies.keys(), ...files.keys(), ...ends])].sort();
  });
}
