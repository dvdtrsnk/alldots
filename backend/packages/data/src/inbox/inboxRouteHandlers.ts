import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { listAppModuleHiddenItemIds } from "../appModules/appModuleHiddenItems.js";
import { withTransaction } from "../db/pool.js";
import { getDatabaseByKey, getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import {
  confirmProposalWithClient,
  readConfirmationResults,
  recomputeProposalWithClient,
  rejectProposalWithClient,
  reopenProposalWithClient,
  resetProposalOverridesWithClient,
  reviseProposalWithClient,
  updateProposalValuesWithClient,
  type ConfirmationResult,
  type ConfirmProposalCredentialInput,
  type ReviseProposalInput,
  type UpdateProposalValuesInput,
  type UpdateProposalValuesResult,
} from "./proposalActions.js";
import type { ProposalEntityKind } from "./proposalEnvelope.js";
import type { KeptItem } from "./undoConfirmedProposal.js";
import { confirmProposalIntoSpace, finishSpaceConfirmation, sharedDestinationOfCard } from "./spaceConfirm.js";
import { readOwnSharedProjects } from "../projects/ownSharedProjects.js";
import type { SpaceDestination } from "./spaceConfirmItems.js";
import { CardInSpaceSignal } from "./spaceConfirmMark.js";
import { reopenProposalFromSpace } from "./spaceReopen.js";
import { readIdempotencyKeyHeader } from "../idempotency/idempotentResponsesStore.js";
import {
  idempotencyKeyOf,
  itemCodec,
  storedItemSchema,
  withIdempotentTransaction,
  type IdempotentCall,
  type IdempotentCodec,
} from "../idempotency/idempotentTransaction.js";
import { listActiveInboxTypes, type InboxTypeSummary } from "./inboxTypesStore.js";
import { listInboxCards } from "./inboxCardsStore.js";
import { countOpenInboxCards } from "./openInboxCount.js";
import { listClosedInboxTargetKeys } from "./proposalOperations.js";
import { resolveEditorSchema, type ResolvedEditorSchema } from "./editorSchema.js";
import type { ProposalWarning } from "./editorSchema.js";
import {
  INBOX_ITEM_TYPES_MODULE_ID,
  INBOX_MODULE_ID,
  PROCESSING_PROPOSALS_MODULE_ID,
} from "../seed/inboxPipelineKeys.js";
import { createInboxItemWithClient } from "./inboxStore.js";
import { parseCaptureSource, type CaptureSource } from "./captureSource.js";
import {
  MAX_CAPTURE_ATTACHMENTS,
  parseCaptureAttachments,
  readCaptureAttachments,
  requireAttachableBlobs,
  type CaptureAttachmentResponse,
} from "./captureAttachments.js";
import type { NewInboxAttachment } from "./inboxAttachmentsStore.js";
import { isCalendarDate, isWallClockTime } from "./inboxCreateHook.js";
import { deleteInboxItemWithClient, editInboxItemWithClient, type EditInboxItemInput } from "./inboxItemEdit.js";
import {
  changeInboxItemTypeWithClient,
  lockActiveInboxType,
  type ChangeInboxItemTypeInput,
  type ChangeInboxItemTypeResult,
} from "./inboxTypeChange.js";
import { CREDENTIAL_TYPES, type CredentialType } from "../credentials/externalCredentialsStore.js";
import {
  createCatalogResolver,
  resolveDatabaseName,
  toManifestLocale,
  type CatalogResolver,
  type ManifestLocale,
} from "../manifest/catalogResolution.js";
import type { ModuleRegistry } from "@alldots/module-registry";
import { loadFullModuleRegistry } from "../manifest/fullModuleRegistry.js";
import { UUID_RE } from "../docs/pageOwnerDatabase.js";
import { NotFoundError, ValidationError } from "../errors.js";
import { containsUnstorableText, MAX_REVISE_MESSAGE_LENGTH } from "./reviseInputChecks.js";
import type { ItemRow } from "../types.js";
import { isProposalOptionField, listProposalOptions, PROPOSAL_OPTION_FIELDS } from "./proposalOptions.js";
import { readItemOrigin } from "./itemOriginsStore.js";
import type { CustomRouteResult, RouteParams, RouteBody, RouteUser, RouteLocale } from "../customRoute.js";
import { itemShownTo } from "../chokePoint/writeAnswer.js";
import { PERSON_READER } from "../agentGrants/agentDatabaseAccess.js";
import { requestUrl, requireBodyObject } from "../customRoute.js";

/** `identity` and `req` are optional on the card routes. */
interface InboxRouteContext extends RouteParams, RouteBody {
  identity?: { user: { id: string; locale?: string } };
  req?: { headers: Record<string, string | string[] | undefined>; url?: string };
}

/** Either the card, serialized into the item envelope with its extra top-level fields, or a raw JSON body. */
type InboxRouteResult =
  | {
      status: number;
      item: ItemRow;
      results?: ConfirmationResult[];
      warnings?: ProposalWarning[];
      keptItems?: KeptItem[];
      attachments?: CaptureAttachmentResponse[];
    }
  | CustomRouteResult;

function requireParam(params: Record<string, string>, name: string): string {
  const value = params[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new ValidationError(`Missing required path parameter '${name}'`, { field: name });
  }
  return value;
}

async function resolveDatabaseIdByModuleId(client: PoolClient, moduleId: string): Promise<string> {
  const database = await getDatabaseByModuleId(client, moduleId);
  if (!database) throw new NotFoundError(`Database for module '${moduleId}' not found`);
  return database.id;
}

/** A JSON `null` body is an empty one. */
function bodyObject(body: unknown): Record<string, unknown> {
  if (body === null) return {};
  if (typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError("Request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

/** The card's `version`, a decimal integer string. */
const ifVersionSchema = z.string().regex(/^[1-9][0-9]{0,18}$/);

function parseIfVersion(body: Record<string, unknown>): string | undefined {
  if (body.ifVersion === undefined) return undefined;
  const parsed = ifVersionSchema.safeParse(body.ifVersion);
  if (!parsed.success) {
    throw new ValidationError("'ifVersion' must be the card's version, a decimal integer string", {
      field: "ifVersion",
    });
  }
  return parsed.data;
}

/** Not every proposal confirm needs a credential. */
function parseConfirmCredential(body: Record<string, unknown>): ConfirmProposalCredentialInput | undefined {
  const credential = body.credential;
  if (credential === undefined) return undefined;
  if (typeof credential !== "object" || credential === null || Array.isArray(credential)) {
    throw new ValidationError("'credential' must be a JSON object", { field: "credential" });
  }
  const { credentialType, plaintext } = credential as Record<string, unknown>;
  if (typeof credentialType !== "string" || !(CREDENTIAL_TYPES as readonly string[]).includes(credentialType)) {
    throw new ValidationError(`'credential.credentialType' must be one of: ${CREDENTIAL_TYPES.join(", ")}`, {
      field: "credentialType",
    });
  }
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new ValidationError("'credential.plaintext' must be a non-empty string", { field: "plaintext" });
  }
  return { credentialType: credentialType as CredentialType, plaintext };
}

const spaceDestinationSchema = z.strictObject({ spaceId: z.uuid(), projectId: z.uuid() });

/** The space and its project a card is confirmed into; absent for the card's own tenant. */
function parseSpaceDestination(body: Record<string, unknown>): SpaceDestination | undefined {
  if (body.space === undefined) return undefined;
  const parsed = spaceDestinationSchema.safeParse(body.space);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    throw new ValidationError("'space' must be { spaceId, projectId }", {
      field: typeof field === "string" ? field : "space",
    });
  }
  return { spaceId: parsed.data.spaceId.toLowerCase(), projectId: parsed.data.projectId.toLowerCase() };
}

/** Runs `inSpace` when `write` found a card whose confirmation is in a space, after `write` was rolled back. */
async function orInSpace<T>(userId: string | undefined, write: Promise<T>, inSpace: (userId: string) => Promise<T>) {
  try {
    return await write;
  } catch (error) {
    if (!(error instanceof CardInSpaceSignal)) throw error;
    return inSpace(requireUserId(userId));
  }
}

function requireUserId(userId: string | undefined): string {
  if (userId === undefined) throw new Error("A confirmation into a space needs the authenticated user");
  return userId;
}

/** Thin mapping: every rule lives in `confirmProposalWithClient`, and with a `space` in `confirmProposalIntoSpace`. */
export function createConfirmProposalRouteHandler(pool: Pool) {
  return async (ctx: InboxRouteContext): Promise<InboxRouteResult> => {
    const proposalId = requireParam(ctx.params, "id");
    if (!UUID_RE.test(proposalId)) throw new ValidationError("'id' must be a UUID string", { field: "id" });
    const body = bodyObject(ctx.body);
    const credential = parseConfirmCredential(body);
    const ifVersion = parseIfVersion(body);
    const requested = parseSpaceDestination(body);
    const destination = requested ?? (await sharedDestinationOfCard(pool, proposalId)) ?? undefined;
    const actingUserId = ctx.identity?.user.id;
    const call: IdempotentCall = {
      key: idempotencyKeyOf(ctx),
      userId: actingUserId,
      route: "POST /api/proposals/:id/confirm",
      request: { proposalId, body: ctx.body },
    };
    const item =
      destination === undefined
        ? await orInSpace(
            actingUserId,
            withIdempotentTransaction(pool, call, itemCodec, async (client) => {
              const processingProposalsDatabaseId = await resolveDatabaseIdByModuleId(
                client,
                PROCESSING_PROPOSALS_MODULE_ID,
              );
              return confirmProposalWithClient(
                client,
                { processingProposalsDatabaseId },
                proposalId,
                credential,
                actingUserId,
                ifVersion,
              );
            }),
            (userId) => finishSpaceConfirmation(pool, { proposalId, userId, call }),
          )
        : await confirmProposalIntoSpace(pool, {
            proposalId,
            destination,
            fromCard: requested === undefined,
            credential,
            userId: requireUserId(actingUserId),
            ifVersion,
            call,
          });
    return { status: 200, item, results: readConfirmationResults(item.properties) };
  };
}

const REJECT_MESSAGE_MAX_LENGTH = 1000;

function parseRejectMessage(body: Record<string, unknown>): string | undefined {
  const message = body.message;
  if (message === undefined) return undefined;
  if (typeof message !== "string" || message.trim().length === 0) {
    throw new ValidationError("'message' must be a non-empty string", { field: "message" });
  }
  if (message.length > REJECT_MESSAGE_MAX_LENGTH) {
    throw new ValidationError(`'message' must be at most ${REJECT_MESSAGE_MAX_LENGTH} characters`, {
      field: "message",
    });
  }
  if (containsUnstorableText(message)) {
    throw new ValidationError("'message' must not contain NUL characters or unpaired surrogates", { field: "message" });
  }
  return message;
}

/**
 * Thin mapping: idempotency and the refusal of a `confirmed` card live in `rejectProposalWithClient`. Unlike confirm
 * the answer has no `results`.
 */
export function createRejectProposalRouteHandler(pool: Pool) {
  return async (ctx: InboxRouteContext): Promise<InboxRouteResult> => {
    const proposalId = requireParam(ctx.params, "id");
    if (!UUID_RE.test(proposalId)) throw new ValidationError("'id' must be a UUID string", { field: "id" });
    const body = bodyObject(ctx.body);
    const message = parseRejectMessage(body);
    const ifVersion = parseIfVersion(body);
    const item = await withIdempotentTransaction(
      pool,
      {
        key: idempotencyKeyOf(ctx),
        userId: ctx.identity?.user.id,
        route: "POST /api/proposals/:id/reject",
        request: { proposalId, body: ctx.body },
      },
      itemCodec,
      async (client) => {
        const processingProposalsDatabaseId = await resolveDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
        return rejectProposalWithClient(client, { processingProposalsDatabaseId }, proposalId, message, ifVersion);
      },
    );
    return { status: 200, item };
  };
}

/**
 * Thin mapping over `reopenProposalWithClient`, and `reopenProposalFromSpace` for a card confirmed into a space. Answers
 * the card and `keptItems`, the items the undo of a confirmation left in place (empty for any other reopen).
 */
export function createReopenProposalRouteHandler(pool: Pool) {
  return async (ctx: InboxRouteContext): Promise<InboxRouteResult> => {
    const proposalId = requireParam(ctx.params, "id");
    if (!UUID_RE.test(proposalId)) throw new ValidationError("'id' must be a UUID string", { field: "id" });
    const ifVersion = parseIfVersion(bodyObject(ctx.body));
    const actingUserId = ctx.identity?.user.id;
    const call: IdempotentCall = {
      key: idempotencyKeyOf(ctx),
      userId: actingUserId,
      route: "POST /api/proposals/:id/reopen",
      request: { proposalId, body: ctx.body },
    };
    const input = ifVersion === undefined ? {} : { ifVersion };
    const { item, keptItems } = await orInSpace(
      actingUserId,
      withIdempotentTransaction(pool, call, reopenCodec, async (client) => {
        const processingProposalsDatabaseId = await resolveDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
        return reopenProposalWithClient(client, { processingProposalsDatabaseId }, proposalId, input, actingUserId);
      }),
      (userId) => reopenProposalFromSpace(pool, { ...input, proposalId, userId, call, codec: reopenCodec }),
    );
    return { status: 200, item, keptItems };
  };
}

const REVISE_BODY_KEYS: readonly string[] = ["entityKind", "target", "properties", "message", "ifVersion"];

const PROPOSAL_ENTITY_KINDS: readonly ProposalEntityKind[] = ["pageContent", "database", "relation"];

function isProposalEntityKind(value: string): value is ProposalEntityKind {
  return (PROPOSAL_ENTITY_KINDS as readonly string[]).includes(value);
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ValidationError(`'${field}' must be a non-empty string`, { field });
  }
  // Postgres cannot store U+0000 or an unpaired surrogate in jsonb, so refuse it here as a 400 naming the field.
  if (containsUnstorableText(value)) {
    throw new ValidationError(`'${field}' must not contain NUL characters or unpaired surrogates`, { field });
  }
  return value;
}

/**
 * Strict: the three envelope keys come together or not at all, and the body needs the envelope or a `message`.
 * Whether a lone `message` is allowed is decided by `reviseProposalWithClient`.
 */
function parseReviseBody(body: unknown): ReviseProposalInput {
  const fields = requireBodyObject(body);
  for (const key of Object.keys(fields)) {
    if (!REVISE_BODY_KEYS.includes(key)) {
      throw new ValidationError(`Unknown field '${key}'`, { field: key });
    }
  }
  const ifVersion = fields.ifVersion === undefined ? undefined : requireNonEmptyString(fields.ifVersion, "ifVersion");
  const message = fields.message === undefined ? undefined : requireNonEmptyString(fields.message, "message");
  if (message !== undefined && message.length > MAX_REVISE_MESSAGE_LENGTH) {
    throw new ValidationError(`'message' must be at most ${MAX_REVISE_MESSAGE_LENGTH} characters`, {
      field: "message",
    });
  }

  const envelopeKeys = ["entityKind", "target", "properties"] as const;
  const present = envelopeKeys.filter((key) => fields[key] !== undefined);
  if (present.length === 0) {
    if (message === undefined) {
      throw new ValidationError("Send a proposal ('entityKind', 'target' and 'properties') or a 'message'");
    }
    return { message, ...(ifVersion === undefined ? {} : { ifVersion }) };
  }
  const missing = envelopeKeys.find((key) => fields[key] === undefined);
  if (missing !== undefined) {
    throw new ValidationError(
      `'entityKind', 'target' and 'properties' must be sent together; '${missing}' is missing`,
      {
        field: missing,
      },
    );
  }

  const entityKind = requireNonEmptyString(fields.entityKind, "entityKind");
  if (!isProposalEntityKind(entityKind)) {
    throw new ValidationError(`'entityKind' must be one of: ${PROPOSAL_ENTITY_KINDS.join(", ")}`, {
      field: "entityKind",
    });
  }
  const target = requireNonEmptyString(fields.target, "target");
  const properties = fields.properties;
  if (typeof properties !== "object" || properties === null || Array.isArray(properties)) {
    throw new ValidationError("'properties' must be a JSON object", { field: "properties" });
  }
  if (containsUnstorableText(properties)) {
    throw new ValidationError("'properties' must not contain NUL characters or unpaired surrogates", {
      field: "properties",
    });
  }
  return {
    entityKind,
    target,
    properties: { ...properties },
    ...(message === undefined ? {} : { message }),
    ...(ifVersion === undefined ? {} : { ifVersion }),
  };
}

/** Thin mapping; validation, lock check and status transition commit in one transaction in `reviseProposalWithClient`. */
export function createReviseProposalRouteHandler(pool: Pool) {
  return async (ctx: InboxRouteContext): Promise<InboxRouteResult> => {
    const proposalId = requireParam(ctx.params, "id");
    if (!UUID_RE.test(proposalId)) throw new ValidationError("'id' must be a UUID string", { field: "id" });
    const input = parseReviseBody(ctx.body);
    const actingUserId = ctx.identity?.user.id;
    const item = await withIdempotentTransaction(
      pool,
      {
        key: idempotencyKeyOf(ctx),
        userId: ctx.identity?.user.id,
        route: "POST /api/proposals/:id/revise",
        request: { proposalId, body: ctx.body },
      },
      itemCodec,
      async (client) => {
        const processingProposalsDatabaseId = await resolveDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
        return reviseProposalWithClient(client, { processingProposalsDatabaseId }, proposalId, input, actingUserId);
      },
    );
    return { status: 200, item };
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const MAX_RELATION_TARGETS = 200;

function parseRefMap(value: unknown, part: "set" | "relations" | "steps"): Array<[string, Record<string, unknown>]> {
  if (!isPlainObject(value)) throw new ValidationError(`'${part}' must be a JSON object`, { field: part });
  return Object.entries(value).map(([ref, entries]): [string, Record<string, unknown>] => {
    if (!isPlainObject(entries)) {
      throw new ValidationError(`'${part}.${ref}' must be a JSON object`, { field: part, ref });
    }
    return [ref, entries];
  });
}

/** Target existence and the relation itself are checked by envelope validation. */
function parseRelationTargets(ref: string, key: string, value: unknown): string[] {
  const where = { field: "relations", ref, key };
  if (!Array.isArray(value)) throw new ValidationError(`'relations.${ref}.${key}' must be a JSON array`, where);
  if (value.length > MAX_RELATION_TARGETS) {
    throw new ValidationError(`'relations.${ref}.${key}' may list at most ${MAX_RELATION_TARGETS} items`, where);
  }
  return value.map((id: unknown) => {
    if (typeof id !== "string" || !UUID_RE.test(id)) {
      throw new ValidationError(`'relations.${ref}.${key}' must hold item ids`, where);
    }
    return id;
  });
}

/** Values, refs, relation keys and targets are left to envelope validation. */
function parseUpdateValuesBody(body: unknown): UpdateProposalValuesInput {
  if (!isPlainObject(body)) throw new ValidationError("Request body must be a JSON object");
  const { set, relations, steps, ifVersion } = body;
  if (set === undefined && relations === undefined && steps === undefined) {
    throw new ValidationError("The request must hold at least one of 'set', 'relations' and 'steps'", { field: "set" });
  }
  if (containsUnstorableText(set)) {
    throw new ValidationError("'set' must not contain NUL characters or unpaired surrogates", { field: "set" });
  }
  if (ifVersion !== undefined && typeof ifVersion !== "string") {
    throw new ValidationError("'ifVersion' must be a string", { field: "ifVersion" });
  }
  const parsedRelations =
    relations === undefined
      ? undefined
      : Object.fromEntries(
          parseRefMap(relations, "relations").map(([ref, lists]) => [
            ref,
            Object.fromEntries(Object.entries(lists).map(([key, ids]) => [key, parseRelationTargets(ref, key, ids)])),
          ]),
        );
  const parsedSteps =
    steps === undefined
      ? undefined
      : Object.fromEntries(
          parseRefMap(steps, "steps").map(([ref, step]) => {
            if (Object.keys(step).length !== 1 || typeof step.enabled !== "boolean") {
              throw new ValidationError(`'steps.${ref}' must be { "enabled": true | false }`, { field: "steps", ref });
            }
            return [ref, { enabled: step.enabled }];
          }),
        );
  return {
    ...(set === undefined ? {} : { set: Object.fromEntries(parseRefMap(set, "set")) }),
    ...(parsedRelations === undefined ? {} : { relations: parsedRelations }),
    ...(parsedSteps === undefined ? {} : { steps: parsedSteps }),
    ...(ifVersion === undefined ? {} : { ifVersion }),
  };
}

const storedUpdateSchema = z.object({
  item: storedItemSchema,
  warnings: z.array(z.object({ ref: z.string().optional(), field: z.string(), code: z.literal("required") })),
});

const updateValuesCodec: IdempotentCodec<UpdateProposalValuesResult> = {
  store: (result) => ({ status: 200, body: result }),
  replay: ({ body }) => storedUpdateSchema.parse(body),
};

const keptItemSchema = z.object({
  itemId: z.string(),
  databaseKey: z.string().nullable(),
  label: z.string(),
  reason: z.enum(["attachmentMovedToFiles", "spaceNotOwned"]),
});

const reopenCodec: IdempotentCodec<{ item: ItemRow; keptItems: KeptItem[] }> = {
  store: (result) => ({ status: 200, body: result }),
  replay: ({ body }) => z.object({ item: storedItemSchema, keptItems: z.array(keptItemSchema) }).parse(body),
};

const changeTypeCodec: IdempotentCodec<ChangeInboxItemTypeResult> = {
  store: (result) => ({ status: 200, body: result }),
  replay: ({ body }) =>
    z.object({ itemId: z.string(), typeId: z.string(), card: storedItemSchema.nullable() }).parse(body),
};

/**
 * Thin mapping over `updateProposalValuesWithClient`, in one transaction opened here. Answers the card with its
 * required-field `warnings`. With an `Idempotency-Key` a repeat replays the first answer (`withIdempotentTransaction`).
 */
export function createUpdateProposalValuesRouteHandler(pool: Pool) {
  return async (ctx: InboxRouteContext): Promise<InboxRouteResult> => {
    const proposalId = requireParam(ctx.params, "id");
    if (!UUID_RE.test(proposalId)) throw new ValidationError("'id' must be a UUID string", { field: "id" });
    const input = parseUpdateValuesBody(ctx.body);
    const { item, warnings } = await withIdempotentTransaction(
      pool,
      {
        key: idempotencyKeyOf(ctx),
        userId: ctx.identity?.user.id,
        route: "PATCH /api/proposals/:id/values",
        request: { proposalId, body: ctx.body },
      },
      updateValuesCodec,
      async (client) => {
        const processingProposalsDatabaseId = await resolveDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
        return updateProposalValuesWithClient(client, { processingProposalsDatabaseId }, proposalId, input);
      },
    );
    return { status: 200, item, warnings };
  };
}

/** Thin mapping over `resetProposalOverridesWithClient`. */
export function createResetProposalOverridesRouteHandler(pool: Pool) {
  return async (ctx: InboxRouteContext): Promise<InboxRouteResult> => {
    const proposalId = requireParam(ctx.params, "id");
    if (!UUID_RE.test(proposalId)) throw new ValidationError("'id' must be a UUID string", { field: "id" });
    const ifVersion = parseIfVersion(bodyObject(ctx.body));
    const item = await withIdempotentTransaction(
      pool,
      {
        key: idempotencyKeyOf(ctx),
        userId: ctx.identity?.user.id,
        route: "POST /api/proposals/:id/reset-overrides",
        request: { proposalId, body: ctx.body },
      },
      itemCodec,
      async (client) => {
        const processingProposalsDatabaseId = await resolveDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
        return resetProposalOverridesWithClient(
          client,
          { processingProposalsDatabaseId },
          proposalId,
          ifVersion === undefined ? {} : { ifVersion },
        );
      },
    );
    return { status: 200, item };
  };
}

/**
 * Thin mapping over `recomputeProposalWithClient`. A custom route because the generic update cannot set the
 * system-owned `status` or queue the tick in the same transaction.
 */
export function createRecomputeProposalRouteHandler(pool: Pool) {
  return async (ctx: InboxRouteContext): Promise<InboxRouteResult> => {
    const proposalId = requireParam(ctx.params, "id");
    if (!UUID_RE.test(proposalId)) throw new ValidationError("'id' must be a UUID string", { field: "id" });
    const body = bodyObject(ctx.body);
    for (const key of Object.keys(body)) {
      if (key !== "ifVersion") throw new ValidationError(`Unknown field '${key}'`, { field: key });
    }
    const ifVersion = parseIfVersion(body);
    const actingUserId = ctx.identity?.user.id;
    const item = await withIdempotentTransaction(
      pool,
      {
        key: idempotencyKeyOf(ctx),
        userId: ctx.identity?.user.id,
        route: "POST /api/proposals/:id/recompute",
        request: { proposalId, body: ctx.body },
      },
      itemCodec,
      async (client) => {
        const processingProposalsDatabaseId = await resolveDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
        return recomputeProposalWithClient(client, { processingProposalsDatabaseId }, proposalId, {
          ...(ifVersion === undefined ? {} : { ifVersion }),
          ...(actingUserId === undefined ? {} : { actingUserId }),
        });
      },
    );
    return { status: 200, item };
  };
}

const INCLUDE_DONE_VALUE = "true";

/**
 * Thin mapping over `listProposalOptions`. Tenant and locale come only from the session; another tenant's card is as
 * unknown as a random id.
 */
export function createProposalOptionsRouteHandler(pool: Pool) {
  return async (ctx: InboxRouteContext): Promise<InboxRouteResult> => {
    const proposalId = requireParam(ctx.params, "id");
    if (!UUID_RE.test(proposalId)) throw new ValidationError("'id' must be a UUID string", { field: "id" });
    const query = requestUrl(ctx.req ?? {}).searchParams;
    const field = query.get("field");
    if (field === null || !isProposalOptionField(field)) {
      throw new ValidationError(`'field' must be one of: ${PROPOSAL_OPTION_FIELDS.join(", ")}`, { field: "field" });
    }
    const includeDone = query.get("includeDone");
    if (includeDone !== null && includeDone !== INCLUDE_DONE_VALUE) {
      throw new ValidationError(`'includeDone' must be ${INCLUDE_DONE_VALUE} when present`, { field: "includeDone" });
    }
    const locale = ctx.identity?.user.locale ?? "en";
    const sharedProjects = field === "project" ? await readOwnSharedProjects(pool, { subprojects: true }) : [];
    const options = await withTransaction(pool, async (client) =>
      listProposalOptions(
        client,
        { processingProposalsDatabaseId: await resolveDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID) },
        proposalId,
        field,
        locale,
        includeDone !== null,
        sharedProjects,
      ),
    );
    return { status: 200, body: { options } };
  };
}

/** One message for every missing-origin 404, so no case differs and none names the id. */
const ITEM_ORIGIN_NOT_FOUND_MESSAGE = "Item origin not found";

/**
 * A list screen must not call it per row. A missing, foreign, trashed or not-proposal-created item answers the same
 * 404, and so does an item a disabled app module hides (an item of a closed database, or a satellite of one) and an
 * item whose card targets a closed database, which every Inbox read of the card answers as missing; the siblings it
 * lists leave the hidden items out too. The switches are read `FOR SHARE`, so a `PATCH /api/app-modules` that
 * disables the app module waits for the read that passed. Tenant comes only from the session.
 */
export function createItemOriginRouteHandler(pool: Pool) {
  return async (ctx: InboxRouteContext): Promise<InboxRouteResult> => {
    const itemId = requireParam(ctx.params, "id");
    if (!UUID_RE.test(itemId)) throw new ValidationError("'id' must be a UUID string", { field: "id" });
    const origin = await withTransaction(pool, async (client) => {
      const found = await readItemOrigin(client, itemId);
      if (found === null) return null;
      const hidden = await listAppModuleHiddenItemIds(
        client,
        [itemId, found.proposalId, ...found.siblings.map((s) => s.itemId)],
        { lock: " FOR SHARE" },
      );
      // Postgres prints an id in lower case, whatever the caller wrote. The origin names the card that created the
      // item, so the origin of an item that stays visible is hidden with a card that targets a closed database.
      if (hidden.has(itemId.toLowerCase()) || hidden.has(found.proposalId.toLowerCase())) return null;
      return { ...found, siblings: found.siblings.filter((sibling) => !hidden.has(sibling.itemId)) };
    });
    if (origin === null) throw new NotFoundError(ITEM_ORIGIN_NOT_FOUND_MESSAGE);
    return { status: 200, body: origin };
  };
}

const CHANGE_TYPE_BODY_KEYS: readonly string[] = ["typeId", "ifVersion"];

function parseChangeTypeBody(body: unknown): Pick<ChangeInboxItemTypeInput, "typeId" | "ifVersion"> {
  if (!isPlainObject(body)) throw new ValidationError("Request body must be a JSON object");
  for (const key of Object.keys(body)) {
    if (!CHANGE_TYPE_BODY_KEYS.includes(key)) throw new ValidationError(`Unknown field '${key}'`, { field: key });
  }
  const { typeId } = body;
  if (typeof typeId !== "string" || !UUID_RE.test(typeId)) {
    throw new ValidationError("'typeId' must be a UUID string", { field: "typeId" });
  }
  const ifVersion = parseIfVersion(body);
  return { typeId, ...(ifVersion === undefined ? {} : { ifVersion }) };
}

/** Thin mapping over `changeInboxItemTypeWithClient`, in the one transaction opened here. `card` is `null` without one. */
export function createChangeInboxItemTypeRouteHandler(pool: Pool) {
  return async (ctx: InboxRouteContext): Promise<InboxRouteResult> => {
    const itemId = requireParam(ctx.params, "id");
    if (!UUID_RE.test(itemId)) throw new ValidationError("'id' must be a UUID string", { field: "id" });
    const input = parseChangeTypeBody(ctx.body);
    const actingUserId = ctx.identity?.user.id;
    const result = await withIdempotentTransaction(
      pool,
      {
        key: idempotencyKeyOf(ctx),
        userId: ctx.identity?.user.id,
        route: "PUT /api/inbox/items/:id/type",
        request: { itemId, body: ctx.body },
      },
      changeTypeCodec,
      async (client) =>
        changeInboxItemTypeWithClient(
          client,
          {
            inboxDatabaseId: await resolveDatabaseIdByModuleId(client, INBOX_MODULE_ID),
            inboxItemTypesDatabaseId: await resolveDatabaseIdByModuleId(client, INBOX_ITEM_TYPES_MODULE_ID),
            processingProposalsDatabaseId: await resolveDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID),
          },
          { itemId, ...input, ...(actingUserId === undefined ? {} : { actingUserId }) },
        ),
    );
    // Projected after the idempotent write, so a repeated key is answered as the person may read the card now.
    const { card } = result;
    const shown =
      card === null ? null : await withTransaction(pool, (client) => itemShownTo(client, PERSON_READER, card));
    return { status: 200, body: { ...result, card: shown } };
  };
}

const removeAttachmentIdsSchema = z
  .array(
    z
      .string()
      .regex(UUID_RE)
      .transform((id) => id.toLowerCase()),
  )
  .max(MAX_CAPTURE_ATTACHMENTS)
  .refine((ids) => new Set(ids).size === ids.length);

const editBodySchema = z.strictObject({
  text: z
    .string()
    .refine((text) => !containsUnstorableText(text))
    .optional(),
  date: z.string().refine(isCalendarDate).optional(),
  time: z.string().refine(isWallClockTime).optional(),
  typeId: z
    .string()
    .regex(UUID_RE)
    .transform((id) => id.toLowerCase())
    .nullable()
    .optional(),
  // Parsed by `parseCaptureAttachments`, as in a capture.
  addAttachments: z.unknown().optional(),
  removeAttachmentIds: removeAttachmentIdsSchema.optional(),
});

type EditBodyKey = keyof z.infer<typeof editBodySchema>;

const EDIT_FIELD_MESSAGES: Record<EditBodyKey, string> = {
  text: "'text' must be a string without NUL characters or unpaired surrogates",
  date: "'date' must be a valid calendar date 'YYYY-MM-DD'",
  time: "'time' must be a valid time 'HH:mm'",
  typeId: "'typeId' must be a UUID string or null",
  addAttachments: "'addAttachments' must be an array of attachments",
  removeAttachmentIds: `'removeAttachmentIds' must be an array of at most ${MAX_CAPTURE_ATTACHMENTS} distinct attachment ids`,
};

function isEditBodyKey(key: PropertyKey | undefined): key is EditBodyKey {
  return typeof key === "string" && Object.hasOwn(EDIT_FIELD_MESSAGES, key);
}

/**
 * Strict, and at least one key. `text` may be blank: whether the item keeps an attachment is
 * `editInboxItemWithClient`'s question, as type activity and blob eligibility are.
 */
function parseEditBody(body: unknown): Omit<EditInboxItemInput, "itemId" | "actingUserId"> {
  if (!isPlainObject(body)) throw new ValidationError("Request body must be a JSON object");
  const parsed = editBodySchema.safeParse(body);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    if (issue?.code === "unrecognized_keys") {
      throw new ValidationError(`Unknown field '${issue.keys[0] ?? ""}'`, { field: issue.keys[0] });
    }
    const field = issue?.path[0];
    if (isEditBodyKey(field)) throw new ValidationError(EDIT_FIELD_MESSAGES[field], { field });
    throw new ValidationError("Request body is invalid");
  }
  const { addAttachments, removeAttachmentIds, ...fields } = parsed.data;
  if (Object.keys(body).length === 0) {
    throw new ValidationError(`The request must hold at least one of: ${Object.keys(EDIT_FIELD_MESSAGES).join(", ")}`);
  }
  return {
    ...fields,
    addAttachments: parseCaptureAttachments(addAttachments, "addAttachments"),
    removeAttachmentIds: removeAttachmentIds ?? [],
  };
}

