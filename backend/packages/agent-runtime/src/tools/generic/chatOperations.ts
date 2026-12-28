// A generic operation of a person's chat: it runs in the one tenant that holds what the call names, and a list or a
// search that names nothing of one tenant runs in each of the person's tenants in turn and merges the answers.
import type { Pool } from "pg";
import {
  chatPersonOf,
  getDatabaseByKey,
  getPropertyByKey,
  inChatPersonTenant,
  inProjectTenant,
  isItemAllowed,
  listProjectTenants,
  locateInTenants,
  nameAssignees,
  sensitiveSourceDatabaseIdsByItem,
  withCarriedReadAllowance,
  withTransaction,
  ChokePointError,
  ValidationError,
  createChokePoint,
  type ProjectTenant,
} from "@alldots/data";
import type { AuthenticatedActor, CapabilityId, GenericOperationName } from "@alldots/shared";
import type { ApprovalHome, GenericOperationGateway } from "@alldots/application";
import { logger } from "../../logger.js";

/** The most tenants one call of a list or a search reads. */
export const CHAT_TENANTS_PER_CALL = 20;

const CURSOR_PREFIX = "tenants:";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FAN_OUT_OPERATIONS: ReadonlySet<GenericOperationName> = new Set<GenericOperationName>([
  "database.query",
  "view.query",
  "database.facets",
  "item.count",
  "search",
]);

/** The arguments that name the item an operation is about. */
const SUBJECT_KEYS = ["itemId", "callerItemId", "pageItemId", "parentItemId"] as const;

const SCHEMA_KEYS = ["databaseId", "propertyId", "relationPropertyId", "viewId"] as const;

export interface ChatOperationContext {
  userId: string;
  runId: string;
  /** Set once the call has read or written in a shared project, also when it then fails. */
  reachedProject: boolean;
}

/** One tenant's answer of a call, `null` for the person's own. */
export interface TenantAnswer {
  project: ProjectTenant | null;
  /** The arguments as that tenant was asked. */
  args: unknown;
  output: unknown;
  /** The positions of the asked `items` that this tenant answered, when it could not be asked all of them. */
  answeredItems?: number[];
}

export interface ChatAnswer {
  output: unknown;
  /** The tenants that answered. */
  answers: TenantAnswer[];
  /** The names of shared projects, which a merged answer carries. */
  namesProjects: boolean;
}

