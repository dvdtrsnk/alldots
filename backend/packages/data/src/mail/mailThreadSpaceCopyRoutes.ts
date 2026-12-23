// What the owner of a space makes in it from a thread of their mail that is linked to a project there: a task (`POST
// /api/mail/threads/:threadId/space-tasks`) and a copy of an attachment (`POST
// /api/mail/messages/:emailId/attachments/:attachmentId/copy-to-space`), in the personal form only. The space and the
// project come from the link. What is made keeps no reference to the mail, and the mail none to it.
import { Readable } from "node:stream";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { getBlob } from "../blobs/blobsStore.js";
import { ingestUploadedFileWithTransaction } from "../blobs/fileUploadStore.js";
import { openBlobFromRoots } from "../blobs/openBlobFromRoots.js";
import {
  attachUploadedFileWithClient,
  resolveUploadAttachTarget,
  type UploadAttachTarget,
} from "../blobs/uploadAttachTarget.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemWithRelationsWithClient } from "../chokePoint/itemCreateWithRelations.js";
import { lockItemById } from "../chokePoint/itemsStore.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import {
  requireUuidParam,
  type CustomRouteResult,
  type RouteBody,
  type RouteHeaders,
  type RouteParams,
  type RouteUser,
} from "../customRoute.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { idempotencyKeyOf, schemaCodec, withIdempotentTransaction } from "../idempotency/idempotentTransaction.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { findProjectVisibleToPerson } from "../scheduler/heartbeatRunScope.js";
import { FILES_MODULE_ID, PROJECTS_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { requireActiveSpaceOwner } from "../tenancy/membershipsStore.js";
import { MaxBytesExceededError, type BlobStorageWriter } from "./blobStorage.js";
import {
  deleteStoredBytes,
  fetchRemoteAttachment,
  readAttachmentSource,
  requireMailAttachment,
} from "./mailAttachmentSave.js";
import {
  MailContentUnavailableError,
  requireMailContentDependency,
  requireMailContentStorage,
  type MailContentRouteDependencies,
} from "./mailMessageContent.js";
import { resolveMergedThreadId } from "./mailMessageMetaStore.js";
import { readStoredMailThreadSpaceLink, type MailThreadSpaceProject } from "./mailThreadSpaceLinksStore.js";
import { threadTaskBodyFields } from "./mailThreadTaskRouteHandlers.js";
import { MAX_ATTACHMENT_BYTES } from "./providerTypes.js";

/** One snapshot for a thread's id and its link: a merge that commits between the two reads moves the link to another id. */
const ONE_SNAPSHOT = { isolation: "repeatable_read" } as const;

async function requireThreadLink(client: PoolClient, threadId: string | null): Promise<MailThreadSpaceProject> {
  const link = threadId === null ? null : await readStoredMailThreadSpaceLink(client, threadId);
  if (link === null)
    throw new ConflictError("The thread is not linked to a project of a space", undefined, "mail_thread_not_linked");
  return link;
}

/**
 * `work` in the linked space, entered as its active owner, whose membership each of its transactions reads again: 404
 * for a user who is no active member any more, 403 `space_owner_required` for one who no longer owns it.
 */
async function inLinkedSpace<T>(pool: Pool, userId: string, spaceId: string, work: () => Promise<T>): Promise<T> {
  await requireActiveSpaceOwner(pool, spaceId, userId);
  return runDetachedAsSystem("mail-thread-space-copy", () =>
    runInSpace(spaceId, { userId, role: "owner", ownerOnly: true }, work),
  );
}

async function requireDatabaseId(client: PoolClient, moduleId: string): Promise<string> {
  const database = await getDatabaseByModuleId(client, moduleId);
  if (!database) throw new Error(`The space has no ${moduleId} database`);
  return database.id;
}

/** Holds the linked project's row to the end of the transaction, so it is not trashed before the write commits. */
async function lockLinkedProject(client: PoolClient, projectId: string): Promise<void> {
  await lockItemById(client, await requireDatabaseId(client, PROJECTS_MODULE_ID), projectId);
  if ((await findProjectVisibleToPerson(client, projectId)) === null)
    throw new ConflictError("The linked project is not available", undefined, "space_project_unavailable");
}

const taskBodySchema = z.strictObject(threadTaskBodyFields);

const spaceTaskSchema = z.object({ spaceId: z.uuid(), taskId: z.uuid() });

export type MailThreadSpaceTaskBody = z.infer<typeof spaceTaskSchema>;

/**
 * `{ name, date? }` → 201 `{ spaceId, taskId }`. The link is read in the personal tenant, the task written in one
 * transaction of the space. The answer to an `Idempotency-Key` is stored there with the task, so a repeat finds it
 * also when the first answer was lost, as long as the thread is linked to a project of the same space.
 */
export function createMailThreadSpaceTaskRouteHandler(pool: Pool) {
  const queueAffinity = createActionQueueAffinity();
  return async (
    ctx: RouteParams & RouteBody & RouteUser & RouteHeaders,
  ): Promise<CustomRouteResult<MailThreadSpaceTaskBody>> => {
    const requestedThreadId = requireUuidParam(ctx.params, "threadId");
    const parsed = taskBodySchema.safeParse(ctx.body);
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0];
      throw new ValidationError("The body must be { name, date? }", {
        field: typeof field === "string" ? field : "body",
      });
    }
    const { name, date } = parsed.data;
    const key = idempotencyKeyOf(ctx);
    const userId = ctx.identity.user.id;
    const { spaceId, projectId } = await withTransaction(
      pool,
      async (client) => {
        const threadId = await resolveMergedThreadId(client, requestedThreadId);
        if (threadId === null) throw new NotFoundError("Thread not found");
        return requireThreadLink(client, threadId);
      },
      ONE_SNAPSHOT,
    );
    const body = await inLinkedSpace(pool, userId, spaceId, () =>
      withIdempotentTransaction(
        pool,
        {
          key,
          userId,
          route: "/api/mail/threads/:threadId/space-tasks",
          request: { threadId: requestedThreadId.toLowerCase(), name, date: date ?? null },
        },
        schemaCodec(spaceTaskSchema, 201),
        async (client) => {
          await lockLinkedProject(client, projectId);
          const databaseId = await requireDatabaseId(client, TASKS_MODULE_ID);
          const project = await getPropertyByKey(client, databaseId, "project");
          if (!project) throw new Error("Tasks.project is not seeded");
          const task = await createItemWithRelationsWithClient(
            client,
            {
              databaseId,
              properties: { name, ...(date === undefined ? {} : { date }) },
              relations: [{ kind: "resolved", relationPropertyId: project.id, targetItemIds: [projectId] }],
            },
            { writer: { writerKind: "user" }, actingUserId: userId, humanWriterUserId: userId, queueAffinity },
          );
          return { spaceId, taskId: task.id };
        },
      ),
    );
    return { status: 201, body };
  };
}