async function resolveTickConfig(client: PoolClient) {
  return {
    inboxDatabaseId: await resolveDatabaseIdByModuleId(client, INBOX_MODULE_ID),
    inboxItemTypesDatabaseId: await resolveDatabaseIdByModuleId(client, INBOX_ITEM_TYPES_MODULE_ID),
    processingProposalsDatabaseId: await resolveDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID),
  };
}

/** Thin mapping over `editInboxItemWithClient`, in the one transaction opened here. */
export function createEditInboxItemRouteHandler(pool: Pool) {
  return async (ctx: InboxRouteContext): Promise<InboxRouteResult> => {
    const itemId = requireParam(ctx.params, "id");
    if (!UUID_RE.test(itemId)) throw new ValidationError("'id' must be a UUID string", { field: "id" });
    const input = parseEditBody(ctx.body);
    const actingUserId = ctx.identity?.user.id;
    const result = await withTransaction(pool, async (client) =>
      editInboxItemWithClient(client, await resolveTickConfig(client), {
        itemId,
        ...input,
        ...(actingUserId === undefined ? {} : { actingUserId }),
      }),
    );
    return { status: 200, body: result };
  };
}

/** Thin mapping over `deleteInboxItemWithClient`; answers 204 without a body. */
export function createDeleteInboxItemRouteHandler(pool: Pool) {
  return async (ctx: InboxRouteContext): Promise<InboxRouteResult> => {
    const itemId = requireParam(ctx.params, "id");
    if (!UUID_RE.test(itemId)) throw new ValidationError("'id' must be a UUID string", { field: "id" });
    const actingUserId = ctx.identity?.user.id;
    await withTransaction(pool, async (client) =>
      deleteInboxItemWithClient(client, await resolveTickConfig(client), {
        itemId,
        ...(actingUserId === undefined ? {} : { actingUserId }),
      }),
    );
    return { status: 204, body: undefined };
  };
}

