import type { SempChangeEdit, SempRecordedChange } from "@alldots/shared";
import type { AgentRunEventRow } from "../agentRuns/agentRunEventsStore.js";
import { boundValue } from "../agentRuns/agentRunStepPages.js";
import type { SempReplyTargets } from "./sempReplyTargets.js";
import { mergeRecordedChanges } from "./sempRecordedChanges.js";
import {
  pairSempToolCalls,
  sempToolCallApprovalRequestId,
  sempToolCallCreatedItemId,
  sempToolCallResultItem,
  sempUuid,
  type SempToolCall,
} from "./sempReplyToolCalls.js";

/**
 * The items a Semp reply changed, stored on the assistant message so the set outlives event retention; items keep
 * no author or history to rebuild it from.
 */

export type SempReplyChangeKind = "created" | "updated" | "deleted" | "restored" | "revised";

export interface SempReplyChange {
  itemId: string;
  databaseId: string;
  /** The shared project that holds the item, absent for one of the person's own tenant. */
  spaceId?: string;
  change: SempReplyChangeKind;
  changedKeys: string[];
  /** Values before the reply's first change of each key; absent for created items and sensitive databases. */
  before?: Record<string, unknown>;
  /** The card a `revised` change belongs to; no mapping sets it yet. */
  proposalId?: string;
  /** What to draw and undo, absent for content that may not be kept. */
  edit?: SempChangeEdit;
  /** When the person undid this entry. */
  revertedAt?: string;
  /** Why the undo left part of it in place. */
  revertConflict?: "changedSince" | "notRevertible";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Receives only calls that ran and did not fail (approval-request calls and unmapped tools are filtered out).
 * Returns `null` only when the item or database cannot be placed. Keys hidden by redacted arguments are left
 * out, but the call is still an entry because its result proves it ran.
 */
type ChangeMapping = (call: SempToolCall, targets: SempReplyTargets) => SempReplyChange | null;

/**
 * The result's item, else the one the arguments name. The database is where `targets` (tenant-scoped) found the
 * item, never one the stored text names; an item not found makes no entry.
 */
function changedItem(call: SempToolCall, targets: SempReplyTargets): ChangedItem | null {
  return placed(sempUuid(sempToolCallResultItem(call)?.id ?? call.targetItemId ?? call.args.itemId), targets);
}

type ChangedItem = Pick<SempReplyChange, "itemId" | "databaseId" | "spaceId">;

/** Where the item is, `null` when no tenant of the targets holds it. */
function placed(itemId: string | null, targets: SempReplyTargets): ChangedItem | null {
  const item = itemId === null ? undefined : targets.items.get(itemId);
  if (itemId === null || item === undefined) return null;
  const { databaseId, spaceId } = item;
  return { itemId, databaseId, ...(spaceId === undefined ? {} : { spaceId }) };
}

/** Marked sensitive, redacted, or not placeable. */
function isSensitive(call: SempToolCall, databaseId: string, targets: SempReplyTargets): boolean {
  const database = targets.databases.get(databaseId);
  return call.redacted || database === undefined || database.sensitive;
}

/** Keys of `properties` and linked `relations`; none when the arguments were stored redacted. */
function createdKeys(args: SempToolCall["args"]): string[] {
  const keys = new Set(isRecord(args.properties) ? Object.keys(args.properties) : []);
  if (Array.isArray(args.relations)) {
    for (const relation of args.relations as unknown[]) {
      if (isRecord(relation) && typeof relation.propertyKey === "string" && hasEntries(relation.targetItemIds)) {
        keys.add(relation.propertyKey);
      }
    }
  }
  return [...keys];
}

function hasEntries(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

/**
 * The id falls back to `details.createdItemId`, so a create in a sensitive database (redacted result) is still an
 * entry. No `before`, so nothing of the content is stored.
 */
const createdItem: ChangeMapping = (call, targets) => {
  const item = placed(sempToolCallCreatedItemId(call), targets);
  return item ? { ...item, change: "created", changedKeys: createdKeys(call.args) } : null;
};

const patchedItem: ChangeMapping = (call, targets) => {
  const item = changedItem(call, targets);
  if (!item) return null;
  const changes = call.result?.details?.changes ?? [];
  const before: Record<string, unknown> = {};
  if (!isSensitive(call, item.databaseId, targets)) {
    for (const change of changes) if (change.before !== undefined) before[change.key] = boundValue(change.before);
  }
  return {
    ...item,
    change: "updated",
    changedKeys: changes.map((change) => change.key),
    ...(Object.keys(before).length > 0 ? { before } : {}),
  };
};

function wholeItem(change: "deleted" | "restored"): ChangeMapping {
  return (call, targets) => {
    const item = changedItem(call, targets);
    return item ? { ...item, change, changedKeys: [] } : null;
  };
}

/**
 * A link written or removed updates the calling item (`targetItemId`, else the argument) under the relation
 * property's key, which comes from the arguments only; redacted arguments give an entry with no key.
 */
const relationChange: ChangeMapping = (call, targets) => {
  const item = placed(sempUuid(call.targetItemId ?? call.args.callerItemId), targets);
  if (!item) return null;
  const propertyId = sempUuid(call.args.relationPropertyId);
  const property = propertyId === null ? undefined : targets.properties.get(propertyId);
  return { ...item, change: "updated", changedKeys: property ? [property.key] : [] };
};

/** A module adding an item-changing agent tool adds its entry here. */
const CHANGE_MAPPINGS: Readonly<Record<string, ChangeMapping>> = {
  "item.create": createdItem,
  "item.patch": patchedItem,
  "item.delete": wholeItem("deleted"),
  "item.restore": wholeItem("restored"),
  "relation.put": relationChange,
  "relation.set": relationChange,
  "relation.delete": relationChange,
};

/**
 * A call that recorded its writes is taken from them, one that changed nothing included; the mappings above cover the
 * calls that could not be recorded. As there, an item that is not found makes no entry: nothing would say whose
 * earlier values it holds.
 */
function recordedChanges(call: SempToolCall, targets: SempReplyTargets): SempReplyChange[] | undefined {
  return call.result?.details?.edits?.flatMap((change) => {
    const item = targets.items.get(change.itemId);
    if (item === undefined) return [];
    return { ...change, ...(item.spaceId === undefined ? {} : { spaceId: item.spaceId }) };
  });
}

/** One entry per item in order of first change; `[]` when nothing changed. */
export function projectSempReplyChanges(input: {
  events: readonly AgentRunEventRow[];
  targets: SempReplyTargets;
}): SempReplyChange[] {
  const changes: SempReplyChange[] = [];
  for (const call of pairSempToolCalls(input.events)) {
    if (call.operation === undefined || call.result === null || call.failed) continue;
    if (sempToolCallApprovalRequestId(call) !== undefined) continue;
    const recorded = recordedChanges(call, input.targets);
    if (recorded !== undefined) {
      changes.push(...recorded);
      continue;
    }
    const change = CHANGE_MAPPINGS[call.operation]?.(call, input.targets);
    if (change) changes.push(change);
  }
  return mergeRecordedChanges(changes as (SempReplyChange & SempRecordedChange)[]);
}
