import type { ChokePoint, CollectionMetadataResolver } from "@alldots/data";
import type { Pool } from "pg";
import {
  ApprovalRequiredError,
  ChokePointError,
  createChokePoint,
  generatePermissionManifest,
  findSpaceHandoffCaller,
  getAgentRun,
  holdsDraftQuotingKeptMail,
  idsNamedIn,
  inProjectTenant,
  markRunReadSharedText,
  markSharedJson,
  readItemPatchChangeMetadata,
  runsInSharedProject,
  resolvePageOwner,
  sensitiveSourceDatabaseIdsByItem,
  withTransaction,
  buildRecordedItemChanges,
  recordPageEdits,
  type RecordedRelationSet,
  recordedOperationChanges,
  type RecordedPageEdit,
} from "@alldots/data";
import type { ModuleRegistry } from "@alldots/module-registry";
import {
  GENERIC_OPERATION_NAMES,
  CAPABILITY_IDS,
  type AuthenticatedActor,
  type CapabilityId,
  type GenericOperationName,
  type SempRecordedChange,
} from "@alldots/shared";
import { createGenericOperationGateway, type GenericOperationGateway } from "@alldots/application";
import { logger } from "../../logger.js";
import { invokeForChat, type ChatAnswer, type ChatOperationContext } from "./chatOperations.js";
import type { ToolResultChange } from "../../toolEventPayload.js";

/** Shaped like a pi-agent-core `tool_result` payload. */
export interface GenericOperationAgentToolResult {
  error: boolean;
  result: string;
  approvalRequestId?: string;
  /** Set only for a failure with a `ChokePointError`. */
  errorCode?: string;
  /** Per-property changes of a successful `item.patch`. */
  changes?: ToolResultChange[];
  /** What the call wrote, for the reply's change cards. */
  edits?: SempRecordedChange[];
  /** Kept by the run history when it redacts a sensitive database's result text. */
  createdItemId?: string;
  /**
   * Set when a content-bearing operation answered with content of a sensitive database: the run history stores the
   * result redacted (`sensitiveToolResult.ts`).
   */
  sensitive?: true;
}

export const TOOL_CHANGE_VALUE_MAX_LENGTH = 200;