const CAPTURE_BODY_KEYS: readonly string[] = [
  "text",
  "date",
  "time",
  "typeId",
  "attachments",
  "captureChannel",
  "sourceApp",
];

interface CaptureInput extends CaptureSource {
  text: string;
  date: string;
  time: string;
  typeId?: string;
  attachments: NewInboxAttachment[];
}

/**
 * `text` may be blank only when the capture has an attachment. Date/time validity is the create hook's question,
 * type activity `lockActiveInboxType`'s, blob eligibility `requireAttachableBlobs`'s.
 */
function parseCaptureBody(body: unknown): CaptureInput {
  if (!isPlainObject(body)) throw new ValidationError("Request body must be a JSON object");
  for (const key of Object.keys(body)) {
    if (!CAPTURE_BODY_KEYS.includes(key)) throw new ValidationError(`Unknown field '${key}'`, { field: key });
  }
  const { text, date, time, typeId } = body;
  const attachments = parseCaptureAttachments(body.attachments);
  if (typeof text !== "string" || (text.trim().length === 0 && attachments.length === 0)) {
    throw new ValidationError("'text' must be a non-empty string unless the capture has an attachment", {
      field: "text",
    });
  }
  if (containsUnstorableText(text))
    throw new ValidationError("'text' must not contain NUL characters or unpaired surrogates", { field: "text" });
  if (typeof date !== "string") throw new ValidationError("'date' must be a string 'YYYY-MM-DD'", { field: "date" });
  if (typeof time !== "string") throw new ValidationError("'time' must be a string 'HH:mm'", { field: "time" });
  const source = parseCaptureSource(body);
  if (typeId === undefined) return { text, date, time, attachments, ...source };
  if (typeof typeId !== "string" || !UUID_RE.test(typeId)) {
    throw new ValidationError("'typeId' must be a UUID string", { field: "typeId" });
  }
  return { text, date, time, typeId, attachments, ...source };
}

