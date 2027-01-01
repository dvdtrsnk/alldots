import { withSavepoint } from "../db/pool.js";
import type { PoolClient } from "pg";
import { readPageBlocks } from "@alldots/block-model";
import type { GenericOperationName, SempBlockEdit, SempCreatedState, SempRecordedChange } from "@alldots/shared";
import { boundValue } from "../agentRuns/agentRunStepPages.js";
import { getItemsByIds, getItemsByIdsIncludingDeleted } from "../chokePoint/itemsStore.js";
import { readItemPatchChangeMetadata } from "../chokePoint/itemPatchChangeMetadata.js";
import { listPropertiesByDatabase, listPropertiesByIds } from "../chokePoint/propertiesStore.js";
import { listLinkedItemIds } from "../chokePoint/relationsStore.js";
import { isRepeatedRelationPut, readReplacedRelationMetadata } from "../chokePoint/repeatedRelationPuts.js";
import { loadDocWithClient } from "../docs/docPersistence.js";
import { getDocByItemId } from "../docs/docsStore.js";
import {
  pageBlockStates,
  sameBlockState,
  type RecordedPageEdit,
  type RecordedRelationSet,
} from "../docs/pageEditRecorder.js";
import { isSensitiveItemContent } from "../docs/sensitiveItemContent.js";
import type { ItemRow } from "../types.js";

/**
 * Turns what one operation wrote into the change entries a reply keeps: the item-level part from the operation's
 * arguments and answer, the page part from the recorded block edits.
 */

/** The content kept for one entry, in characters of its JSON; a larger one is listed but not reviewable. */
export const SEMP_EDIT_MAX_CHARS = 200_000;