function boundValue(value: unknown): unknown {
  if (typeof value === "string") {
    return value.length > TOOL_CHANGE_VALUE_MAX_LENGTH ? value.slice(0, TOOL_CHANGE_VALUE_MAX_LENGTH) : value;
  }
  if (typeof value === "object" && value !== null) {
    const json = JSON.stringify(value);
    return json.length > TOOL_CHANGE_VALUE_MAX_LENGTH ? json.slice(0, TOOL_CHANGE_VALUE_MAX_LENGTH) : value;
  }
  return value;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An answer id that is no uuid names no stored item. */
function isItemId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `changes` for a successful `item.patch`, from the operation's `previous` values (read in its write transaction) and
 * the call's `properties`. A `longText` property keeps only its key; a key without a previous value has no `before`.
 */
function buildPatchChanges(output: unknown, args: unknown): ToolResultChange[] | undefined {
  if (!isRecord(output) || !isRecord(args) || !isRecord(args.properties)) return undefined;
  const patched = args.properties;
  const previous = isRecord(output.previous) ? output.previous : {};
  const keys = Object.keys(patched);
  if (keys.length === 0) return undefined;
  const eligibility = readItemPatchChangeMetadata(output);
  return keys.map((key): ToolResultChange => {
    if (eligibility?.get(key) !== true) return { key };
    return {
      key,
      ...(Object.hasOwn(previous, key) ? { before: boundValue(previous[key]) } : {}),
      after: boundValue(patched[key]),
    };
  });
}

function answeredItemId(output: unknown): string | undefined {
  return isRecord(output) && typeof output.id === "string" ? output.id : undefined;
}

/** The operations whose answer carries item, page or facet content; the others answer with structure or ids. */
const CONTENT_BEARING_OPERATIONS: ReadonlySet<GenericOperationName> = new Set<GenericOperationName>([
  "item.get",
  "item.create",
  "item.patch",
  "item.delete",
  "item.restore",
  "database.query",
  "view.query",
  "database.facets",
  "page.get",
]);

/**
 * Databases and item ids whose content an answer carries (answered items and expanded relation targets); `unresolved`
 * when some content cannot be tied to a database.
 */
interface AnswerDatabases {
  ids: Set<string>;
  itemIds: Set<string>;
  unresolved: boolean;
}

/** By property key; `undefined` when the config names no target. */
async function relationTargetDatabases(
  chokePoint: ChokePoint,
  databaseId: string,
): Promise<Map<string, string | undefined>> {
  const targets = new Map<string, string | undefined>();
  for (const property of await chokePoint.listProperties(databaseId)) {
    if (property.type !== "relation") continue;
    const target = property.config.targetDatabaseId;
    targets.set(property.key, typeof target === "string" ? target : undefined);
  }
  return targets;
}

/**
 * The databases whose content an answer carries: each answered item's database, each expanded relation target's
 * database (a hidden target `{ id, hidden: true }` carries no content), and the target database of each relation
 * projected on such a target, whose reduced entries carry no database id (their ids are collected instead). Anything
 * not tied to a known database is `unresolved`.
 */
async function answerDatabases(chokePoint: ChokePoint, output: unknown): Promise<AnswerDatabases> {
  const answer: AnswerDatabases = { ids: new Set(), itemIds: new Set(), unresolved: false };
  if (!isRecord(output)) return answer;
  const items: unknown[] = Array.isArray(output.items) ? output.items : [output];
  for (const item of items) {
    if (!isRecord(item)) continue;
    if (typeof item.databaseId === "string") answer.ids.add(item.databaseId);
    if (isItemId(item.id)) answer.itemIds.add(item.id);
    if (item.relations === undefined) continue;
    if (!isRecord(item.relations)) {
      answer.unresolved = true;
      continue;
    }
    for (const targets of Object.values(item.relations)) {
      if (!Array.isArray(targets)) {
        answer.unresolved = true;
        continue;
      }
      for (const target of targets) {
        if (!isRecord(target)) {
          answer.unresolved = true;
        } else if (target.hidden === true) {
          continue;
        } else if (typeof target.databaseId !== "string") {
          answer.unresolved = true;
        } else {
          answer.ids.add(target.databaseId);
          if (isItemId(target.id)) answer.itemIds.add(target.id);
          await addProjectedRelationDatabases(chokePoint, target.databaseId, target.properties, answer);
        }
      }
    }
  }
  return answer;
}

async function addProjectedRelationDatabases(
  chokePoint: ChokePoint,
  databaseId: string,
  properties: unknown,
  answer: AnswerDatabases,
): Promise<void> {
  if (!isRecord(properties)) return;
  const withContent = Object.entries(properties).filter(
    ([, value]) => Array.isArray(value) && value.some((entry) => isRecord(entry) && entry.hidden !== true),
  );
  if (withContent.length === 0) return;
  const relationTargets = await relationTargetDatabases(chokePoint, databaseId);
  for (const [key, entries] of withContent) {
    if (!relationTargets.has(key)) continue;
    const targetDatabaseId = relationTargets.get(key);
    if (targetDatabaseId === undefined) answer.unresolved = true;
    else answer.ids.add(targetDatabaseId);
    // Reduced entries carry titles of items that may inherit sensitivity, so their ids are collected too.
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (isRecord(entry) && entry.hidden !== true && isItemId(entry.id)) answer.itemIds.add(entry.id);
    }
  }
}

/** A curated view belongs to no database. */
async function queriedDatabaseId(
  chokePoint: ChokePoint,
  operation: GenericOperationName,
  args: unknown,
): Promise<string | undefined> {
  if (!isRecord(args)) return undefined;
  if (operation === "database.query" || operation === "database.facets") {
    return typeof args.databaseId === "string" ? args.databaseId : undefined;
  }
  if (operation === "view.query" && typeof args.viewId === "string") {
    return (await chokePoint.getView(args.viewId))?.databaseId ?? undefined;
  }
  return undefined;
}

/**
 * A relation or path facet lists items of its target database, which can be a sensitive one although the faceted
 * database is not: the target of a relation facet, and the second hop's target of a path facet.
 */