/**
 * Captures the item, its `type` edge and its attachments in one transaction. The create hook validates `date`/`time`,
 * links the Journal day and stamps `addedAt` with the server's receive time. Type and attachment checks run before
 * anything is written, so a refused capture leaves nothing behind.
 *
 * With an `Idempotency-Key`, a live item the key already reserved is answered before type or attachments are looked
 * at, and nothing is written; a trashed item does not count, as in the generic create.
 */
export function createCaptureInboxItemRouteHandler(pool: Pool) {
  return async (ctx: InboxRouteContext): Promise<InboxRouteResult> => {
    const input = parseCaptureBody(ctx.body);
    const idempotencyKey = readIdempotencyKeyHeader(ctx.req?.headers);
    const { item, attachments } = await withTransaction(pool, async (client) => {
      const inboxDatabaseId = await resolveDatabaseIdByModuleId(client, INBOX_MODULE_ID);
      if (idempotencyKey !== undefined) {
        const replay = await itemsStore.findIdempotentReplay(client, inboxDatabaseId, idempotencyKey, {
          requireLive: true,
        });
        if (replay) return { item: replay, attachments: await readCaptureAttachments(client, replay.id) };
      }
      if (input.typeId !== undefined) {
        await lockActiveInboxType(
          client,
          await resolveDatabaseIdByModuleId(client, INBOX_ITEM_TYPES_MODULE_ID),
          input.typeId,
        );
      }
      await requireAttachableBlobs(client, input.attachments);
      const created = await createInboxItemWithClient(client, {
        inboxDatabaseId,
        date: input.date,
        time: input.time,
        text: input.text,
        captureChannel: input.captureChannel,
        ...(input.sourceApp === undefined ? {} : { sourceApp: input.sourceApp }),
        ...(input.typeId === undefined ? {} : { type: input.typeId }),
        attachments: input.attachments,
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      });
      return { item: created, attachments: await readCaptureAttachments(client, created.id) };
    });
    return { status: 201, item, attachments };
  };
}

