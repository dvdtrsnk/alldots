import type { PoolClient } from "pg";
import type { ItemRow } from "../types.js";
import { listRollupSourcesByDatabases } from "../rollup/rollupSources.js";
import { closedDatabaseRefusal, ConcealedDatabaseIds } from "../views/closedDatabaseRefusal.js";
import type { SortSpec } from "../views/sortSpec.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import { listClosedAppModuleDatabaseIds } from "../appModules/closedAppModuleDatabases.js";
import { hideClosedComputedValues } from "../appModules/closedComputedValues.js";
import {
  isPersonReader,
  listClosedSensitiveDatabaseIds,
  PERSON_READER,
  readerOfWriter,
  type DatabaseReader,
} from "./agentDatabaseAccess.js";

// A relation or rollup into a database the reader cannot read (a sensitive one without access, or one of a disabled
// app module) would answer "which/how many records link to X" without returning one. The filter compiler refuses such
// conditions (`views/filterCompiler.ts`); this module refuses the sorts and hides the rollup values. Applies to every
// reader: an agent's project, an external client and the signed-in person.

export interface HiddenRollupValue {
  value: null;
  hidden: true;
}

/**
 * The databases a filter, sort, group or rollup may not reach for `reader`. An agent's project: the sensitive
 * databases it may not read and the closed app-module databases. An external client and the person: the closed
 * app-module databases; the person's refusals name none of them (`ConcealedDatabaseIds`). `undefined` for no reader.
 */
export async function closedAggregationDatabasesOf(
  client: PoolClient,
  reader: DatabaseReader | undefined,
): Promise<ReadonlySet<string> | undefined> {
  if (reader === undefined) return undefined;
  const closedAppModules = await listClosedAppModuleDatabaseIds(client, { lock: "" });
  if (isPersonReader(reader)) return new ConcealedDatabaseIds(closedAppModules);
  if (typeof reader !== "string") return closedAppModules;
  return new Set([...(await listClosedSensitiveDatabaseIds(client, reader)), ...closedAppModules]);
}

/** Refuses a sort by a rollup whose source database is closed, with the same error a filter on it gets. */
export async function assertNoSortOverClosedRollup(
  client: PoolClient,
  databaseId: string,
  sortSpecs: readonly SortSpec[],
  closed: ReadonlySet<string> | undefined,
): Promise<void> {
  if (closed === undefined || closed.size === 0 || sortSpecs.length === 0) return;
  const sources = new Map(
    (await listRollupSourcesByDatabases(client, [databaseId])).map((row) => [row.propertyKey, row.sourceDatabaseId]),
  );
  for (const sort of sortSpecs) {
    if (sort.property === undefined) continue; // a system timestamp
    const source = sources.get(sort.property);
    if (source !== undefined && closed.has(source)) throw closedDatabaseRefusal(sort.property, source, closed);
  }
}

/**
 * Every rollup whose source database is closed reads as `{ value: null, hidden: true }`, whether or not a value
 * exists, so absence says nothing either. A derived value that quotes what a closed app module holds, or what the reader
 * may no longer open, is left out of the computed values (`hideClosedComputedValues`), also while no database is closed.
 * Everything else is unchanged.
 */
export async function hideClosedRollupValues<T extends Pick<ItemRow, "databaseId" | "computed">>(
  client: PoolClient,
  items: T[],
  closed: ReadonlySet<string> | undefined,
): Promise<T[]> {
  if (closed === undefined || items.length === 0) return items;
  const rolled = closed.size === 0 ? items : await hideRollupsOfClosedSources(client, items, closed);
  return hideClosedComputedValues(client, rolled);
}

async function hideRollupsOfClosedSources<T extends Pick<ItemRow, "databaseId" | "computed">>(
  client: PoolClient,
  items: T[],
  closed: ReadonlySet<string>,
): Promise<T[]> {
  const hiddenKeysByDatabase = new Map<string, string[]>();
  for (const row of await listRollupSourcesByDatabases(client, [...new Set(items.map((item) => item.databaseId))])) {
    if (!closed.has(row.sourceDatabaseId)) continue;
    hiddenKeysByDatabase.set(row.databaseId, [...(hiddenKeysByDatabase.get(row.databaseId) ?? []), row.propertyKey]);
  }
  if (hiddenKeysByDatabase.size === 0) return items;
  return items.map((item) => {
    const keys = hiddenKeysByDatabase.get(item.databaseId);
    if (keys === undefined) return item;
    const hidden = keys.map((key): [string, HiddenRollupValue] => [key, { value: null, hidden: true }]);
    return { ...item, computed: { ...item.computed, ...Object.fromEntries(hidden) } };
  });
}

/**
 * The same for a write response, which carries computed values like a read. An agent's project, an external client and
 * a person (`writerKind` `user`) are hidden what they could not read; the system is hidden nothing. Only the response
 * is hidden here: a person is not refused the write itself, which `readerOfWriter` leaves to the write guard.
 */
export async function hideClosedRollupValuesForWriter<T extends ItemRow>(
  client: PoolClient,
  writer: Pick<WriterIdentity, "writerKind" | "agentProjectItemId" | "externalClient"> | undefined,
  items: T[],
): Promise<T[]> {
  const reader = readerOfWriter(writer) ?? (writer?.writerKind === "user" ? PERSON_READER : undefined);
  return hideClosedRollupValues(client, items, await closedAggregationDatabasesOf(client, reader));
}
