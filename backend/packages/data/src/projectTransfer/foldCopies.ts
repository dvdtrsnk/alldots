// What becomes of the copies of people and companies when their project comes back: each folds into the original it was
// made from. Nothing of an original is overwritten: an empty field is filled from the copy, and a value that differs is
// written to the original's notes. A copy whose original is gone replaces it, and one that was never a copy stays as it
// is.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { insertPlannedBlocks } from "../docs/pageMarkdown.js";
import { readPageBlocks } from "@alldots/block-model";
import { loadModuleCatalogs, type ModuleCatalogs } from "@alldots/module-registry";
import { z } from "zod";
import { getTenantUserLocale } from "../auth/usersStore.js";
import { toManifestLocale } from "../manifest/catalogResolution.js";
import { requireRowCount } from "./movedRows.js";
import { queueCopiesOfWrittenItems } from "./sharedCopyQueue.js";

/** When somebody was last in touch: the later of two dates holds, so neither is a difference to note. */
const LAST_CONTACT_KEY = "lastContact";

export interface CopyToFold {
  copyId: string;
  originalId: string;
  /** What a member changed in the copy, without what only a space has. */
  values: Readonly<Record<string, unknown>>;
}

export interface FoldedCopies {
  /** The originals by copy. A copy without one is not listed. */
  originals: Map<string, string>;
  /** The originals that got addresses from their copy. */
  addressed: string[];
}

export async function foldCopies(
  client: PoolClient,
  copies: readonly CopyToFold[],
  projectName: string,
): Promise<FoldedCopies> {
  const addressed: string[] = [];
  if (copies.length === 0) return { originals: new Map(), addressed };
  const { rows } = await client.query<{ id: string; database_id: string; properties: Record<string, unknown> }>(
    `SELECT id, database_id, properties FROM items
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE`,
    [copies.map((copy) => copy.originalId)],
  );
  const originals = new Map(rows.map((row) => [row.id, row]));
  const folded = new Map<string, string>();
  for (const copy of copies) {
    const original = originals.get(copy.originalId);
    if (!original) continue;
    folded.set(copy.copyId, copy.originalId);
    const filled: Record<string, unknown> = {};
    const differing: [string, unknown][] = [];
    for (const [key, value] of Object.entries(copy.values)) {
      if (isEmpty(value)) continue;
      const own = original.properties[key];
      if (isEmpty(own)) filled[key] = value;
      else if (key === LAST_CONTACT_KEY) {
        if (typeof own === "string" && typeof value === "string" && value > own) filled[key] = value;
      } else if (!holds(own, value)) differing.push([key, value]);
    }
    if (Object.keys(filled).length > 0) {
      const result = await client.query(
        `UPDATE items SET properties = properties || $2::jsonb, version = version + 1, updated_at = now()
          WHERE tenant_id = app_tenant_default() AND id = $1`,
        [original.id, JSON.stringify(filled)],
      );
      requireRowCount(result, 1, "the fill of an original");
      // Another project's copy of this original follows it.
      await queueCopiesOfWrittenItems(client, [original.id]);
      if ("emails" in filled) addressed.push(original.id);
    }
    if (differing.length > 0) await noteDifference(client, original, projectName, differing);
  }
  return { originals: folded, addressed };
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
}

/** Whether the original has the value already; a list has it when it has every entry. */
function holds(own: unknown, value: unknown): boolean {
  if (Array.isArray(own) && Array.isArray(value)) {
    return value.every((entry) => own.some((mine) => isDeepStrictEqual(mine, entry)));
  }
  return isDeepStrictEqual(own, value);
}

/** One text block at the end of the notes page of the original. */
async function noteDifference(
  client: PoolClient,
  original: { id: string; database_id: string },
  projectName: string,
  differing: readonly [string, unknown][],
): Promise<void> {
  const { rows } = await client.query<{
    database_key: string | null;
    key: string;
    name: string | null;
    config: unknown;
  }>(
    `SELECT d.key AS database_key, p.key, p.name, p.config
       FROM properties p JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id
      WHERE p.tenant_id = app_tenant_default() AND p.database_id = $1`,
    [original.database_id],
  );
  const columns = new Map(rows.map((row) => [row.key, row]));
  const catalogs = await loadCatalogs();
  const catalog = catalogs[toManifestLocale((await getTenantUserLocale(client)) ?? "en")];
  const entries = differing.map(([key, value]) => {
    const column = columns.get(key);
    const scope = `property.${column?.database_key}.${key}`;
    const name = column?.name ?? catalog?.[`${scope}.name`] ?? catalogs.en[`${scope}.name`] ?? key;
    const stored = optionLabels(column?.config);
    const label = (option: string): string =>
      stored.get(option) ??
      catalog?.[`${scope}.option.${option}`] ??
      catalogs.en[`${scope}.option.${option}`] ??
      option;
    return `${name}: ${asText(value, label)}`;
  });
  const block = { id: randomUUID(), type: "text" as const, text: `${projectName} — ${entries.join("; ")}` };
  // The write takes nothing but the host's id, and the original's row is locked, trashed or not.
  await insertPlannedBlocks(client, { id: original.id }, "system", (doc) => ({
    afterId:
      readPageBlocks(doc)
        .filter((b) => !b.synthetic && b.id !== null)
        .at(-1)?.id ?? null,
    blocks: [block],
  }));
}

let catalogsPromise: Promise<ModuleCatalogs> | undefined;
/** The labels of the seeded columns and options; a failed load is tried again by the next call. */
function loadCatalogs(): Promise<ModuleCatalogs> {
  catalogsPromise ??= loadModuleCatalogs(new URL("../seed/seedTenDatabases.js", import.meta.url).href).catch(
    (error: unknown) => {
      catalogsPromise = undefined;
      throw error;
    },
  );
  return catalogsPromise;
}

const optionsSchema = z.object({ options: z.array(z.object({ key: z.string(), label: z.string().optional() })) });

function optionLabels(config: unknown): ReadonlyMap<string, string> {
  const parsed = optionsSchema.safeParse(config);
  if (!parsed.success) return new Map();
  return new Map(parsed.data.options.flatMap(({ key, label }) => (label === undefined ? [] : [[key, label]])));
}

/** A value as a person reads it: a selected option by its label. */
function asText(value: unknown, label: (option: string) => string): string {
  if (typeof value === "string") return label(value);
  if (Array.isArray(value)) return value.map((entry) => asText(entry, label)).join(", ");
  return JSON.stringify(value);
}
