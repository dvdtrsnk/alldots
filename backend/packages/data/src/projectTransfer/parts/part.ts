// What a part of a shared project is to the move: which items it adds, what it takes out of the one tenant and puts into
// the other, and what the move does with every table, column, key and job that is its own.
import type { ReadParked } from "../parkedRowsStore.js";
import type { PoolClient } from "pg";
import type { CoreTaskName } from "@alldots/queue";
import { ConflictError } from "../../errors.js";
import type { TransferHalf } from "../moveBetweenOwnTenants.js";
import type { ProjectSet } from "../projectSet.js";
import type { SystemSchema } from "../systemSchema.js";
import type { EventsInTheWay } from "./eventKinds.js";

export const PART_NAMES = ["items", "habits", "files", "pages", "events", "recordings", "agent"] as const;
export type PartName = (typeof PART_NAMES)[number];

/**
 * What the move does with the rows of a table that belong to the project:
 * - `moves`: deleted in the source, inserted in the target with the same ids;
 * - `mapped`: the target has its own row, found by key;
 * - `copied`: a new row in the target, the original stays;
 * - `rebuilt`: deleted in the source, written anew from the moved rows;
 * - `parked`: kept for the return in `project_transfer_parked_rows` of the owner's tenant;
 * - `stays`: not touched;
 * - `refused`: a project that has such a row is not moved until its part is built.
 */
export type TableClass = "moves" | "mapped" | "copied" | "rebuilt" | "parked" | "stays" | "refused";

export type IdKind =
  | "item"
  | "blob"
  | "database"
  | "property"
  | "relationDefinition"
  | "option"
  | "view"
  | "user"
  | "tenant"
  /** A row of another table than those above, or no row at all. */
  | "row";

/**
 * A column of ids or JSON. A single kind stands for a foreign key to that kind of row (`row`: to any other table, or the
 * row's own id), so a writer waits for the move and then fails. Without a foreign key the `writer`, as
 * `<file>#<function>`, takes the named row before it stores the id, so it finds none when the item moved. In a part that is
 * not built yet it is only the place where that has to be done. `never` says
 * why the ids of a column are not those of a moved item, or do no harm. `byKey` refers to the list of that name in
 * `PartClasses`. `[]` holds no id of a listed kind.
 */
export type ColumnClass =
  | IdKind
  | { holds: readonly IdKind[]; writer: string }
  | { holds: readonly IdKind[]; never: string }
  | { byKey: "properties" | "computed" }
  | readonly [];

/**
 * Why a unique key that does not begin with the tenant cannot collide: `rowMoves`, the source's row is deleted before the
 * target's is inserted; `rowStays`, the move inserts no row of the table; `part`, the part that moves the rows sees to it.
 */
export type KeyClass = "rowMoves" | "rowStays" | "part";

export interface TableEntry {
  class: TableClass;
  /** Every column of type `uuid`, `uuid[]` or `jsonb` but `tenant_id`, and each text column that holds an id. */
  columns: Readonly<Record<string, ColumnClass>>;
  /** Every unique index that does not begin with `tenant_id`. */
  keys?: Readonly<Record<string, KeyClass>>;
}

/**
 * What becomes of a waiting job of the source that names an item: `ends`, its handler finds no item and does nothing;
 * `requeued`, the move or its settle step queues one for the target; `stays`, the items it names never move; `none`, it
 * names no item; `part`, the part that moves such items decides.
 */
export type TaskClass = "none" | "stays" | "ends" | "requeued" | "part";

export interface PartClasses {
  tables: Readonly<Record<string, TableEntry>>;
  /** The keys of `items.properties` that hold ids or JSON, as `<database key>.<property key>`. */
  properties?: Readonly<Record<string, ColumnClass>>;
  /** The keys of `items.computed` that may cross, as `<database key>.<key>`. No other key does. */
  computed?: Readonly<Record<string, ColumnClass>>;
  tasks: Readonly<Partial<Record<CoreTaskName, TaskClass>>>;
}

/** The items the set gained last, and the tenant's own schema by key. */
export interface Frontier {
  itemIds: readonly string[];
  schema: SystemSchema;
}

/**
 * Puts what a part took out of the source into the target. Runs in the scope of the target; `copies` holds, by original,
 * the id of everything the target got a copy of.
 */