interface InboxTypeEntry extends InboxTypeSummary {
  /** `null` when the type has no target. */
  targetLabel: string | null;
}

let moduleRegistryPromise: Promise<ModuleRegistry> | undefined;
let catalogResolverPromise: Promise<CatalogResolver> | undefined;

/**
 * The custom-route factory receives only the pool, so the registry is loaded here once per process. A failed load is
 * not cached, so the next request retries instead of failing until restart.
 */
function getModuleRegistry(): Promise<ModuleRegistry> {
  moduleRegistryPromise ??= loadFullModuleRegistry().catch((error: unknown) => {
    moduleRegistryPromise = undefined;
    throw error;
  });
  return moduleRegistryPromise;
}

/** A failed build is not cached. */
function getCatalogResolver(): Promise<CatalogResolver> {
  catalogResolverPromise ??= getModuleRegistry()
    .then((registry) => createCatalogResolver(registry))
    .catch((error: unknown) => {
      catalogResolverPromise = undefined;
      throw error;
    });
  return catalogResolverPromise;
}

/** The given name, else the catalog label, else the key itself. */
async function resolveTargetLabel(
  client: PoolClient,
  catalogResolver: CatalogResolver,
  targetKey: string,
  locale: ManifestLocale,
): Promise<string> {
  const database = await getDatabaseByKey(client, targetKey);
  const catalogs = await catalogResolver.getCatalogsForDbKey(targetKey);
  return resolveDatabaseName(database?.name ?? null, targetKey, targetKey, catalogs, locale);
}