export interface ChatCallOptions {
  reason?: string;
  toolCallId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function uuidsOf(value: unknown): string[] {
  if (typeof value === "string") return UUID_RE.test(value) ? [value.toLowerCase()] : [];
  return Array.isArray(value) ? value.flatMap(uuidsOf) : [];
}

/** The items a filter requires of every row: the relation values reached through `and` nodes alone. */
function requiredFilterItems(node: unknown): string[] {
  if (!isRecord(node)) return [];
  if (node.type === "and") return Array.isArray(node.nodes) ? node.nodes.flatMap(requiredFilterItems) : [];
  if (typeof node.type !== "string" || node.type.includes("not") || !node.type.startsWith("relation_")) return [];
  return uuidsOf(node.value);
}

interface NamedIds {
  subjects: string[];
  others: string[];
  schema: string[];
}

function namedIds(args: unknown): NamedIds {
  if (!isRecord(args)) return { subjects: [], others: [], schema: [] };
  const subjects = SUBJECT_KEYS.flatMap((key) => uuidsOf(args[key]));
  if (isRecord(args.parent)) subjects.push(...uuidsOf(args.parent.itemId));
  const others = uuidsOf(args.targetItemId);
  if (Array.isArray(args.relations)) {
    for (const relation of args.relations) {
      if (isRecord(relation)) others.push(...uuidsOf(relation.targetItemIds));
    }
  }
  const counted = Array.isArray(args.items) ? args.items.filter(isRecord) : [];
  for (const entry of [args, ...counted]) others.push(...requiredFilterItems(entry.filter));
  const schema = [args, ...counted].flatMap((entry) => SCHEMA_KEYS.flatMap((key) => uuidsOf(entry[key])));
  return { subjects, others, schema };
}

/** What the person's own databases, properties and views named in a call are told by. */
interface SchemaNames {
  /** `null` for a database without a key, which no other tenant has. */
  databases: Map<string, string | null>;
  properties: Map<string, { databaseKey: string; key: string }>;
  views: Map<string, { databaseKey: string; systemKey: string }>;
}

async function readSchemaNames(pool: Pool, ids: readonly string[]): Promise<SchemaNames> {
  const names: SchemaNames = { databases: new Map(), properties: new Map(), views: new Map() };
  const chokePoint = createChokePoint(pool);
  const keyOf = async (databaseId: string) => (await chokePoint.getDatabase(databaseId))?.key ?? null;
  for (const id of ids) {
    const database = await chokePoint.getDatabase(id);
    if (database) {
      names.databases.set(id, database.key ?? null);
      continue;
    }
    const property = await chokePoint.getProperty(id);
    if (property) {
      const databaseKey = await keyOf(property.databaseId);
      if (databaseKey !== null) names.properties.set(id, { databaseKey, key: property.key });
      continue;
    }
    const view = await chokePoint.getView(id);
    const systemKey = view?.config.systemKey;
    if (view?.databaseId && typeof systemKey === "string") {
      const databaseKey = await keyOf(view.databaseId);
      if (databaseKey !== null) names.views.set(id, { databaseKey, systemKey });
    }
  }
  return names;
}

/** `absent`: the tenant has nothing of what the call names. `unmatched`: it cannot be told there which it is. */
type Translation =
  { kind: "ready"; args: unknown; answeredItems?: number[] } | { kind: "absent" } | { kind: "unmatched" };

/**
 * `args` with the person's own databases, properties and views replaced by those of the tenant in scope with the same
 * keys. An id that is not one of the person's own is kept.
 */
async function translate(pool: Pool, names: SchemaNames, args: unknown): Promise<Translation> {
  if (!isRecord(args)) return { kind: "ready", args };
  const chokePoint = createChokePoint(pool);
  const databaseOf = (key: string) => withTransaction(pool, (client) => getDatabaseByKey(client, key));
  const replaced: Record<string, unknown> = { ...args };
  for (const [name, value] of Object.entries(args)) {
    if (typeof value !== "string") continue;
    const id = value.toLowerCase();
    if (name === "databaseId" && names.databases.has(id)) {
      const key = names.databases.get(id);
      const database = key ? await databaseOf(key) : null;
      if (!database) return { kind: "absent" };
      replaced[name] = database.id;
    } else if ((name === "propertyId" || name === "relationPropertyId") && names.properties.has(id)) {
      const { databaseKey, key } = names.properties.get(id)!;
      const database = await databaseOf(databaseKey);
      const property = database
        ? await withTransaction(pool, (client) => getPropertyByKey(client, database.id, key))
        : null;
      if (!property) return { kind: "absent" };
      replaced[name] = property.id;
    } else if (name === "viewId") {
      if (names.views.has(id)) {
        const { databaseKey, systemKey } = names.views.get(id)!;
        const database = await databaseOf(databaseKey);
        const view = database
          ? (await chokePoint.listViewsByDatabase(database.id)).find((entry) => entry.config.systemKey === systemKey)
          : undefined;
        if (!view) return { kind: "absent" };
        replaced[name] = view.id;
      } else if ((await chokePoint.getView(id)) === null) {
        // A view the person made is in their own tenant alone, and what it shows cannot be asked elsewhere.
        return { kind: "unmatched" };
      }
    }
  }
  if (Array.isArray(args.items)) {
    const entries = [];
    const positions: number[] = [];
    for (const [position, entry] of args.items.entries()) {
      const translated = await translate(pool, names, entry);
      if (translated.kind !== "ready") continue;
      entries.push(translated.args);
      positions.push(position);
    }
    if (entries.length === 0) return { kind: "absent" };
    replaced.items = entries;
    if (entries.length < args.items.length) return { kind: "ready", args: replaced, answeredItems: positions };
  }
  return { kind: "ready", args: replaced };
}

/** Where a fan-out goes on: a tenant still to read, and the cursor of the operation in it. */
interface Pending {
  tenant: string | null;
  cursor?: string;
}

function encodeCursor(pending: readonly Pending[]): string {
  return `${CURSOR_PREFIX}${Buffer.from(JSON.stringify(pending)).toString("base64url")}`;
}

function decodeCursor(cursor: string): Pending[] {
  const refused = () => new ValidationError("Unknown cursor", { field: "cursor" });
  if (!cursor.startsWith(CURSOR_PREFIX)) throw refused();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor.slice(CURSOR_PREFIX.length), "base64url").toString("utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) throw refused();
    throw error;
  }
  if (!Array.isArray(parsed)) throw refused();
  return parsed.map((entry): Pending => {
    if (!isRecord(entry) || (entry.tenant !== null && typeof entry.tenant !== "string")) throw refused();
    if (entry.cursor !== undefined && typeof entry.cursor !== "string") throw refused();
    return { tenant: entry.tenant, ...(entry.cursor === undefined ? {} : { cursor: entry.cursor }) };
  });
}

function namedRow(row: unknown, project: ProjectTenant | null): unknown {
  return project === null || !isRecord(row) ? row : { ...row, sharedProject: project.name };
}

