import type { PoolClient } from "pg";
import * as itemsStore from "../chokePoint/itemsStore.js";
import * as propertiesStore from "../chokePoint/propertiesStore.js";
import * as relationsStore from "../chokePoint/relationsStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { itemDeleteWithClient } from "../chokePoint/itemTrash.js";
import { deleteRelationWithClient } from "../chokePoint/relationOps.js";
import type { SystemRelationWriteContext } from "../chokePoint/relationEdgeContext.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import { deleteBlobIfUnreferenced } from "../blobs/blobsStore.js";
import { removeBlobBytesAfterCommit } from "../blobs/blobBytesRelease.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { triggerOnItemEventHeartbeats } from "../scheduler/schedulerStore.js";
import { NotFoundError, ValidationError } from "../errors.js";
import { INBOX_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import type { ItemRow } from "../types.js";
import { MAX_CAPTURE_ATTACHMENTS, requireAttachableBlobs } from "./captureAttachments.js";
import { publishInboxCardChange } from "./inboxCardsRealtime.js";
import { enqueueInboxAttachmentMetadata } from "./inboxAttachmentMetadata.js";
import {
  deleteInboxAttachment,
  insertInboxAttachments,
  listInboxAttachments,
  type NewInboxAttachment,
} from "./inboxAttachmentsStore.js";
import { linkInboxItemToJournalDay } from "./inboxCreateHook.js";
import { lockInboxSource } from "./inboxSourceGuard.js";
import type { AlldotsTickActionConfig } from "./proposalEnvelope.js";
import { appendHistoryEntry, type InvalidReason } from "./inboxTickAction.js";
import { primaryCardOf, resolveInboxTypeCardConfiguration, reserveInboxTypeCards } from "./inboxTypeCardReservation.js";
import {
  destinationOfType,
  lockActiveInboxType,
  previousEnvelopeOf,
  replaceTypeEdges,
  retainForDestination,
} from "./inboxTypeChange.js";
import { invalidReasonLabel } from "./invalidReason.js";
import { recomputeJournalInboxDayWithClient } from "./journalInboxCompute.js";
import { reverseConfirmationWithClient } from "./proposalReopen.js";
import { inboxCardInSpaceError, readSpaceConfirmMark, SPACE_CONFIRM_PROPERTY_KEY } from "./spaceConfirmMark.js";

/** The person's edit or deletion of their own Inbox item. */
const EDITING_USER_WRITER: WriterIdentity = { writerKind: "user" };

const INBOX_RELATION_CONTEXT: SystemRelationWriteContext = { ownerProcess: INBOX_MODULE_ID };

/** Names no field, because the item's values are user content. */
const SOURCE_EDITED_MESSAGE = "The user edited the source Inbox item; the proposal is being recomputed.";
const SOURCE_DELETED_MESSAGE = "The user deleted the source Inbox item; the proposal was discarded.";

export interface EditInboxItemInput {
  itemId: string;
  text?: string;
  /** A valid `YYYY-MM-DD`, checked by the caller. */
  date?: string;
  /** A valid `HH:mm`, checked by the caller. */
  time?: string;
  /** `null` leaves the item untyped. */
  typeId?: string | null;
  addAttachments: NewInboxAttachment[];
  removeAttachmentIds: string[];
  actingUserId?: string;
}

async function relationOf(client: PoolClient, inboxDatabaseId: string, key: string) {
  const property = await propertiesStore.getPropertyByKey(client, inboxDatabaseId, key);
  const definition = property && (await relationsStore.getRelationDefinitionByPropertyId(client, property.id));
  if (!property || !definition) throw new NotFoundError(`Inbox database ${inboxDatabaseId} has no '${key}' relation`);
  return { propertyId: property.id, definitionId: definition.id };
}

async function relatedIds(client: PoolClient, definitionId: string, itemId: string): Promise<string[]> {
  const edges = await relationsStore.listRelationsForItem(client, definitionId, itemId);
  return edges.map((edge) => relationsStore.otherSide(edge, itemId));
}

/** The live Inbox item under the source lock; another tenant's id is as missing as a random one. */
async function lockLiveInboxItem(client: PoolClient, inboxDatabaseId: string, itemId: string): Promise<ItemRow> {
  await lockInboxSource(client, itemId);
  const item = await itemsStore.getItemById(client, inboxDatabaseId, itemId);
  if (!item || item.deletedAt) throw new NotFoundError("Inbox source not found", { resource: "item", itemId });
  return item;
}

/** Reads every refusal before anything is written; returns the blob of each current attachment. */
async function assertAttachmentChanges(
  client: PoolClient,
  item: ItemRow,
  input: EditInboxItemInput,
): Promise<Map<string, string>> {
  const current = await listInboxAttachments(client, [item.id]);
  const currentIds = new Set(current.map((attachment) => attachment.attachmentId));
  const removed = new Set(input.removeAttachmentIds.map((id) => id.toLowerCase()));
  if ([...removed].some((id) => !currentIds.has(id))) {
    throw new ValidationError("'removeAttachmentIds' names an attachment this item does not have", {
      field: "removeAttachmentIds",
    });
  }
  const kept = current.filter((attachment) => !removed.has(attachment.attachmentId));
  // A blob still attached, or one this edit takes away (its bytes go with the removal), cannot be added again.
  const currentBlobIds = new Set(current.map((attachment) => attachment.blobId));
  if (input.addAttachments.some((attachment) => currentBlobIds.has(attachment.blobId))) {
    throw new ValidationError("A blob can be attached only once to an Inbox item", { field: "addAttachments" });
  }
  const remaining = kept.length + input.addAttachments.length;
  if (remaining > MAX_CAPTURE_ATTACHMENTS) {
    throw new ValidationError(`An Inbox item holds at most ${MAX_CAPTURE_ATTACHMENTS} attachments`, {
      field: "addAttachments",
    });
  }
  const text = input.text ?? (typeof item.properties.text === "string" ? item.properties.text : "");
  if (text.trim().length === 0 && remaining === 0) {
    throw new ValidationError("'text' must be a non-empty string unless the item keeps an attachment", {
      field: "text",
    });
  }
  return new Map(current.map((attachment) => [attachment.attachmentId, attachment.blobId]));
}

/** The named blobs and their derived images go when nothing else references them; their bytes after the commit. */
async function removeAttachments(
  client: PoolClient,
  attachmentIds: string[],
  blobIdOf: Map<string, string>,
): Promise<void> {
  const storageKeys: string[] = [];
  for (const attachmentId of attachmentIds) {
    // Every attachment writer takes the source lock this transaction holds, so the row checked above is still there.
    const removed = await deleteInboxAttachment(client, attachmentId);
    storageKeys.push(...removed.releasedStorageKeys);
    const blobId = blobIdOf.get(attachmentId);
    const key = blobId === undefined ? null : await deleteBlobIfUnreferenced(client, blobId);
    if (key !== null) storageKeys.push(key);
  }
  removeBlobBytesAfterCommit(client, storageKeys);
}

/** Moves the item to the day of `date`, returning the day it left (if any) and the day it is on now. */
async function moveToDay(
  client: PoolClient,
  inboxDatabaseId: string,
  item: ItemRow,
  date: string,
  actingUserId: string | undefined,
): Promise<string[]> {
  const journalDay = await relationOf(client, inboxDatabaseId, "journalDay");
  const previousDays = await relatedIds(client, journalDay.definitionId, item.id);
  for (const dayId of previousDays) {
    await deleteRelationWithClient(
      client,
      { relationPropertyId: journalDay.propertyId, callerItemId: item.id, targetItemId: dayId },
      INBOX_RELATION_CONTEXT,
      undefined,
      actingUserId,
    );
  }
  const newDay = await linkInboxItemToJournalDay(client, inboxDatabaseId, item.id, date);
  return [...previousDays, newDay];
}

/** True when the item's type edges are not already exactly `typeId`. */
async function typeChanges(
  client: PoolClient,
  inboxDatabaseId: string,
  itemId: string,
  typeId: string | null,
): Promise<boolean> {
  const current = await relatedIds(client, (await relationOf(client, inboxDatabaseId, "type")).definitionId, itemId);
  return typeId === null ? current.length > 0 : current.length !== 1 || current[0] !== typeId;
}

/**
 * `PATCH /api/inbox/items/:id`, in the caller's transaction. Locks in the type change's order: the live Inbox item,
 * the type (shared, busy is 409), then the item's cards (`reserveInboxTypeCards`, busy is 409). Every refusal of
 * the input is decided before the first write; a later failure, such as the reversal's 409 for a result edited since,
 * rolls the whole edit back.
 *
 * A `confirmed` card's confirmation is reversed first, as reopening does: the edit means its result no longer stands;
 * a card confirmed into a space refuses the edit with 409 `inbox_card_in_space` instead. Then the item's values are
 * written as the user; a new `date` moves its `journalDay` edge to that day, and a changed `typeId` replaces the
 * `type` edge, keeping only the card's manual values that fit the new destination. The removed attachments go with
 * their blobs when nothing else references them. The card, whatever its status, becomes `computing` with a
 * `sourceEdited` entry, and the Inbox `update` heartbeats queue the tick; without a card the tick creates one. Both
 * the day the item left and the day it is on are recomputed.
 */
export async function editInboxItemWithClient(
  client: PoolClient,
  config: AlldotsTickActionConfig,
  input: EditInboxItemInput,
): Promise<{ itemId: string }> {
  const item = await lockLiveInboxItem(client, config.inboxDatabaseId, input.itemId);
  const type =
    typeof input.typeId === "string"
      ? await lockActiveInboxType(client, config.inboxItemTypesDatabaseId, input.typeId)
      : null;
  const cardConfiguration = await resolveInboxTypeCardConfiguration(client, config.processingProposalsDatabaseId);
  const card = primaryCardOf(await reserveInboxTypeCards(client, item.id, cardConfiguration));
  if (card?.properties.status === "confirmed" && readSpaceConfirmMark(card) !== null) throw inboxCardInSpaceError();

  const blobIdOf = await assertAttachmentChanges(client, item, input);
  await requireAttachableBlobs(client, input.addAttachments, "addAttachments");
  const changesType =
    input.typeId !== undefined && (await typeChanges(client, config.inboxDatabaseId, item.id, input.typeId));
  const previous = card === null ? null : previousEnvelopeOf(card);
  // Resolved before any write, so an unavailable target is refused with nothing written.
  const destination = changesType && type !== null ? await destinationOfType(client, type, previous) : null;

  const reversal =
    card?.properties.status === "confirmed"
      ? await reverseConfirmationWithClient(client, card, input.actingUserId)
      : null;

  // The card leaves its locked state before the item's `type` edge is replaced, whose lock hook refuses a change under
  // a `confirmed` or `rejected` card.
  if (card !== null) {
    const retained = destination === null ? null : retainForDestination(card, previous, destination);
    const cardPatch: Record<string, unknown> = {
      status: "computing",
      history: appendHistoryEntry(card.properties.history, SOURCE_EDITED_MESSAGE, "user", { kind: "sourceEdited" }),
      ...(card.properties.invalidReason === undefined || card.properties.invalidReason === null
        ? {}
        : { invalidReason: null }),
      ...(retained === null ? {} : { userOverrides: retained.userOverrides, userEditedKeys: retained.userEditedKeys }),
      ...(reversal?.cardPatch ?? {}),
    };
    await updateItemWithClient(
      client,
      { databaseId: card.databaseId, itemId: card.id, propertiesPatch: cardPatch },
      {
        allowedSystemKeys: Object.keys(cardPatch),
        ...(reversal === null ? {} : { writer: EDITING_USER_WRITER }),
        actingUserId: input.actingUserId,
      },
    );
    publishInboxCardChange(client, card.id, "updated");
  }

  const propertiesPatch: Record<string, unknown> = {
    ...(input.text === undefined ? {} : { text: input.text }),
    ...(input.date === undefined ? {} : { date: input.date }),
    ...(input.time === undefined ? {} : { time: input.time }),
  };
  if (Object.keys(propertiesPatch).length > 0) {
    await updateItemWithClient(
      client,
      { databaseId: config.inboxDatabaseId, itemId: item.id, propertiesPatch },
      { writer: EDITING_USER_WRITER, actingUserId: input.actingUserId },
    );
  }
  const journalDay = await relationOf(client, config.inboxDatabaseId, "journalDay");
  const days =
    input.date !== undefined && input.date !== item.properties.date
      ? await moveToDay(client, config.inboxDatabaseId, item, input.date, input.actingUserId)
      : await relatedIds(client, journalDay.definitionId, item.id);
  if (changesType && input.typeId !== undefined) {
    await replaceTypeEdges(client, config, {
      itemId: item.id,
      typeId: input.typeId,
      ...(input.actingUserId === undefined ? {} : { actingUserId: input.actingUserId }),
    });
  }

  await removeAttachments(client, input.removeAttachmentIds, blobIdOf);
  if (input.addAttachments.length > 0) {
    const attachmentIds = await insertInboxAttachments(client, item.id, input.addAttachments);
    for (const attachmentId of attachmentIds) await enqueueInboxAttachmentMetadata(client, attachmentId);
  }

  await triggerOnItemEventHeartbeats(client, config.inboxDatabaseId, "update", item.id);
  // In this transaction rather than as a job, so the day read right after the answer already lists the change.
  for (const dayId of new Set(days)) await recomputeJournalInboxDayWithClient(client, dayId);
  return { itemId: item.id };
}

/**
 * `DELETE /api/inbox/items/:id`, in the caller's transaction, with the edit's lock order. Each live card of the item
 * leaves the Inbox stack: a `confirmed` card's confirmation is reversed first, except that the items of a card
 * confirmed into a space stay there (409 `inbox_card_in_space` while they are being created), then every card that is
 * not already `rejected` is discarded as `rejected` with a `sourceDeleted` reason, as a user's discard of the invalid
 * card the tick would otherwise write. Reopening it while the item is in Trash makes it `invalid`; restoring the item
 * lets reopening revalidate it. The item then goes to Trash as the user, and its day is recomputed.
 */
export async function deleteInboxItemWithClient(
  client: PoolClient,
  config: AlldotsTickActionConfig,
  input: { itemId: string; actingUserId?: string },
): Promise<void> {
  const item = await lockLiveInboxItem(client, config.inboxDatabaseId, input.itemId);
  const cardConfiguration = await resolveInboxTypeCardConfiguration(client, config.processingProposalsDatabaseId);
  const cards = await reserveInboxTypeCards(client, item.id, cardConfiguration);
  if (cards.some((card) => card.properties.status === "confirmed" && readSpaceConfirmMark(card)?.state === "writing")) {
    throw inboxCardInSpaceError();
  }
  const invalidReason: InvalidReason = {
    code: "sourceDeleted",
    field: "",
    itemId: item.id,
    label: invalidReasonLabel(item),
  };
  for (const card of cards) {
    if (card.properties.status === "rejected") continue;
    const inSpace = readSpaceConfirmMark(card) !== null;
    const reversal =
      card.properties.status !== "confirmed"
        ? null
        : inSpace
          ? { cardPatch: { resultItemId: null, resultLabel: null, results: null, [SPACE_CONFIRM_PROPERTY_KEY]: null } }
          : await reverseConfirmationWithClient(client, card, input.actingUserId);
    const cardPatch: Record<string, unknown> = {
      status: "rejected",
      invalidReason,
      history: appendHistoryEntry(card.properties.history, SOURCE_DELETED_MESSAGE, "user", { kind: "rejected" }),
      ...(reversal?.cardPatch ?? {}),
    };
    await updateItemWithClient(
      client,
      { databaseId: card.databaseId, itemId: card.id, propertiesPatch: cardPatch },
      {
        allowedSystemKeys: Object.keys(cardPatch),
        ...(reversal === null ? {} : { writer: EDITING_USER_WRITER }),
        actingUserId: input.actingUserId,
      },
    );
    publishInboxCardChange(client, card.id, "closed");
  }
  const journalDay = await relationOf(client, config.inboxDatabaseId, "journalDay");
  const days = await relatedIds(client, journalDay.definitionId, item.id);
  await itemDeleteWithClient(client, config.inboxDatabaseId, item.id, {
    queueAffinity: createActionQueueAffinity(),
    writer: EDITING_USER_WRITER,
    ...(input.actingUserId === undefined ? {} : { actingUserId: input.actingUserId }),
  });
  // In this transaction rather than as a job, so the day read right after the answer already lists the change.
  for (const dayId of new Set(days)) await recomputeJournalInboxDayWithClient(client, dayId);
}