/**
 * Only active types, without the ones whose target database belongs to a disabled app module; each distinct target
 * label is resolved once.
 */
export function createInboxTypesRouteHandler(pool: Pool) {
  return async (ctx: RouteLocale): Promise<CustomRouteResult> => {
    const locale = toManifestLocale(ctx.identity.user.locale);
    const catalogResolver = await getCatalogResolver();
    const types = await withTransaction(pool, async (client) => {
      const inboxItemTypesDatabaseId = await resolveDatabaseIdByModuleId(client, INBOX_ITEM_TYPES_MODULE_ID);
      const closedTargetKeys = await listClosedInboxTargetKeys(client);
      const summaries = (await listActiveInboxTypes(client, inboxItemTypesDatabaseId)).filter(
        (summary) => summary.targetDatabaseKey === null || !closedTargetKeys.has(summary.targetDatabaseKey),
      );
      const targetLabels = new Map<string, string>();
      const entries: InboxTypeEntry[] = [];
      for (const summary of summaries) {
        const targetKey = summary.targetDatabaseKey;
        if (targetKey === null) {
          entries.push({ ...summary, targetLabel: null });
          continue;
        }
        let targetLabel = targetLabels.get(targetKey);
        if (targetLabel === undefined) {
          targetLabel = await resolveTargetLabel(client, catalogResolver, targetKey, locale);
          targetLabels.set(targetKey, targetLabel);
        }
        entries.push({ ...summary, targetLabel });
      }
      return entries;
    });
    return { status: 200, body: { types } };
  };
}