interface Merged {
  output: unknown;
  /** The cursor of each tenant that has more. */
  more: Pending[];
}

function mergePages(answers: readonly TenantAnswer[]): Merged {
  const items: unknown[] = [];
  const more: Pending[] = [];
  let totalCount: number | undefined;
  for (const { project, output } of answers) {
    if (!isRecord(output)) continue;
    if (Array.isArray(output.items)) items.push(...output.items.map((row) => namedRow(row, project)));
    if (typeof output.totalCount === "number") totalCount = (totalCount ?? 0) + output.totalCount;
    if (typeof output.nextCursor === "string") {
      more.push({ tenant: project?.spaceId ?? null, cursor: output.nextCursor });
    }
  }
  return { output: { items, ...(totalCount === undefined ? {} : { totalCount }) }, more };
}

/** Each group holds the results of every tenant; a search of one type goes on in each tenant that has more. */
function mergeSearch(answers: readonly TenantAnswer[], oneType: boolean): Merged {
  const groups = new Map<string, { type: string; items: unknown[]; total: number; more?: true }>();
  const more: Pending[] = [];
  for (const { project, output } of answers) {
    if (!isRecord(output) || !Array.isArray(output.groups)) continue;
    for (const group of output.groups) {
      if (!isRecord(group) || typeof group.type !== "string" || !Array.isArray(group.items)) continue;
      const merged = groups.get(group.type) ?? { type: group.type, items: [], total: 0 };
      if (typeof group.total === "number") merged.total += group.total;
      merged.items.push(...group.items.map((row) => namedRow(row, project)));
      groups.set(group.type, merged);
      if (typeof group.nextCursor !== "string") continue;
      if (oneType) more.push({ tenant: project?.spaceId ?? null, cursor: group.nextCursor });
      else merged.more = true;
    }
  }
  return { output: { groups: [...groups.values()] }, more };
}

/** Counts and facets are not added up: each tenant's answer stands beside the project it is of. */
function listAnswers(answers: readonly TenantAnswer[]): Merged {
  return {
    output: {
      results: answers.map(({ project, output, answeredItems }) => ({
        ...(project === null ? {} : { sharedProject: project.name }),
        ...(answeredItems === undefined ? {} : { answeredItems }),
        answer: output,
      })),
    },
    more: [],
  };
}

export interface ChatOperationInput {
  operation: GenericOperationName;
  actor: AuthenticatedActor;
  capabilities: ReadonlySet<CapabilityId>;
  args: unknown;
  options: ChatCallOptions | undefined;
}