export type PartInsert = (half: TransferHalf, copies: ReadonlyMap<string, string>) => Promise<void>;

/** Puts what a part took out of a space into the owner's tenant in scope; `parked` is what that tenant kept back. */
export type PartReturn = (half: TransferHalf, ids: ReadonlyMap<string, string>, parked: ReadParked) => Promise<void>;

export interface TransferPart {
  readonly name: PartName;
  readonly classes: PartClasses;
  /** The items that belong to the project because one of `frontier` does. Reads only. */
  related(client: PoolClient, frontier: Frontier): Promise<string[]>;
  /**
   * Reads and deletes the part's rows in the scope of the source, whose items are locked. `target` is the schema of the
   * other tenant, which nobody changes while its project moves.
   */
  take(half: TransferHalf, set: ProjectSet, target: SystemSchema): Promise<PartInsert>;
  /** What the part does in the source once every part has taken its rows, so the items are gone. */
  release?(half: TransferHalf): Promise<void>;
  /**
   * Holds, before the move locks any row, what a sync of the source's own would hold while it writes the set's rows.
   * Throws `NotPreparedError` when it is not free.
   */
  guard?(client: PoolClient, set: ProjectSet): Promise<void>;
  /**
   * For a part that brings its content back: reads and deletes its rows in the scope of the space, whose items are
   * still there, and returns what puts them into the owner's tenant once the items are there. With `ofSet` the space
   * goes on, and only the rows of `itemIds` are taken.
   */
  takeBack?(half: TransferHalf, itemIds: readonly string[], space: SystemSchema, ofSet: boolean): Promise<PartReturn>;
  /**
   * Whether the space in scope holds content of the part, live or trashed. A part that cannot bring it back has this, so
   * that no return leaves such content in a space that is purged.
   */
  heldBySpace?(client: PoolClient, schema: SystemSchema): Promise<boolean>;
}

/** A kind of Event that is refused on its own, within a part that otherwise moves. */
export type RefusedKind = "calendarEvents" | "mailEvents";

/** A project that cannot move because of content no part can move; `details.part` names the part. */
export function contentNotMovable(part: PartName): ConflictError {
  return new ConflictError("The project has content that cannot be shared yet", { part }, "project_not_shareable");
}

/** A project that cannot be shared because of Events it holds; `details` names each. */
export function projectNotShareable(blocked: EventsInTheWay): ConflictError {
  return new ConflictError(
    "The project has events that cannot be shared yet",
    { reason: blocked.reason, events: blocked.events },
    "project_not_shareable",
  );
}

/** A part that is not built: a project with its content is refused as soon as its set is read. */
export function refusingPart(
  name: PartName,
  classes: PartClasses,
  hasContent: (client: PoolClient, frontier: Frontier) => Promise<boolean>,
  heldBySpace: (client: PoolClient, schema: SystemSchema) => Promise<boolean>,
): TransferPart {
  return {
    name,
    classes,
    heldBySpace,
    async related(client, frontier) {
      if (await hasContent(client, frontier)) {
        throw contentNotMovable(name);
      }
      return [];
    },
    take: () => Promise.resolve(() => Promise.resolve()),
  };
}

/**
 * When a space was seeded, which tells the seed's rows from those made since: the seed is one transaction, so its
 * system project, its calendar and its heartbeats carry the same time.
 */
export const SPACE_SEEDED_AT_SQL = `(SELECT min(seeded.created_at) FROM items seeded
  WHERE seeded.tenant_id = app_tenant_default() AND seeded.properties ->> 'systemActive' = 'true')`;

/** Whether the space in scope holds any item of the database with `databaseKey`, but those of the seed. */
export function holdsItemsOf(client: PoolClient, schema: SystemSchema, databaseKey: string): Promise<boolean> {
  return finds(
    client,
    `SELECT 1 FROM items WHERE tenant_id = app_tenant_default() AND database_id = $1
        AND created_at IS DISTINCT FROM ${SPACE_SEEDED_AT_SQL}`,
    [schema.databases.get(databaseKey) ?? null],
  );
}

/** Whether `sql`, a `SELECT` of at most one row, finds one. */
export async function finds(client: PoolClient, sql: string, params: unknown[]): Promise<boolean> {
  return (await client.query(`${sql} LIMIT 1`, params)).rows.length > 0;
}