/**
 * At most 200 entries plus the counted `total`; each card carries its base kind's `editorSchema`. Tenant and user come
 * only from the session; no paging or filtering.
 */
export function createInboxCardsRouteHandler(pool: Pool) {
  return async (ctx: RouteUser & RouteLocale): Promise<CustomRouteResult> => {
    const { id: ownerUserId, locale } = ctx.identity.user;
    const list = await withTransaction(pool, (client) => listInboxCards(client, { ownerUserId, locale }));
    const registry = await getModuleRegistry();
    const schemas = new Map<string, ResolvedEditorSchema | null>();
    for (const baseKind of new Set(list.cards.map((card) => card.baseKind))) {
      schemas.set(baseKind, await resolveEditorSchema(registry, baseKind, locale));
    }
    const cards = list.cards.map((card) => ({ ...card, editorSchema: schemas.get(card.baseKind) ?? null }));
    return { status: 200, body: { cards, total: list.total } };
  };
}

/** The same number as `total` of `GET /api/inbox/cards`, without reading the stack. */
export function createInboxCardsCountRouteHandler(pool: Pool) {
  return async (ctx: RouteUser): Promise<CustomRouteResult> => {
    const total = await withTransaction(pool, (client) =>
      countOpenInboxCards(client, { ownerUserId: ctx.identity.user.id }),
    );
    return { status: 200, body: { total } };
  };
}