async function addFacetTargetDatabases(chokePoint: ChokePoint, args: unknown, answer: AnswerDatabases): Promise<void> {
  if (!isRecord(args) || typeof args.databaseId !== "string" || !Array.isArray(args.facets)) return;
  const firstHops = await relationTargetDatabases(chokePoint, args.databaseId);
  for (const facet of args.facets) {
    if (typeof facet === "string") {
      if (!firstHops.has(facet)) continue;
      const target = firstHops.get(facet);
      if (target === undefined) answer.unresolved = true;
      else answer.ids.add(target);
    } else if (isRecord(facet) && Array.isArray(facet.path)) {
      const path: unknown[] = facet.path;
      const [first, second] = path;
      const firstTarget = typeof first === "string" ? firstHops.get(first) : undefined;
      if (typeof second !== "string" || firstTarget === undefined) {
        answer.unresolved = true;
        continue;
      }
      const secondTarget = (await relationTargetDatabases(chokePoint, firstTarget)).get(second);
      if (secondTarget === undefined) answer.unresolved = true;
      else answer.ids.add(secondTarget);
    }
  }
}

/**
 * A page belongs to the database of its root host item (a subpage to its host's), whose sensitivity, or the
 * inherited sensitivity of the host item, decides the page's.
 */
async function addPageOwner(pool: Pool, args: unknown, answer: AnswerDatabases): Promise<void> {
  if (!isRecord(args) || !isItemId(args.itemId)) {
    answer.unresolved = true;
    return;
  }
  const itemId = args.itemId;
  const pageOwner = await withTransaction(pool, (client) => resolvePageOwner(client, itemId));
  answer.ids.add(pageOwner.databaseId);
  answer.itemIds.add(pageOwner.hostItemId);
}

/**
 * Whether a successful answer is sensitive: the operation is content-bearing and a database it answered with, queried
 * or expanded has `sensitive = true`, or an item it carries inherits sensitivity (a Files, Transcripts or Inbox item
 * linked to a sensitive database), regardless of the project's access there. An unresolvable database counts as
 * sensitive, so a doubtful answer is never stored in full.
 */
async function isSensitiveAnswer(
  chokePoint: ChokePoint,
  pool: Pool,
  operation: GenericOperationName,
  args: unknown,
  output: unknown,
): Promise<boolean> {
  if (!CONTENT_BEARING_OPERATIONS.has(operation)) return false;
  const queried = await queriedDatabaseId(chokePoint, operation, args);
  const answer = await answerDatabases(chokePoint, output);
  if (operation === "database.facets") await addFacetTargetDatabases(chokePoint, args, answer);
  if (operation === "page.get") await addPageOwner(pool, args, answer);
  if (answer.unresolved) return true;
  if (queried !== undefined) answer.ids.add(queried);
  for (const databaseId of answer.ids) {
    const database = await chokePoint.getDatabase(databaseId);
    if (database === null || database.sensitive) return true;
  }
  if (answer.itemIds.size === 0) return false;
  const linked = await withTransaction(pool, (client) => sensitiveSourceDatabaseIdsByItem(client, [...answer.itemIds]));
  return linked.size > 0;
}

/**
 * For a call that already succeeded (an `item.patch` has committed): when the flag cannot be read, the answer is
 * treated as sensitive rather than the call failed. The log names the operation, run and error class, never the answer.
 */
async function markSensitiveAnswer(
  chokePoint: ChokePoint,
  pool: Pool,
  operation: GenericOperationName,
  args: unknown,
  output: unknown,
  currentRunId: string,
): Promise<boolean> {
  try {
    return await isSensitiveAnswer(chokePoint, pool, operation, args, output);
  } catch (err) {
    logger.error(
      { operation, agentRunId: currentRunId, errorName: err instanceof Error ? err.name : typeof err },
      "Could not read whether an agent tool answer is sensitive; treating it as sensitive",
    );
    return true;
  }
}

export type GenericOperationAgentTool = (
  currentRunId: string,
  args: unknown,
  /**
   * `reason` is removed from `args` by the caller and reaches only the approval request; `toolCallId` is stored on it.
   */
  options?: { reason?: string; toolCallId?: string },
) => Promise<GenericOperationAgentToolResult>;

interface AgentContext {
  actor: AuthenticatedActor;
  grantedCapabilities: Set<CapabilityId>;
  /** The person of the chat the run is on, `null` for a run that is on none. */
  chatUserId: string | null;
}

/**
 * Resolves actor and capabilities strictly from the persisted `agent_run` row, never from tool arguments. A missing run
 * or one without project context resolves to `null`, which callers turn into `owner_violation` before any check.
 */