/** Runs a generic operation of the chat of `context` where it belongs. */
export async function invokeForChat(
  pool: Pool,
  gateway: GenericOperationGateway,
  context: ChatOperationContext,
  input: ChatOperationInput,
): Promise<ChatAnswer> {
  const { operation, actor, capabilities, args, options } = input;
  const projects = await listProjectTenants(pool, context.userId);
  const own = async (): Promise<ChatAnswer> => {
    const output = await gateway.invoke(operation, actor, capabilities, args, options);
    return { output, answers: [{ project: null, args, output }], namesProjects: false };
  };
  if (projects.length === 0) return own();

  const person = chatPersonOf(context.userId);
  const ids = namedIds(args);
  const located = await locateInTenants(pool, person, projects, [...ids.subjects, ...ids.others, ...ids.schema]);
  const tenantsOf = (named: readonly string[]) =>
    named.flatMap((id) => (located.has(id) ? [located.get(id) ?? null] : []));
  const names = await readSchemaNames(
    pool,
    ids.schema.filter((id) => located.get(id) === null),
  );

  const invokeIn = async (
    project: ProjectTenant | null,
    callArgs: unknown,
  ): Promise<{ kind: "answered"; answer: TenantAnswer } | { kind: "absent" } | { kind: "unmatched" }> => {
    if (project === null) {
      const output = await gateway.invoke(operation, actor, capabilities, callArgs, options);
      return { kind: "answered", answer: { project, args: callArgs, output } };
    }
    const allowed = await allowedItem(pool, context.runId, operation, callArgs);
    const approvalHome: ApprovalHome = {
      actingSpaceTenantId: project.spaceId,
      inRunTenant: (work) => inChatPersonTenant(person, work),
    };
    return inProjectTenant(context.userId, project, async () => {
      const translated = await translate(pool, names, callArgs);
      if (translated.kind !== "ready") return translated;
      context.reachedProject = true;
      // The attachment opens the record itself, not what only takes its sensitivity from a record it is linked to.
      const inherited = await withTransaction(pool, (client) => sensitiveSourceDatabaseIdsByItem(client, allowed));
      const carried = allowed.filter((id) => !inherited.has(id));
      const answered = await withCarriedReadAllowance(context.runId, carried, () =>
        gateway.invoke(operation, actor, capabilities, translated.args, { ...options, approvalHome }),
      );
      const output = await nameAssignees(pool, project.spaceId, context.userId, answered);
      const { args: asked, answeredItems } = translated;
      return { kind: "answered" as const, answer: { project, args: asked, output, answeredItems } };
    });
  };

  const single = async (project: ProjectTenant | null): Promise<ChatAnswer> => {
    const result = await invokeIn(project, args);
    if (result.kind !== "answered") {
      throw new ValidationError("The shared project of this item has no such database, property or view");
    }
    return { output: result.answer.output, answers: [result.answer], namesProjects: false };
  };

  const cursor = isRecord(args) && typeof args.cursor === "string" ? args.cursor : undefined;
  if (!FAN_OUT_OPERATIONS.has(operation)) {
    const subject = tenantsOf(ids.subjects)[0];
    if (subject !== undefined) return single(subject);
    const spaces = [...new Set(tenantsOf(ids.others).filter((project) => project !== null))];
    if (spaces.length > 1) throw new ValidationError("The call names items of two shared projects");
    const space = spaces[0] ?? tenantsOf(ids.schema).find((project) => project !== null);
    return single(space ?? null);
  }

  const required = [...new Set(tenantsOf([...ids.others, ...ids.schema.filter((id) => located.get(id) !== null)]))];
  const targets = required.length > 0 ? required : [null, ...projects];
  if (targets.length === 1) return single(targets[0] ?? null);

  const nameOf = (tenant: string | null) =>
    tenant === null ? "your own data" : (projects.find((project) => project.spaceId === tenant)?.name ?? "");
  const resumed =
    cursor === undefined
      ? targets.map((project): Pending => ({ tenant: project?.spaceId ?? null }))
      : // A tenant the person has left since the cursor was made is not read.
        decodeCursor(cursor).filter(
          (entry) => entry.tenant === null || projects.some((project) => project.spaceId === entry.tenant),
        );

  const answers: TenantAnswer[] = [];
  const failed: Pending[] = [];
  // Tenants that cannot answer this call, which no cursor asks again.
  const unanswerable: string[] = [];
  for (const entry of resumed.slice(0, CHAT_TENANTS_PER_CALL)) {
    const project = projects.find((candidate) => candidate.spaceId === entry.tenant) ?? null;
    const callArgs: unknown = isRecord(args) ? { ...args, cursor: entry.cursor } : args;
    if (isRecord(callArgs) && callArgs.cursor === undefined) delete callArgs.cursor;
    try {
      const result = await invokeIn(project, callArgs);
      if (result.kind === "answered") answers.push(result.answer);
      else if (result.kind === "unmatched") unanswerable.push(nameOf(entry.tenant));
    } catch (error) {
      // The person's own tenant refuses what is wrong with the call itself.
      if (project === null) throw error;
      logger.warn(
        {
          operation,
          agentRunId: context.runId,
          errorName: error instanceof Error ? error.name : typeof error,
          errorCode: error instanceof ChokePointError ? error.code : undefined,
        },
        "A shared project did not answer a chat call",
      );
      // A refusal would be the same on every retry.
      if (error instanceof ChokePointError) unanswerable.push(nameOf(entry.tenant));
      else failed.push(entry);
    }
  }

  const later = resumed.slice(CHAT_TENANTS_PER_CALL);
  const merged =
    operation === "search"
      ? mergeSearch(answers, isRecord(args) && Array.isArray(args.scope) && args.scope.length === 1)
      : operation === "database.query" || operation === "view.query"
        ? mergePages(answers)
        : listAnswers(answers);
  const pending = [...merged.more, ...later, ...failed];
  const notRead = [...later, ...failed].map((entry) => nameOf(entry.tenant)).concat(unanswerable);
  const output = {
    ...(isRecord(merged.output) ? merged.output : {}),
    ...(notRead.length === 0 ? {} : { notRead }),
    nextCursor: pending.length === 0 ? null : encodeCursor(pending),
  };
  return { output, answers, namesProjects: notRead.length > 0 || answers.some((answer) => answer.project !== null) };
}

/** The item an `item.get` may read in a shared project because this turn attached it, checked in the run's tenant. */
async function allowedItem(
  pool: Pool,
  runId: string,
  operation: GenericOperationName,
  args: unknown,
): Promise<string[]> {
  if (operation !== "item.get" || !isRecord(args)) return [];
  const [itemId] = uuidsOf(args.itemId);
  if (itemId === undefined) return [];
  return withTransaction(pool, async (client) => ((await isItemAllowed(client, runId, itemId)) ? [itemId] : []));
}
