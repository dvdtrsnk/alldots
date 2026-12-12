import type { PoolClient } from "pg";
import { listClosedAppModuleDatabaseIds } from "../appModules/closedAppModuleDatabases.js";
import * as databasesStore from "../chokePoint/databasesStore.js";
import { ALLDOTS_READ_ONLY_MODULE_IDS, PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import type { ProposalStep } from "./inboxTickAction.js";
import { INBOX_TYPE_TARGET_DATABASES } from "./inboxTypeTargets.js";

/**
 * One step as the model names it: `database` is a module id from the writable target catalog (`create`); `itemId`
 * an existing item (`update`, `link`); `alias` the local name later operations use as a relation target.
 */
export interface ProposalComputationOperation {
  op: "create" | "update" | "link";
  database?: string;
  itemId?: string;
  alias?: string;
  properties?: Record<string, unknown>;
  relations?: Record<string, Array<string | { alias: string }>>;
  /**
   * Set only by the duplicate step on the `update` of an existing company or person, making it the primary step. Not
   * in the model's answer schema and not copied into the stored step.
   */
  primary?: true;
}

export const MAX_PROPOSAL_OPERATIONS = 6;

export interface WritableProposalTarget {
  moduleId: string;
  databaseId: string;
  name: string;
}

/**
 * The non-archived system databases a proposal may write to (the Inbox's own are read-only for it), without the
 * databases of a disabled app module.
 */
export async function listWritableProposalTargets(client: PoolClient): Promise<WritableProposalTarget[]> {
  const closed = await listClosedAppModuleDatabaseIds(client, { lock: "" });
  const databases = await databasesStore.listAllDatabases(client);
  return databases.flatMap((database) =>
    database.system &&
    database.ownerModuleId &&
    !closed.has(database.id) &&
    database.ownerModuleId !== PROCESSING_PROPOSALS_MODULE_ID &&
    !ALLDOTS_READ_ONLY_MODULE_IDS.includes(database.ownerModuleId)
      ? [{ moduleId: database.ownerModuleId, databaseId: database.id, name: database.name ?? database.ownerModuleId }]
      : [],
  );
}

/**
 * The module ids of the Inbox target databases (`INBOX_TYPE_TARGET_DATABASES`) that belong to a disabled app module.
 * An Inbox type naming one is no choice for recognition.
 */
export async function listClosedInboxTargetKeys(client: PoolClient): Promise<ReadonlySet<string>> {
  const closed = await listClosedAppModuleDatabaseIds(client, { lock: "" });
  const targets = await databasesStore.getDatabasesByModuleIds(client, INBOX_TYPE_TARGET_DATABASES);
  return new Set([...targets].flatMap(([moduleId, database]) => (closed.has(database.id) ? [moduleId] : [])));
}

/**
 * The direct targets the recognition model is told it may name: `INBOX_TYPE_TARGET_DATABASES` without the databases of a
 * disabled app module. A candidate that names one anyway is still read, and the card then asks for a clarification.
 */
export async function listOpenRecognitionTargets(client: PoolClient): Promise<string[]> {
  const closed = await listClosedInboxTargetKeys(client);
  return INBOX_TYPE_TARGET_DATABASES.filter((target) => !closed.has(target));
}

/**
 * Builds multi-step envelope steps: refs are the aliases (or `op<n>`); the primary is the operation marked `primary`,
 * else the first `create` into the type's target, else the first operation (which validation then rejects).
 */
export function buildProposalSteps(
  operations: ProposalComputationOperation[],
  targetModuleId: string | undefined,
): ProposalStep[] {
  const refs = operations.map((operation, index) => operation.alias ?? `op${index + 1}`);
  const marked = operations.findIndex((operation) => operation.primary === true);
  const primaryIndex =
    marked >= 0
      ? marked
      : Math.max(
          0,
          operations.findIndex((operation) => operation.op === "create" && operation.database === targetModuleId),
        );
  return operations.map((operation, index) => {
    const step: ProposalStep = {
      ref: refs[index]!,
      op: operation.op,
      role: index === primaryIndex ? "primary" : "secondary",
    };
    if (operation.database !== undefined) step.databaseKey = operation.database;
    if (operation.itemId !== undefined) step.itemId = operation.itemId;
    if (operation.properties !== undefined) step.properties = operation.properties;
    if (operation.relations !== undefined) {
      step.relations = Object.fromEntries(
        Object.entries(operation.relations).map(([key, targets]) => [
          key,
          targets.map((target) => (typeof target === "string" ? target : { ref: target.alias })),
        ]),
      );
    }
    if (operation.op === "update") {
      step.after = {
        ...(step.properties ? { properties: step.properties } : {}),
        ...(step.relations ? { relations: step.relations } : {}),
      };
    }
    return step;
  });
}