async function resolveAgentContext(
  pool: Pool,
  moduleRegistry: ModuleRegistry | undefined,
  currentRunId: string,
): Promise<AgentContext | null> {
  const run = await getAgentRun(pool, currentRunId);
  const projectItemId = run?.projectItemId;
  if (!run || !projectItemId) return null;

  const { manifest, caller } = await withTransaction(pool, async (client) => ({
    manifest: await generatePermissionManifest(client, projectItemId, { moduleRegistry }),
    caller: await findSpaceHandoffCaller(client, currentRunId),
  }));

  return {
    actor: {
      userId: run.actorUserId,
      runId: run.id,
      agentProjectItemId: projectItemId,
      ...(caller === null ? {} : { requestedByUserId: caller.userId }),
    },
    grantedCapabilities: new Set(
      CAPABILITY_IDS.filter((capability) => manifest.grantedCapabilities.includes(capability)),
    ),
    chatUserId: caller?.userId ?? null,
  };
}

/**
 * The tool call itself succeeds (`error: false`) so the turn completes normally, though the operation was deferred to a
 * human.
 */
function pendingApprovalResult(
  err: ApprovalRequiredError,
  operation: GenericOperationName,
): GenericOperationAgentToolResult {
  return {
    error: false,
    result: `Operation '${operation}' requires human approval before it can run. Approval request ${err.details.approvalRequestId} has been created and is awaiting a decision; this call has not been executed.`,
    approvalRequestId: err.details.approvalRequestId,
  };
}

function toolResultFromError(err: unknown, operation: GenericOperationName): GenericOperationAgentToolResult {
  if (err instanceof ApprovalRequiredError) return pendingApprovalResult(err, operation);
  if (err instanceof ChokePointError)
    return { error: true, result: `${err.code}: ${err.message}`, errorCode: err.code };
  return { error: true, result: err instanceof Error ? err.message : String(err) };
}

/** Whether one of the tenants' answers is content of a sensitive database, each decided in its own tenant. */
async function isSensitiveChatAnswer(
  chokePoint: ChokePoint,
  pool: Pool,
  operation: GenericOperationName,
  userId: string,
  answer: ChatAnswer,
  currentRunId: string,
): Promise<boolean> {
  for (const { project, args, output } of answer.answers) {
    const mark = () => markSensitiveAnswer(chokePoint, pool, operation, args, output, currentRunId);
    if (await (project === null ? mark() : inProjectTenant(userId, project, mark))) return true;
  }
  return false;
}

/** Whether an answer of the person's own tenant names a draft that quotes mail of a shared project. */
async function quotesKeptMail(pool: Pool, answer: ChatAnswer): Promise<boolean> {
  const named = answer.answers.filter(({ project }) => project === null).map(({ output }) => JSON.stringify(output));
  return holdsDraftQuotingKeptMail(pool, idsNamedIn(named.join(" ")));
}

/** The text of an answer as the model reads it: marked as a whole when it holds text of others. */
async function answerText(pool: Pool, runId: string, json: string, shared: boolean): Promise<string> {
  if (!shared) return json;
  await markRunReadSharedText(pool, runId);
  return markSharedJson(json);
}

/** The writes that can succeed without changing anything, whose empty record says so. */
const MAY_CHANGE_NOTHING: ReadonlySet<GenericOperationName> = new Set<GenericOperationName>([
  "item.patch",
  "relation.put",
  "relation.set",
  "relation.delete",
]);

/**
 * The entries the call leaves on the reply, each answer read in its own tenant. The write has committed, so a failed
 * read of it, answered with `null`, costs the reply its revert and not the call its success.
 */
async function recordedChangesOf(
  pool: Pool,
  operation: GenericOperationName,
  userId: string | null,
  answer: ChatAnswer,
  {
    pages,
    relationSets,
    brought,
  }: {
    pages: readonly RecordedPageEdit[];
    relationSets: readonly RecordedRelationSet[];
    brought: readonly string[];
  },
  currentRunId: string,
): Promise<SempRecordedChange[] | null> {
  try {
    const items: SempRecordedChange[] = [];
    for (const { project, args, output } of answer.answers) {
      const build = () =>
        withTransaction(pool, (client) => buildRecordedItemChanges(client, operation, args, output, brought));
      items.push(...(await (project === null || userId === null ? build() : inProjectTenant(userId, project, build))));
    }
    return recordedOperationChanges(operation, items, pages, relationSets);
  } catch (err) {
    logger.error(
      { operation, runId: currentRunId, errorName: err instanceof Error ? err.name : typeof err },
      "What a tool call changed could not be recorded",
    );
    return null;
  }
}