interface StoredAttachmentBytes {
  attachmentStorage: BlobStorageWriter;
  filesStorage: BlobStorageWriter;
  storageKey: string;
}

/** Opens the bytes only when they are read, so a copy refused before its first byte opens nothing. */
async function* readStoredAttachment(bytes: StoredAttachmentBytes): AsyncGenerator<unknown> {
  const stream = await openBlobFromRoots({
    primary: bytes.attachmentStorage,
    alternate: bytes.filesStorage,
    storageKey: bytes.storageKey,
  });
  if (stream === null) throw new NotFoundError("Attachment not found");
  yield* stream;
}

export interface MailAttachmentSpaceCopyBody {
  spaceId: string;
  /** The Files item of the space. */
  fileItemId: string;
}

/**
 * Copies an attachment's bytes into the space and files them there in the linked project. The space is checked before
 * the provider is asked, and again in the transaction that writes. Bytes only the provider holds go through the mail attachment storage, from which
 * they are removed again: the personal tenant records nothing of the copy. The space's own file ingest writes the
 * bytes under the space's key, reuses the live Files item of the same bytes and removes its bytes on a failure.
 */
async function copyMailAttachmentToSpace(
  pool: Pool,
  dependencies: MailContentRouteDependencies,
  input: { emailId: string; attachmentId: string; userId: string },
): Promise<MailAttachmentSpaceCopyBody> {
  const { emailId, attachmentId, userId } = input;
  const { spaceId, projectId } = await withTransaction(
    pool,
    async (client) => {
      await requireMailAttachment(client, emailId, attachmentId);
      const { rows } = await client.query<{ thread_id: string | null }>(
        "SELECT thread_id FROM mail_message_meta WHERE tenant_id = app_tenant_default() AND item_id = $1",
        [emailId],
      );
      return requireThreadLink(client, rows[0]?.thread_id ?? null);
    },
    ONE_SNAPSHOT,
  );
  const target = await inLinkedSpace(pool, userId, spaceId, () =>
    withTransaction(pool, async (client): Promise<UploadAttachTarget> => {
      await lockLinkedProject(client, projectId);
      return resolveUploadAttachTarget(client, {
        filesDatabaseId: await requireDatabaseId(client, FILES_MODULE_ID),
        targetItemId: projectId,
        relationKey: "projects",
      });
    }),
  );

  const providers = requireMailContentDependency(dependencies, "mailContent");
  const attachmentStorage = requireMailContentStorage(providers, "attachmentStorage");
  const filesStorage = requireMailContentStorage(providers, "filesStorage");
  const located = await withTransaction(pool, async (client) => {
    const source = await readAttachmentSource(client, emailId, attachmentId);
    if (source.kind === "remote") return { filename: source.filename, storageKey: null, fetch: source.fetch };
    const blob = await getBlob(client, source.blobId);
    // The message was purged between the two reads.
    if (blob === null) throw new NotFoundError("Attachment not found");
    return { filename: source.filename, storageKey: blob.storageKey, fetch: null };
  });
  const storageKey =
    located.fetch === null
      ? located.storageKey
      : (await fetchRemoteAttachment(pool, dependencies, located.fetch, userId)).fetched.storageKey;
  try {
    const { result } = await inLinkedSpace(pool, userId, spaceId, () =>
      ingestUploadedFileWithTransaction(
        pool,
        {
          filesDatabaseId: target.filesDatabaseId,
          filename: located.filename,
          contentType: "application/octet-stream",
          source: Readable.from(readStoredAttachment({ attachmentStorage, filesStorage, storageKey }), {
            objectMode: false,
          }),
          storageKeyPrefix: "files",
          maxBytes: MAX_ATTACHMENT_BYTES,
          storage: filesStorage,
          beforeBlob: (client) => lockLinkedProject(client, projectId),
        },
        (client, file) =>
          attachUploadedFileWithClient(client, target, file.item.id, file.blob.id, {
            writer: { writerKind: "user" },
            actingUserId: userId,
          }),
      ),
    );
    return { spaceId, fileItemId: result.item.id };
  } catch (error) {
    if (error instanceof MaxBytesExceededError) throw new MailContentUnavailableError("attachmentTooLarge");
    throw error;
  } finally {
    if (located.fetch !== null) await deleteStoredBytes(attachmentStorage, storageKey);
  }
}

/** Answers `{ spaceId, fileItemId }`; see `copyMailAttachmentToSpace`. */
export function createMailAttachmentCopyToSpaceRouteHandler(pool: Pool, dependencies: MailContentRouteDependencies) {
  return async (ctx: RouteParams & RouteUser): Promise<CustomRouteResult<MailAttachmentSpaceCopyBody>> => {
    const emailId = requireUuidParam(ctx.params, "emailId");
    const attachmentId = requireUuidParam(ctx.params, "attachmentId");
    return {
      status: 200,
      body: await copyMailAttachmentToSpace(pool, dependencies, {
        emailId,
        attachmentId,
        userId: ctx.identity.user.id,
      }),
    };
  };
}