/** Parts of a write with no inverse. */
const IRREVERSIBLE_OPERATIONS: ReadonlySet<GenericOperationName> = new Set<GenericOperationName>([
  "page.rename",
  "page.convertToBlock",
  "page.mergeJournalDuplicates",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** The items the operation created, from its answer. */
function createdItemIds(operation: GenericOperationName, output: unknown): string[] {
  if (!isRecord(output)) return [];
  if (operation === "item.create") return stringOf(output.id) ? [String(output.id)] : [];
  if (operation === "page.duplicate") return stringOf(output.pageItemId) ? [String(output.pageItemId)] : [];
  if (operation !== "page.createSubpage" || !Array.isArray(output.pages)) return [];
  return output.pages.flatMap((page: unknown) => (isRecord(page) ? (stringOf(page.pageItemId) ?? []) : []));
}

interface InitialLinks {
  propertyKey: string;
  targetItemIds: string[];
}

/** The relations of an `item.create` call that name at least one target. */
function initialLinks(args: Record<string, unknown>): InitialLinks[] {
  if (!Array.isArray(args.relations)) return [];
  return args.relations.flatMap((relation: unknown) => {
    if (!isRecord(relation) || typeof relation.propertyKey !== "string" || !Array.isArray(relation.targetItemIds)) {
      return [];
    }
    const targetItemIds = relation.targetItemIds.flatMap((target: unknown) => stringOf(target) ?? []);
    return targetItemIds.length === 0 ? [] : [{ propertyKey: relation.propertyKey, targetItemIds }];
  });
}

/** The keys a creating call gave the item: its properties and the relations it linked. */
export function createdKeys(args: Record<string, unknown>): string[] {
  const properties = isRecord(args.properties) ? Object.keys(args.properties) : [];
  return [...new Set([...properties, ...initialLinks(args).map((link) => link.propertyKey)])];
}

/** The links an `item.create` call made, as the puts a review lists. */
async function createdLinks(
  client: PoolClient,
  args: Record<string, unknown>,
  output: unknown,
): Promise<NonNullable<ItemWrite["edit"]["relations"]>> {
  const links = initialLinks(args);
  const databaseId = isRecord(output) ? stringOf(output.databaseId) : undefined;
  if (links.length === 0 || databaseId === undefined) return [];
  const definitions = await listPropertiesByDatabase(client, databaseId);
  return links.flatMap(({ propertyKey, targetItemIds }) => {
    const property = definitions.find((entry) => entry.key === propertyKey && entry.type === "relation");
    if (!property) return [];
    return [...new Set(targetItemIds)].map((targetItemId) => ({
      relationPropertyId: property.id,
      targetItemId,
      op: "put" as const,
    }));
  });
}

interface ItemWrite {
  itemId: string;
  change: SempRecordedChange["change"];
  changedKeys: string[];
  before?: Record<string, unknown>;
  edit: NonNullable<SempRecordedChange["edit"]>;
}

function patchWrite(args: Record<string, unknown>, output: unknown): ItemWrite[] {
  if (!isRecord(args.properties) || !isRecord(output)) return [];
  const itemId = stringOf(output.id);
  if (itemId === undefined) return [];
  const previous = isRecord(output.previous) ? output.previous : {};
  const stored = isRecord(output.properties) ? output.properties : {};
  const properties: NonNullable<ItemWrite["edit"]["properties"]> = {};
  const before: Record<string, unknown> = {};
  // A long text is left out of the card and kept for the review and the revert only.
  const eligible = readItemPatchChangeMetadata(output);
  for (const key of Object.keys(args.properties)) {
    const was = previous[key] ?? null;
    const now = stored[key] ?? null;
    if (JSON.stringify(was) === JSON.stringify(now)) continue;
    properties[key] = { before: was, after: now };
    if (eligible?.get(key) === true) before[key] = boundValue(was);
  }
  const changedKeys = Object.keys(properties);
  if (changedKeys.length === 0) return [];
  return [{ itemId, change: "updated", changedKeys, before, edit: { properties } }];
}

async function relationWrite(
  client: PoolClient,
  op: "put" | "delete",
  args: Record<string, unknown>,
  output: unknown,
): Promise<ItemWrite[]> {
  const repeated = op === "put" && isRepeatedRelationPut(output);
  // A put of an edge that was there already, which left its metadata as it was, wrote nothing to tell.
  if (repeated && !readReplacedRelationMetadata(output)) return [];
  const itemId = stringOf(args.callerItemId);
  const relationPropertyId = stringOf(args.relationPropertyId);
  const targetItemId = stringOf(args.targetItemId);
  if (itemId === undefined || relationPropertyId === undefined || targetItemId === undefined) return [];
  const [property] = await listPropertiesByIds(client, [relationPropertyId]);
  const changedKeys = property ? [property.key] : [];
  // The metadata from before is not kept, so nothing can put it back.
  if (repeated) return [{ itemId, change: "updated", changedKeys, edit: { irreversible: true } }];
  return [
    {
      itemId,
      change: "updated",
      changedKeys,
      edit: {
        relations: [
          {
            relationPropertyId,
            targetItemId,
            op,
            ...(op === "delete" && isRecord(output) && isRecord(output.metadata) ? { metadata: output.metadata } : {}),
          },
        ],
      },
    },
  ];
}

/** A replaced page trashes the subpages it no longer links, which a revert has to bring back. */
function trashedSubpageWrites(output: unknown): ItemWrite[] {
  if (!isRecord(output) || !Array.isArray(output.trashedPages)) return [];
  return output.trashedPages.flatMap((page: unknown) => {
    const itemId = isRecord(page) ? stringOf(page.pageItemId) : undefined;
    return itemId === undefined ? [] : [{ itemId, change: "deleted" as const, changedKeys: [], edit: {} }];
  });
}

async function itemWrites(
  client: PoolClient,
  operation: GenericOperationName,
  args: unknown,
  output: unknown,
): Promise<ItemWrite[]> {
  if (!isRecord(args)) return [];
  const links = operation === "item.create" ? await createdLinks(client, args, output) : [];
  const created = createdItemIds(operation, output).map((itemId): ItemWrite => ({
    itemId,
    change: "created",
    changedKeys: createdKeys(args),
    edit: links.length > 0 ? { relations: links } : {},
  }));
  if (created.length > 0) return created;
  if (operation === "item.patch") return patchWrite(args, output);
  if (operation === "item.delete" || operation === "item.restore") {
    const itemId = stringOf(args.itemId);
    const change = operation === "item.delete" ? "deleted" : "restored";
    return itemId === undefined ? [] : [{ itemId, change, changedKeys: [], edit: {} }];
  }
  if (operation === "page.replace") return trashedSubpageWrites(output);
  if (operation === "relation.put") return relationWrite(client, "put", args, output);
  if (operation === "relation.delete") return relationWrite(client, "delete", args, output);
  return [];
}

async function createdState(client: PoolClient, itemId: string, items: readonly ItemRow[]): Promise<SempCreatedState> {
  const properties = items.find((item) => item.id === itemId)?.properties ?? {};
  const links = await listLinkedItemIds(client, itemId);
  const doc = await getDocByItemId(client, itemId);
  if (doc?.kind !== "page") return { properties, blocks: [], links };
  const loaded = await loadDocWithClient(client, doc.id);
  try {
    return { properties, blocks: pageBlockStates(readPageBlocks(loaded)), links };
  } finally {
    loaded.destroy();
  }
}

/** What each live item the write created or restored holds, for those of this tenant. */
async function broughtStates(
  client: PoolClient,
  itemIds: readonly string[],
): Promise<NonNullable<CreatedState["brought"]>> {
  const items = await getItemsByIds(client, [...itemIds]);
  const states: NonNullable<CreatedState["brought"]> = [];
  for (const { id } of items) {
    const sensitive = await isSensitiveItemContent(client, id);
    states.push({ itemId: id, ...(sensitive ? {} : { state: await createdState(client, id, items) }) });
  }
  return states;
}

/** Must run in the tenant the operation wrote in. */
export async function buildRecordedItemChanges(
  client: PoolClient,
  operation: GenericOperationName,
  args: unknown,
  output: unknown,
  /** The items the operation created or restored. */
  brought: readonly string[] = [],
): Promise<SempRecordedChange[]> {
  const writes = await itemWrites(client, operation, args, output);
  if (writes.length === 0) return [];
  const items = await getItemsByIdsIncludingDeleted(client, [...new Set(writes.map((write) => write.itemId))]);
  const databaseOf = new Map(items.map((item) => [item.id, item.databaseId]));
  const states = writes.some((write) => write.change === "created" || write.change === "restored")
    ? await broughtStates(client, brought)
    : [];
  const changes: SempRecordedChange[] = [];
  for (const { before, edit, ...write } of writes) {
    const databaseId = databaseOf.get(write.itemId);
    if (databaseId === undefined) continue;
    const sensitive = await isSensitiveItemContent(client, write.itemId);
    // A replayed create and a restore of a live item made nothing, so there is nothing of theirs to take back.
    if (!sensitive && (write.change === "created" || write.change === "restored") && brought.includes(write.itemId)) {
      edit.created = {
        ...(await createdState(client, write.itemId, items)),
        brought: states.filter((state) => state.itemId !== write.itemId),
      };
    }
    changes.push({
      ...write,
      databaseId,
      ...(sensitive || before === undefined || Object.keys(before).length === 0 ? {} : { before }),
      ...(sensitive ? {} : { edit }),
    });
  }
  return changes;
}

function pageChange(operation: GenericOperationName, page: RecordedPageEdit): SempRecordedChange {
  return {
    itemId: page.itemId,
    databaseId: page.databaseId,
    change: "updated",
    changedKeys: [],
    ...(page.sensitive
      ? {}
      : {
          edit: { blocks: page.blocks, ...(IRREVERSIBLE_OPERATIONS.has(operation) ? { irreversible: true } : {}) },
        }),
  };
}

/** The removed edge comes first: a revert goes backwards, and the old one cannot return while the new one stands. */
function relationSetChange(set: RecordedRelationSet): SempRecordedChange {
  const { itemId, databaseId, relationPropertyId, removed, addedTargetItemId } = set;
  const relations: NonNullable<NonNullable<SempRecordedChange["edit"]>["relations"]> = [
    ...(removed ? [{ relationPropertyId, ...removed, op: "delete" as const }] : []),
    ...(addedTargetItemId === null
      ? []
      : [{ relationPropertyId, targetItemId: addedTargetItemId, op: "put" as const }]),
  ];
  return {
    itemId,
    databaseId,
    change: "updated",
    changedKeys: [set.propertyKey],
    ...(set.sensitive ? {} : { edit: { relations } }),
  };
}

function mergeBlockEdits(first: readonly SempBlockEdit[], next: readonly SempBlockEdit[]): SempBlockEdit[] {
  const byId = new Map(first.map((edit) => [edit.id, edit]));
  for (const edit of next) {
    const earlier = byId.get(edit.id);
    byId.set(edit.id, earlier ? { ...earlier, after: edit.after } : edit);
  }
  return [...byId.values()].filter(({ before, after }) =>
    before === null || after === null ? before !== null || after !== null : !sameBlockState(before, after),
  );
}

type Edit = NonNullable<SempRecordedChange["edit"]>;
type CreatedState = NonNullable<Edit["created"]>;

/** What a created item holds once a later write of the reply is applied to it. */
function createdAfter(created: CreatedState, next: Edit): CreatedState {
  const properties = { ...created.properties };
  for (const [key, value] of Object.entries(next.properties ?? {})) properties[key] = value.after;
  const blocks = new Map(created.blocks.map((block) => [block.id, block.state]));
  for (const edit of next.blocks ?? []) {
    if (edit.after === null) blocks.delete(edit.id);
    else blocks.set(edit.id, edit.after);
  }
  const links = new Set(created.links);
  for (const relation of next.relations ?? []) if (relation.op === "put") links.add(relation.targetItemId);
  return { ...created, properties, blocks: [...blocks].map(([id, state]) => ({ id, state })), links: [...links] };
}

function mergeEdits(first: Edit, next: Edit): Edit {
  const properties = { ...first.properties };
  for (const [key, value] of Object.entries(next.properties ?? {})) {
    const earlier = properties[key];
    properties[key] = earlier ? { before: earlier.before, after: value.after } : value;
  }
  const relations = [...(first.relations ?? [])];
  for (const relation of next.relations ?? []) {
    const inverse = relations.findIndex(
      (entry) =>
        entry.relationPropertyId === relation.relationPropertyId &&
        entry.targetItemId === relation.targetItemId &&
        entry.op !== relation.op,
    );
    if (inverse === -1) relations.push(relation);
    else relations.splice(inverse, 1);
  }
  const blocks = mergeBlockEdits(first.blocks ?? [], next.blocks ?? []);
  return {
    ...(Object.keys(properties).length > 0 ? { properties } : {}),
    ...(relations.length > 0 ? { relations } : {}),
    ...(blocks.length > 0 ? { blocks } : {}),
    ...(first.created ? { created: createdAfter(first.created, next) } : {}),
    ...(first.irreversible || next.irreversible ? { irreversible: true } : {}),
  };
}

type ChangeKind = SempRecordedChange["change"];

/** The kind of the last write, except where that would have a revert delete or keep the wrong thing. */
function mergedKind(first: ChangeKind, next: ChangeKind): ChangeKind {
  if (first === "created" && next !== "deleted") return "created";
  if (first === "deleted" && next === "restored") return "updated";
  // The trash of an item takes the blocks of its subpages out of its page.
  if (first === "deleted" && next === "updated") return "deleted";
  if (first === "restored" && next === "updated") return "restored";
  return next;
}

/**
 * One entry per item in order of first write. Content is
 * dropped from the whole entry when any of its writes may not keep it, or when it grows past the cap.
 */
export function mergeRecordedChanges<T extends SempRecordedChange>(changes: readonly T[]): T[] {
  const merged = new Map<string, T>();
  for (const next of changes) {
    const first = merged.get(next.itemId);
    if (!first) {
      merged.set(next.itemId, next);
      continue;
    }
    // Each key keeps the `before` of its first change; a later value is never taken for a first change that had none.
    const before: Record<string, unknown> = { ...first.before };
    for (const key of next.changedKeys) {
      if (first.changedKeys.includes(key) || next.before === undefined || !Object.hasOwn(next.before, key)) continue;
      before[key] = next.before[key];
    }
    const { edit: firstEdit, before: _first, ...base } = first;
    merged.set(next.itemId, {
      ...base,
      change: mergedKind(first.change, next.change),
      changedKeys: [...new Set([...first.changedKeys, ...next.changedKeys])],
      ...(first.change !== "created" && Object.keys(before).length > 0 ? { before } : {}),
      // Deleting what the turn itself created leaves nothing a revert could bring back.
      ...(firstEdit && next.edit
        ? {
            edit: {
              ...mergeEdits(firstEdit, next.edit),
              // An item that was in the trash before the reply restored it has nothing to bring back either.
              ...((first.change === "created" || first.change === "restored") && next.change === "deleted"
                ? { irreversible: true }
                : {}),
            },
          }
        : {}),
    } as T);
  }
  return [...merged.values()].map(capEdit);
}

function overCap(edit: Edit): boolean {
  return JSON.stringify(edit).length > SEMP_EDIT_MAX_CHARS;
}

/** What the items that came along held goes first, which leaves an undo that takes the item back only alone. */
function capEdit<T extends SempRecordedChange>(change: T): T {
  if (!change.edit || !overCap(change.edit)) return change;
  if (change.edit.created?.brought !== undefined) {
    const brought = change.edit.created.brought.map(({ itemId }) => ({ itemId }));
    const edit = { ...change.edit, created: { ...change.edit.created, brought } };
    if (!overCap(edit)) return { ...change, edit };
  }
  const { edit: _edit, ...rest } = change;
  return rest as T;
}

/** Everything one operation wrote: its item-level entries and the pages it wrote to. */
export function recordedOperationChanges(
  operation: GenericOperationName,
  itemChanges: readonly SempRecordedChange[],
  pages: readonly RecordedPageEdit[],
  relationSets: readonly RecordedRelationSet[] = [],
): SempRecordedChange[] {
  // A hook of another write can move an edge too; only what a `relation.set` was asked for is its reply's doing.
  const sets = operation === "relation.set" ? relationSets.map(relationSetChange) : [];
  return mergeRecordedChanges([...itemChanges, ...sets, ...pages.map((page) => pageChange(operation, page))]);
}

/**
 * What an approved operation changed, read on the transaction that executed it. It runs in a savepoint, so a failure
 * leaves that transaction, and the write on it, able to commit.
 */
export async function buildSavepointedOperationChanges(
  client: PoolClient,
  operation: GenericOperationName,
  args: unknown,
  output: unknown,
  recorded: {
    pages: readonly RecordedPageEdit[];
    relationSets: readonly RecordedRelationSet[];
    brought: readonly string[];
  },
): Promise<SempRecordedChange[]> {
  return withSavepoint(client, async () => {
    // The delete answers `null` for a row that left the database after the check, which changed nothing.
    const items =
      output === null ? [] : await buildRecordedItemChanges(client, operation, args, output, recorded.brought);
    return recordedOperationChanges(operation, items, recorded.pages, recorded.relationSets);
  });
}
