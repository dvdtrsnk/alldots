// References of a message to what a shared project of the person holds: an item of it, or an attachment of its mail.
// A message names no tenant, so it is looked for in the person's personal tenant first and then in their shared
// projects, with their membership of the moment.
import type { Pool, PoolClient } from "pg";
import { messageRefKey, type SempMessageRef } from "@alldots/shared";
import { sensitiveSourceDatabaseIdsByItem } from "../agentGrants/inheritedSensitivity.js";
import { getDatabase } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import { inProjectTenant, listProjectTenants, type ProjectTenant } from "./chatReach.js";
import { findValidRefIndexes } from "./sempMessageRefs.js";
import { resolveSempHistoryContexts } from "./sempRefHistory.js";
import { readSempRefContext, type SempRefContext, type SempRefReader } from "./sempRefReadContext.js";

type SharedMessageRef = Extract<SempMessageRef, { kind: "item" | "mailAttachment" }>;

function isSharable(ref: SempMessageRef): ref is SharedMessageRef {
  return ref.kind === "item" || ref.kind === "mailAttachment";
}

/** Runs `work` in each shared project of the person in turn; one they left meanwhile is passed over. */
async function inEachProject(
  pool: Pool,
  userId: string,
  work: (client: PoolClient, project: ProjectTenant) => Promise<boolean>,
): Promise<void> {
  for (const project of await listProjectTenants(pool, userId)) {
    try {
      const done = await inProjectTenant(userId, project, () =>
        withTransaction(pool, (client) => work(client, project)),
      );
      if (done) return;
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
    }
  }
}

/** The keys of the refs among `refs` that the personal tenant does not hold and a shared project of the person does. */
export async function findSharedMessageRefKeys(
  pool: Pool,
  userId: string,
  refs: readonly SempMessageRef[],
): Promise<ReadonlySet<string>> {
  const sharable = refs.filter(isSharable);
  const found = new Set<string>();
  if (sharable.length === 0) return found;
  const personal = await withTransaction(pool, (client) => findValidRefIndexes(client, sharable));
  let missing = sharable.filter((_, index) => !personal.has(index));
  if (missing.length === 0) return found;
  await inEachProject(pool, userId, async (client) => {
    const valid = await findValidRefIndexes(client, missing);
    for (const [index, ref] of missing.entries()) if (valid.has(index)) found.add(messageRefKey(ref));
    missing = missing.filter((_, index) => !valid.has(index));
    return missing.length === 0;
  });
  return found;
}

/**
 * One ref in the shared project in scope. A health record, the database of which is `sensitive` there, is read only by
 * the turn whose message attached it, alone: without its files and what it is linked to. What merely inherits that
 * sensitivity is never read.
 */
async function readInProject(
  client: PoolClient,
  ref: SharedMessageRef,
  reader: SempRefReader | undefined,
  attachedThisTurn: boolean,
): Promise<SempRefContext | null> {
  if (ref.kind === "mailAttachment") return readSempRefContext(client, ref, reader);
  if ((await sensitiveSourceDatabaseIdsByItem(client, [ref.itemId])).size > 0) return null;
  const sensitive = (await getDatabase(client, ref.databaseId))?.sensitive === true;
  if (sensitive && !attachedThisTurn) return null;
  const context = await readSempRefContext(client, ref, reader);
  if (!context || !sensitive) return context;
  const { details } = context;
  const properties =
    typeof details === "object" && details !== null && "properties" in details ? details.properties : null;
  return { ...context, details: { properties }, blob: null };
}

/**
 * The context of a ref that a shared project of the person holds, with what `also` reads in the same transaction.
 * `null` when none of them shows it, as for a kind that no shared project is asked for.
 */
export async function readSharedRefContext<T>(
  pool: Pool,
  userId: string,
  ref: SempMessageRef,
  options: { reader?: SempRefReader; attachedThisTurn: boolean },
  also: (client: PoolClient, context: SempRefContext) => Promise<T>,
): Promise<{ resolved: SempRefContext; extra: T } | null> {
  if (!isSharable(ref)) return null;
  let found: { resolved: SempRefContext; extra: T } | null = null;
  await inEachProject(pool, userId, async (client) => {
    const resolved = await readInProject(client, ref, options.reader, options.attachedThisTurn);
    if (resolved) found = { resolved, extra: await also(client, resolved) };
    return found !== null;
  });
  return found;
}

interface ResolvedEntry {
  ref: Record<string, unknown>;
  resolved: { state: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function goneEntryOf(entry: unknown): ResolvedEntry | null {
  if (!isRecord(entry) || (entry.kind !== "item" && entry.kind !== "mailAttachment")) return null;
  const { resolved, ...ref } = entry;
  return isRecord(resolved) && resolved.state === "purged" ? { ref, resolved: { state: "purged" } } : null;
}

/**
 * Contexts of a history page as `resolveSempHistoryContexts` returned them for the personal tenant, with each ref that
 * reads as gone there resolved in the shared project that holds it. One no project of the person holds stays gone.
 */
export async function resolveSharedHistoryContexts(
  pool: Pool,
  userId: string,
  contexts: readonly unknown[],
): Promise<unknown[]> {
  const output = contexts.map((context) => (Array.isArray(context) ? [...(context as unknown[])] : context));
  let gone = output.flatMap((context) =>
    Array.isArray(context)
      ? (context as unknown[]).flatMap((entry, index) => {
          const found = goneEntryOf(entry);
          return found ? [{ context: context as unknown[], index, ref: found.ref }] : [];
        })
      : [],
  );
  if (gone.length === 0) return output;
  await inEachProject(pool, userId, async (client) => {
    const resolved = await resolveSempHistoryContexts(
      client,
      gone.map((entry) => [entry.ref]),
    );
    gone = gone.filter((entry, position) => {
      const answer = resolved[position];
      // Empty when a switched-off app module of the project leaves the ref out, as of the personal tenant.
      const [value] = Array.isArray(answer) ? (answer as unknown[]) : [];
      if (value !== undefined && goneEntryOf(value)) return true;
      if (value !== undefined) entry.context[entry.index] = value;
      return false;
    });
    return gone.length === 0;
  });
  return output;
}