function createTool(
  gateway: GenericOperationGateway,
  chokePoint: ChokePoint,
  pool: Pool,
  moduleRegistry: ModuleRegistry | undefined,
  operation: GenericOperationName,
): GenericOperationAgentTool {
  return async function invoke(currentRunId, args, options) {
    let chat: ChatOperationContext | undefined;
    try {
      const context = await resolveAgentContext(pool, moduleRegistry, currentRunId);
      if (!context) {
        return { error: true, result: "owner_violation: no persisted run context for this agent tool call" };
      }
      const { actor, grantedCapabilities, chatUserId } = context;
      if (chatUserId !== null) chat = { userId: chatUserId, runId: currentRunId, reachedProject: false };
      const chatContext = chat;
      const { result: answer, ...recorded } = await recordPageEdits(async (): Promise<ChatAnswer> => {
        if (chatContext === undefined) {
          const output = await gateway.invoke(operation, actor, grantedCapabilities, args ?? {}, options);
          return { output, answers: [{ project: null, args, output }], namesProjects: false };
        }
        return invokeForChat(pool, gateway, chatContext, {
          operation,
          actor,
          capabilities: grantedCapabilities,
          args: args ?? {},
          options,
        });
      });
      const { output } = answer;
      const edits = await recordedChangesOf(pool, operation, chatUserId, answer, recorded, currentRunId);
      const changes = operation === "item.patch" ? buildPatchChanges(output, args) : undefined;
      const createdItemId = operation === "item.create" ? answeredItemId(output) : undefined;
      const sensitive =
        chatUserId === null
          ? await markSensitiveAnswer(chokePoint, pool, operation, args, output, currentRunId)
          : await isSensitiveChatAnswer(chokePoint, pool, operation, chatUserId, answer, currentRunId);
      const shared =
        chat?.reachedProject === true ||
        answer.namesProjects ||
        (await runsInSharedProject(pool)) ||
        (await quotesKeptMail(pool, answer));
      return {
        error: false,
        result: await answerText(pool, currentRunId, JSON.stringify(output), shared),
        ...(changes ? { changes } : {}),
        ...(createdItemId ? { createdItemId } : {}),
        ...(edits !== null && (edits.length > 0 || MAY_CHANGE_NOTHING.has(operation)) ? { edits } : {}),
        ...(sensitive ? { sensitive: true as const } : {}),
      };
    } catch (err) {
      const failure = toolResultFromError(err, operation);
      // A refusal of a shared project can quote what it holds.
      const shared = chat?.reachedProject === true || (await runsInSharedProject(pool));
      if (!shared || failure.approvalRequestId !== undefined) return failure;
      return { ...failure, result: await answerText(pool, currentRunId, failure.result, true) };
    }
  };
}

/**
 * One AgentTool per generic operation, named after the operation (MCP prefixes the same names `alldots.`). Both
 * dispatch through `createGenericOperationGateway(pool, resolver)`, the single path into the catalog's business logic
 * in this process.
 *
 * A REST-only operation (`REST_ONLY_OPERATION_NAMES`) gets a tool here too, but the gateway lists it for no run and
 * refuses calls to it as unknown.
 *
 * `listGrantedGenericOperationAgentTools` is the discovery counterpart. Every tool re-checks the grant on each call, so
 * a stale or wrongly filtered catalog can never become a bypass.
 */
export function createGenericOperationAgentTools(
  pool: Pool,
  moduleRegistry: ModuleRegistry | undefined,
  resolver: CollectionMetadataResolver,
): Record<GenericOperationName, GenericOperationAgentTool> {
  const gateway = createGenericOperationGateway(pool, resolver);
  const chokePoint = createChokePoint(pool);
  const tools = {} as Record<GenericOperationName, GenericOperationAgentTool>;
  for (const operation of GENERIC_OPERATION_NAMES) {
    tools[operation] = createTool(gateway, chokePoint, pool, moduleRegistry, operation);
  }
  return tools;
}

/** Operations whose capability is not granted are absent, not listed as forbidden. */
export async function listGrantedGenericOperationAgentTools(
  pool: Pool,
  moduleRegistry: ModuleRegistry | undefined,
  currentRunId: string,
  resolver: CollectionMetadataResolver,
): Promise<GenericOperationName[]> {
  const context = await resolveAgentContext(pool, moduleRegistry, currentRunId);
  if (!context) return [];
  return createGenericOperationGateway(pool, resolver).listOperations(context.grantedCapabilities);
}
