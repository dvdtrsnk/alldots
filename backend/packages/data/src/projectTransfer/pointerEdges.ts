// An edge a late request asks for between an item of the user's personal tenant and one of a space: kept as a row of
// `personal_space_links` in the personal tenant, since no edge crosses tenants.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { withTransaction } from "../db/pool.js";
import { CardinalityViolationError, ConflictError } from "../errors.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import { loadRelationEdgeContext } from "../chokePoint/relationEdgeContext.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { setRelationWithClient, type RelationEdge } from "../chokePoint/relationOps.js";
import type { RelationEdgeWriteHook } from "../chokePoint/hooks.js";
import {
  addedEdge,
  isSingleValuedSide,
  lockRelationCardinality,
  type AddedEdge,
} from "../chokePoint/relationPointerValues.js";
import { inPlace, personalPlace, type MovedItemUser, type TenantPlace } from "./locateMovedItem.js";
import { removeOwnRecordLink } from "./sharedHealthRecords/lifecycle.js";
import {
  deletePersonalSpaceLink,
  deletePersonalSpaceLinkOfEnds,
  deletePersonalSpaceLinks,
  endColumns,
  lockPointerEnd,
  lockPointerTargets,
  upsertPersonalSpaceLink,
} from "./personalSpaceLinksStore.js";
import { queueCopiesOfWrittenItems } from "./sharedCopyQueue.js";
import { readSystemSchema, type SystemSchema } from "./systemSchema.js";
import { THREADS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { clearSharedProjectParent } from "../projects/sharedProjectPlacesStore.js";

export interface PointerEdgeRequest {
  /** The item of the request's path, and the tenant that holds it. */
  subjectId: string;
  subject: TenantPlace;
  targetId: string;
  target: TenantPlace;
  /** The relation property of the subject. */
  propertyKey: string;
}

/** The ends of a pointer in the order of the relation's sides. */
interface PointerEnds {
  databaseKey: string;
  relationKey: string;
  itemATenantId: string;
  itemA: string;
  itemBTenantId: string;
  itemB: string;
  /** Of the subject's tenant, as an edge names it. */
  definitionId: string;
}

const metadataSchema = z.record(z.string(), z.unknown());

interface RelationName {
  databaseKey: string;
  relationKey: string;
  side: "a" | "b";
  definitionId: string;
}

/** The relation of `propertyKey` as a pointer names it, by the property on its side a. */
function relationName(schema: SystemSchema, databaseId: string, propertyKey: string): RelationName | null {
  const databaseKey = [...schema.databases].find(([, id]) => id === databaseId)?.[0];
  const definition = schema.properties.get(`${databaseKey}.${propertyKey}`)?.definition;
  if (!definition) return null;
  const sideA = [...schema.properties].find(
    ([, property]) => property.definition?.id === definition.id && property.definition.side === "a",
  );
  if (!sideA) return null;
  const [name, property] = sideA;
  return {
    databaseKey: name.slice(0, -property.key.length - 1),
    relationKey: property.key,
    side: definition.side,
    definitionId: definition.id,
  };
}

async function databaseOf(client: PoolClient, itemId: string): Promise<string | undefined> {
  const { rows } = await client.query<{ database_id: string }>(
    "SELECT database_id FROM items WHERE tenant_id = app_tenant_default() AND id = $1",
    [itemId],
  );
  return rows[0]?.database_id;
}

async function edgeTargetOf(
  client: PoolClient,
  relation: Pick<RelationName, "definitionId" | "side">,
  subjectId: string,
): Promise<string | null> {
  const [own, other] = endColumns(relation.side);
  // Both column names are literals, chosen by `endColumns`.
  const { rows } = await client.query<{ target_id: string }>(
    `SELECT r.${other} AS target_id
       FROM item_relations r JOIN items t ON t.tenant_id = r.tenant_id AND t.id = r.${other}
      WHERE r.tenant_id = app_tenant_default() AND r.relation_definition_id = $1 AND r.${own} = $2
        AND t.deleted_at IS NULL`,
    [relation.definitionId, subjectId],
  );
  return rows[0]?.target_id ?? null;
}

/** The relation of a database's property and the key of the database at its other side. */
interface PointableRelation extends RelationName {
  targetDatabaseKey: string;
  /** Whether an item holds at most one target by the property. */
  single: boolean;
  /** Whether a target is held by at most one item. */
  targetSingle: boolean;
  /** Whether only the process that owns the property writes it. */
  system: boolean;
}

/** Which ends of a relation hold one item, seen from the side `side`. */
function heldOnce(cardinality: string, side: "a" | "b"): { single: boolean; targetSingle: boolean } {
  return {
    single: isSingleValuedSide(cardinality, side === "a"),
    targetSingle: isSingleValuedSide(cardinality, side === "b"),
  };
}

function pointableRelation(
  pool: Pool,
  user: MovedItemUser,
  subject: TenantPlace,
  databaseId: string,
  propertyKey: string,
): Promise<PointableRelation | null> {
  return inPlace(user, subject, () =>
    withTransaction(pool, async (client) => {
      const schema = await readSystemSchema(client);
      const name = relationName(schema, databaseId, propertyKey);
      // A thread's link to a project of a space is added by `mail/` alone, which puts its source in the space.
      if (!name || (name.databaseKey === THREADS_MODULE_ID && name.relationKey === "project")) return null;
      const databaseKey = [...schema.databases].find(([, id]) => id === databaseId)?.[0];
      const property = schema.properties.get(`${databaseKey}.${propertyKey}`);
      if (!property) return null;
      const context = await loadRelationEdgeContext(client, property.id);
      const { targetDatabaseId, reldef } = context;
      const targetDatabaseKey = [...schema.databases].find(([, id]) => id === targetDatabaseId)?.[0];
      const { single, targetSingle } = heldOnce(reldef.cardinality, name.side);
      const system = context.property.owner === "system";
      return targetDatabaseKey === undefined ? null : { ...name, targetDatabaseKey, single, targetSingle, system };
    }),
  );
}

/** Whether the target is an item of the database the relation leads to, as the tenant that holds it has it. */
function isTargetOf(
  pool: Pool,
  user: MovedItemUser,
  target: TenantPlace,
  targetId: string,
  databaseKey: string,
  trashedToo = false,
): Promise<boolean> {
  return inPlace(user, target, () =>
    withTransaction(pool, async (client) => {
      const databaseId = (await readSystemSchema(client)).databases.get(databaseKey);
      if (databaseId === undefined) return false;
      const item = await getItemById(client, databaseId, targetId);
      return item !== null && (trashedToo || item.deletedAt === null);
    }),
  );
}

/**
 * The relation by which an item of the database can point at `targetId` of another tenant, or `null` when it cannot.
 */
export async function canPoint(
  pool: Pool,
  user: MovedItemUser,
  subject: TenantPlace,
  databaseId: string,
  propertyKey: string,
  target: TenantPlace,
  targetId: string,
): Promise<{ single: boolean; system: boolean } | null> {
  const relation = await pointableRelation(pool, user, subject, databaseId, propertyKey);
  if (relation === null) return null;
  return (await isTargetOf(pool, user, target, targetId, relation.targetDatabaseKey)) ? relation : null;
}

/** Deletes pointers a write made or took the place of. */
export async function removePointers(pool: Pool, user: MovedItemUser, ids: readonly string[]): Promise<void> {
  await inPlace(user, personalPlace(user), () =>
    withTransaction(pool, async (client) => {
      await deletePersonalSpaceLinks(client, ids);
    }),
  );
}

/** The ends of the pointer the request names and whether its relation holds one item; a live target unless removing. */
export async function pointerEnds(
  pool: Pool,
  user: MovedItemUser,
  request: PointerEdgeRequest,
  removing = false,
): Promise<(PointerEnds & { single: boolean; targetSingle: boolean; side: "a" | "b" }) | null> {
  const databaseId = await inPlace(user, request.subject, () =>
    withTransaction(pool, (client) => databaseOf(client, request.subjectId)),
  );
  if (databaseId === undefined) return null;
  const relation = await pointableRelation(pool, user, request.subject, databaseId, request.propertyKey);
  if (!relation) return null;
  const { targetDatabaseKey, side, definitionId, single, targetSingle } = relation;
  if (!(await isTargetOf(pool, user, request.target, request.targetId, targetDatabaseKey, removing))) return null;
  const subject = { tenantId: request.subject.tenantId, id: request.subjectId };
  const target = { tenantId: request.target.tenantId, id: request.targetId };
  const [a, b] = side === "a" ? [subject, target] : [target, subject];
  return {
    databaseKey: relation.databaseKey,
    relationKey: relation.relationKey,
    itemATenantId: a.tenantId,
    itemA: a.id,
    itemBTenantId: b.tenantId,
    itemB: b.id,
    definitionId,
    single,
    targetSingle,
    side,
  };
}

function toEdge(ends: PointerEnds, id: string, metadata: unknown): RelationEdge {
  return {
    id,
    relationDefinitionId: ends.definitionId,
    itemA: ends.itemA,
    itemB: ends.itemB,
    metadata: metadataSchema.parse(metadata),
  };
}

function linksIntoRecordCopy({ databaseKey, relationKey }: PointerEnds): boolean {
  return relationKey === "healthRecords" && (databaseKey === "tasks" || databaseKey === "files");
}

/** A pointer the relation of the subject already has. */
export interface HeldPointer {
  id: string;
  itemId: string;
}

/** One end of a relation that holds one item, and the refusal of a second. */
interface SingleEnd {
  place: TenantPlace;
  side: "a" | "b";
  itemId: string;
  refusal: () => Error;
}

const otherSide = (side: "a" | "b"): "a" | "b" => (side === "a" ? "b" : "a");

/** The refusal of a second item for an end of a relation that holds one. */
function heldAlready(field: string): CardinalityViolationError {
  return new CardinalityViolationError("The relation holds its only target already", {
    field,
    code: "cardinalityViolation",
  });
}

/** Whether the end has an edge in the tenant in scope; with `lock` none appears until the transaction ends. */
async function hasEdge(client: PoolClient, ends: PointerEnds, end: SingleEnd, lock: boolean): Promise<boolean> {
  const name = `${ends.databaseKey}.${ends.relationKey}`;
  const definition = (await readSystemSchema(client)).properties.get(name)?.definition;
  if (!definition) return false;
  if (lock) await lockRelationCardinality(client, definition.id);
  return (await edgeTargetOf(client, { definitionId: definition.id, side: end.side }, end.itemId)) !== null;
}

/**
 * `null` when the relation is no system relation of the subject or the target is not one of its items. `admit` is told
 * the pointers the relation has and whether it holds one item, under the lock of the write, and refuses it by throwing.
 * With `full`, an edge of a relation that holds one item refuses the write too. A target held by at most one item
 * refuses a second one, by an edge or by a pointer. An edge of the personal tenant is read in the pointer's transaction.
 * A space's is read before the pointer and again after it, and a pointer this write made is taken back when an edge is
 * there. `displace` removes what the subject held, in the pointer's transaction, and a space's edges are then not read again.
 */
export async function writePointerEdge(
  pool: Pool,
  user: MovedItemUser,
  request: PointerEdgeRequest,
  metadata: Record<string, unknown>,
  admit?: (held: readonly HeldPointer[], single: boolean) => void,
  full?: () => Error,
  displace?: (client: PoolClient) => Promise<void>,
): Promise<RelationEdge | null> {
  const { subject, subjectId, target, targetId, propertyKey } = request;
  if (subject.member !== null && target.member !== null) {
    throw new ConflictError("Shared projects cannot be linked", undefined, "item_link_elsewhere");
  }
  const ends = await pointerEnds(pool, user, request);
  if (!ends) return null;
  const single: SingleEnd[] = [];
  if (ends.single && full) single.push({ place: subject, side: ends.side, itemId: subjectId, refusal: full });
  if (ends.targetSingle) {
    const refusal = () => heldAlready(propertyKey);
    single.push({ place: target, side: otherSide(ends.side), itemId: targetId, refusal });
  }
  const refuseSpaceEdges = async (undo?: () => Promise<void>): Promise<void> => {
    for (const end of single.filter((candidate) => candidate.place.member !== null)) {
      const read = () => withTransaction(pool, (client) => hasEdge(client, ends, end, false));
      if (!(await inPlace(user, end.place, read))) continue;
      await undo?.();
      throw end.refusal();
    }
  };
  await refuseSpaceEdges();
  let made = false;
  const edge = await inPlace(user, personalPlace(user), () =>
    withTransaction(pool, async (client) => {
      // First, so the item is locked before the pointer and relation locks, as by any other write of the value.
      await displace?.(client);
      const end = { ...ends, itemId: subjectId };
      const targetEnd = { ...ends, side: otherSide(ends.side), itemId: targetId };
      // Both ends in the order of their ids, so two writes of one pair from either side cannot block each other.
      const locked = ends.targetSingle ? [end, targetEnd].sort((a, b) => a.itemId.localeCompare(b.itemId)) : [end];
      for (const one of locked) await lockPointerEnd(client, one);
      const held = await lockPointerTargets(client, end);
      admit?.(held, ends.single);
      made = !held.some((other) => other.itemId === targetId.toLowerCase());
      // The add of an edge of a personal item reads the pointers under this lock, so it sees this one or is seen.
      if (!subject.member) await lockRelationCardinality(client, ends.definitionId);
      if (ends.targetSingle) {
        const holders = await lockPointerTargets(client, targetEnd);
        if (holders.some((other) => other.itemId !== subjectId.toLowerCase())) throw heldAlready(propertyKey);
      }
      for (const one of single.filter((candidate) => candidate.place.member === null)) {
        if (await hasEdge(client, ends, one, true)) throw one.refusal();
      }
      const written = await upsertPersonalSpaceLink(client, { ...ends, metadata: JSON.stringify(metadata) });
      // A person keeps one parent of a shared project: the pointer takes the place of the one their row holds.
      if (ends.databaseKey === "projects" && ends.relationKey === "subprojects") {
        await clearSharedProjectParent(client, ends.itemB);
      }
      // A task or file of a shared project linked to a record of the user's own: the record's copy takes the link.
      if (linksIntoRecordCopy(ends)) await queueCopiesOfWrittenItems(client, [ends.itemB]);
      return toEdge(ends, written.id, written.metadata);
    }),
  );
  // What `displace` removed cannot be taken back, so a set keeps its pointer beside an edge made just now.
  if (!displace) {
    await refuseSpaceEdges(async () => {
      if (made) await removePointers(pool, user, [edge.id]);
    });
  }
  return edge;
}

/**
 * A single-valued relation of the person's own item set into a shared project: its edge and pointers go in the
 * transaction that writes the new pointer, so every read finds exactly one target. `expected` is the precondition of
 * the set.
 */
export async function setOwnPointerEdge(
  pool: Pool,
  user: MovedItemUser,
  request: PointerEdgeRequest,
  expected: string | null | undefined,
): Promise<RelationEdge | null> {
  return writePointerEdge(pool, user, request, {}, undefined, undefined, async (client) => {
    const databaseId = await databaseOf(client, request.subjectId);
    const property = databaseId ? await getPropertyByKey(client, databaseId, request.propertyKey) : null;
    if (!property) return;
    await setRelationWithClient(
      client,
      {
        relationPropertyId: property.id,
        callerItemId: request.subjectId,
        targetItemId: null,
        expectedTargetItemId: expected,
      },
      { writerKind: "user" },
      user.userId,
    );
  });
}

/** The items the pointers lead to that would be a second one for an end that holds one, beside an edge of the two. */
async function rivalsIn(
  client: PoolClient,
  relation: RelationName & { single: boolean; targetSingle: boolean },
  subjectId: string,
  targetId: string,
): Promise<string[]> {
  const rivals: string[] = [];
  const collect = async (side: "a" | "b", itemId: string, own: string) => {
    const pointers = await lockPointerTargets(client, { ...relation, side, itemId }, { lock: false });
    rivals.push(...pointers.map((pointer) => pointer.itemId).filter((other) => other !== own.toLowerCase()));
  };
  if (relation.single) await collect(relation.side, subjectId, targetId);
  if (relation.targetSingle) await collect(otherSide(relation.side), targetId, subjectId);
  return rivals;
}

/** The pointers in the way of an edge between the subject and `targetId`, read from the personal tenant. */
export async function listPointerRivals(
  pool: Pool,
  user: MovedItemUser,
  subject: TenantPlace,
  subjectId: string,
  propertyKey: string,
  targetId: string,
): Promise<string[]> {
  const databaseId = await inPlace(user, subject, () =>
    withTransaction(pool, (client) => databaseOf(client, subjectId)),
  );
  if (databaseId === undefined) return [];
  const relation = await pointableRelation(pool, user, subject, databaseId, propertyKey);
  if (!relation) return [];
  return inPlace(user, personalPlace(user), () =>
    withTransaction(pool, (client) => rivalsIn(client, relation, subjectId, targetId)),
  );
}

/** Runs `work`, which adds the edge `added`, refusing it beside a pointer written since `added.gone` was read. */
export function runRefusingPointerRivals<T>(added: AddedEdge, work: () => T): T {
  return addedEdge.run(added, work);
}

/**
 * The check of `runRefusingPointerRivals` in the edge's own transaction, under the lock a personal item's pointer is
 * written with. The pointers are rows of the personal tenant: an edge of a space is written in another tenant, whose
 * transaction reads none, so there the read before the write is the only one.
 */
export const pointerRivalEdgeWriteHook: RelationEdgeWriteHook = async (write) => {
  const added = addedEdge.getStore();
  const { client, edgeContext, callerItemId, targetItemId } = write;
  if (callerItemId !== added?.subjectId || targetItemId !== added.targetId) return;
  const { property, reldef } = edgeContext;
  const name = relationName(await readSystemSchema(client), property.databaseId, property.key);
  if (!name) return;
  await lockRelationCardinality(client, reldef.id);
  const rivals = await rivalsIn(
    client,
    { ...name, ...heldOnce(reldef.cardinality, name.side) },
    callerItemId,
    targetItemId,
  );
  if (rivals.some((rival) => !added.gone.has(rival))) throw heldAlready(property.key);
};

/** `null` when there is no such pointer. */
export async function removePointerEdge(
  pool: Pool,
  user: MovedItemUser,
  request: PointerEdgeRequest,
): Promise<RelationEdge | null> {
  const ends = await pointerEnds(pool, user, request, true);
  if (!ends) return null;
  // A record taken off a project of a shared project is taken out of its space in the same transaction.
  if (ends.databaseKey === "healthRecords" && ends.relationKey === "projects") {
    const found = await inPlace(user, personalPlace(user), () =>
      withTransaction(pool, async (client) => {
        const { rows } = await client.query<{ id: string; metadata: unknown }>(
          `SELECT id, metadata FROM personal_space_links
            WHERE tenant_id = app_tenant_default() AND item_a = $1 AND item_b = $2 AND database_key = $3
              AND relation_key = $4`,
          [ends.itemA, ends.itemB, ends.databaseKey, ends.relationKey],
        );
        return rows[0];
      }),
    );
    if (!found) return null;
    await removeOwnRecordLink(pool, {
      userId: user.userId,
      personalTenantId: ends.itemATenantId,
      spaceId: ends.itemBTenantId,
      originalId: ends.itemA,
      projectId: ends.itemB,
    });
    return toEdge(ends, found.id, found.metadata);
  }
  return inPlace(user, personalPlace(user), () =>
    withTransaction(pool, async (client) => {
      const removed = await deletePersonalSpaceLinkOfEnds(client, ends);
      if (removed && linksIntoRecordCopy(ends)) await queueCopiesOfWrittenItems(client, [ends.itemB]);
      return removed ? toEdge(ends, removed.id, removed.metadata) : null;
    }),
  );
}

/** The pointers one relation of an item has, for a write that sets the relation anew. */
export interface OwnPointers {
  /** The items they lead to. */
  readonly targetIds: readonly string[];
  /** The live item the relation's edge in the subject's own tenant leads to. */
  readonly edgeTargetId: string | null;
  /**
   * Deletes those of `targetIds`, but one that leads to `keptTargetId`, or with `onlyTargetId` that one alone. A
   * pointer written since stays.
   */
  remove(keptTargetId: string | null, onlyTargetId?: string): Promise<void>;
}

export async function readOwnPointers(
  pool: Pool,
  user: MovedItemUser,
  subject: TenantPlace,
  subjectId: string,
  propertyKey: string,
): Promise<OwnPointers> {
  const none: OwnPointers = { targetIds: [], edgeTargetId: null, remove: async () => {} };
  const databaseId = await inPlace(user, subject, () =>
    withTransaction(pool, (client) => databaseOf(client, subjectId)),
  );
  if (databaseId === undefined) return none;
  const relation = await pointableRelation(pool, user, subject, databaseId, propertyKey);
  if (!relation) return none;
  const end = { ...relation, itemId: subjectId };
  const read = () =>
    inPlace(user, personalPlace(user), () => withTransaction(pool, (client) => lockPointerTargets(client, end)));
  const found = await read();
  if (found.length === 0) return none;
  const seen = new Set(found.map((pointer) => pointer.itemId));
  const edgeTargetId = await inPlace(user, subject, () =>
    withTransaction(pool, (client) => edgeTargetOf(client, relation, subjectId)),
  );
  return {
    targetIds: [...seen],
    edgeTargetId,
    remove: (keptTargetId, onlyTargetId) =>
      inPlace(user, personalPlace(user), () =>
        withTransaction(pool, async (client) => {
          for (const pointer of await lockPointerTargets(client, end)) {
            const named = onlyTargetId === undefined || pointer.itemId === onlyTargetId;
            if (seen.has(pointer.itemId) && pointer.itemId !== keptTargetId && named)
              await deletePersonalSpaceLink(client, pointer.id);
          }
        }),
      ),
  };
}
