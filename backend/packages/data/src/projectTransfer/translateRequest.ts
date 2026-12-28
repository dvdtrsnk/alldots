// What a late request says in the words of the tenant its item left, said in the words of the tenant the item is in:
// ids of system databases, properties, relation definitions and copies, the keys a return gave anew, the values that
// are personal in a space, and the options a value uses.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { NotFoundError, OptionLabelExistsError, ValidationError } from "../errors.js";
import { withTransaction } from "../db/pool.js";
import { assertOwnAreas, lockOwnAreaOptions, upsertSharedProjectPlace } from "../projects/sharedProjectPlacesStore.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { lockActiveMembership } from "../tenancy/membershipsStore.js";
import { listCopies } from "./copiesStore.js";
import { inPlace, personalPlace, type MovedItemUser, type TenantPlace } from "./locateMovedItem.js";
import { readMovedIds } from "./movedIdsStore.js";
import { mapSystemIds, readSystemSchema, type SystemSchema } from "./systemSchema.js";

/** Where the request was sent: a tenant that still exists, or the space of a project that has come back. */
export type TranslationSource = { place: TenantPlace } | { endedSpaceId: string };

export interface RequestTranslation {
  /** Lowercase uuid in the words of the request to the one in the target. */
  readonly ids: ReadonlyMap<string, string>;
  /** By a property's id in an ended space, the option keys the return gave anew. */
  readonly optionKeys: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** By a database's id in an ended space, the column keys the return gave anew. */
  readonly propertyKeys: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

/** What a tenant has that a space of a shared project has and a personal tenant does not. */
const SPACE_ONLY_KEYS: ReadonlySet<string> = new Set(["assignees", "response", "timelineVisibility"]);

/** Which of the owner's copies of a shared project's space a request can name. */
const COPY_KINDS = ["person", "company", "file", "page"] as const;

function readSchema(pool: Pool, user: MovedItemUser, place: TenantPlace): Promise<SystemSchema> {
  return inPlace(user, place, () => withTransaction(pool, readSystemSchema));
}

/** Of the items of the tenant in scope among `ids`, those that are not in the trash. */
async function listLive(client: PoolClient, ids: readonly string[]): Promise<Set<string>> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND deleted_at IS NULL",
    [ids],
  );
  return new Set(rows.map((row) => row.id));
}

/**
 * The copies a request may be translated by, as pairs of original and copy: what the move copied, or what the user
 * brought in, with both ends there and out of the trash. An id of any other pair keeps the meaning it has by itself.
 */
async function readLiveCopies(pool: Pool, user: MovedItemUser, space: TenantPlace): Promise<[string, string][]> {
  const pairs = await inPlace(user, personalPlace(user), () =>
    withTransaction(pool, async (client) => {
      const copies: [string, string][] = [];
      for (const kind of COPY_KINDS) {
        copies.push(...(await listCopies(client, space.tenantId, kind, { confirmed: true })));
      }
      const originals = await listLive(
        client,
        copies.map(([original]) => original),
      );
      return copies.filter(([original]) => originals.has(original));
    }),
  );
  if (pairs.length === 0) return [];
  const live = await inPlace(user, space, () =>
    withTransaction(pool, (client) =>
      listLive(
        client,
        pairs.map(([, copy]) => copy),
      ),
    ),
  );
  return pairs.filter(([, copy]) => live.has(copy));
}

interface Words {
  ids: Map<string, string>;
  optionKeys: Map<string, Map<string, string>>;
  propertyKeys: Map<string, Map<string, string>>;
}

/** From the words of `source` to those of the owner's personal tenant. */
async function toPersonal(pool: Pool, user: MovedItemUser, source: TranslationSource): Promise<Words> {
  const words: Words = { ids: new Map(), optionKeys: new Map(), propertyKeys: new Map() };
  if ("endedSpaceId" in source) {
    const moved = await inPlace(user, personalPlace(user), () =>
      withTransaction(pool, (client) => readMovedIds(client, source.endedSpaceId)),
    );
    for (const { kind, scope, oldId, newId } of moved) {
      if (kind === "optionKey" || kind === "propertyKey") {
        const scopes = kind === "optionKey" ? words.optionKeys : words.propertyKeys;
        const keys = scopes.get(scope) ?? new Map<string, string>();
        scopes.set(scope, keys.set(oldId, newId));
      } else if (kind !== "document") {
        words.ids.set(oldId, newId);
      }
    }
    return words;
  }
  if (source.place.member === null) return words;
  words.ids = mapSystemIds(
    await readSchema(pool, user, source.place),
    await readSchema(pool, user, personalPlace(user)),
  );
  for (const [original, copy] of await readLiveCopies(pool, user, source.place)) words.ids.set(copy, original);
  return words;
}

/** From the words of the owner's personal tenant to those of `target`. */
async function fromPersonal(pool: Pool, user: MovedItemUser, target: TenantPlace): Promise<Map<string, string>> {
  if (target.member === null) return new Map();
  const ids = mapSystemIds(await readSchema(pool, user, personalPlace(user)), await readSchema(pool, user, target));
  for (const [original, copy] of await readLiveCopies(pool, user, target)) ids.set(original, copy);
  return ids;
}

export async function readRequestTranslation(
  pool: Pool,
  user: MovedItemUser,
  source: TranslationSource,
  target: TenantPlace,
): Promise<RequestTranslation> {
  const first = await toPersonal(pool, user, source);
  const second = await fromPersonal(pool, user, target);
  const ids = new Map<string, string>();
  for (const id of new Set([...first.ids.keys(), ...second.keys()])) {
    const personal = first.ids.get(id) ?? id;
    const translated = second.get(personal) ?? personal;
    if (translated !== id) ids.set(id, translated);
  }
  return { ids, optionKeys: first.optionKeys, propertyKeys: first.propertyKeys };
}

const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function translateText(text: string, ids: ReadonlyMap<string, string>): string {
  return ids.size === 0 ? text : text.replace(UUID_IN_TEXT, (id) => ids.get(id.toLowerCase()) ?? id);
}

/** Every id in the strings of a parsed JSON value replaced. */
export function translateValue(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return translateText(value, ids);
  if (Array.isArray(value)) return value.map((entry: unknown) => translateValue(entry, ids));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, translateValue(entry, ids)]));
}

export interface ItemValues {
  /** What the item write of the target takes. */
  readonly properties: Record<string, unknown>;
  /** The values that are each member's own in the target, written for the member alone. */
  readonly personal: Record<string, unknown>;
  /** The areas of a project followed into a space, which are the person's own and never written there. */
  readonly areas?: readonly string[];
}

const areasSchema = z.array(z.string()).nullable();

/** The areas a write names, each once, refused unless all are options of the person's own projects. */
async function readOwnAreas(pool: Pool, user: MovedItemUser, value: unknown): Promise<string[]> {
  const parsed = areasSchema.safeParse(value);
  if (!parsed.success) throw new ValidationError("'tags' must be a list of options", { field: "tags" });
  const areas = [...new Set(parsed.data ?? [])];
  await inPlace(user, personalPlace(user), () =>
    withTransaction(pool, async (client) => assertOwnAreas(areas, await lockOwnAreaOptions(client))),
  );
  return areas;
}

/**
 * Writes the person's areas of a project of a space into their place of it; those of a create leave a place that is
 * there already as it is, so a repeated create undoes no later choice. An option removed since it was checked is
 * left out; a person whose membership ended meanwhile is answered as for a project that is not theirs.
 */
export async function saveFollowedAreas(
  pool: Pool,
  user: MovedItemUser,
  spaceId: string,
  projectId: string,
  areas: readonly string[],
  { created }: { created: boolean },
): Promise<void> {
  await inPlace(user, personalPlace(user), () =>
    withTransaction(pool, async (client) => {
      if ((await lockActiveMembership(client, spaceId, user.userId)) === null) {
        throw new NotFoundError("Project not found");
      }
      const options = await lockOwnAreaOptions(client);
      const kept = areas.filter((area) => options.has(area));
      await upsertSharedProjectPlace(client, {
        spaceId,
        projectId,
        areas: created ? undefined : kept,
        inheritedAreas: kept,
      });
    }),
  );
}

/**
 * The values of an item write as `target` takes them. `properties` are in the words of the request, `databaseId` is the
 * target's. In a space the personal values are set apart; a personal tenant leaves out what it does not have. The areas
 * of a project written from the person's own words into a space are set apart too and checked against their own
 * options. With `bringsOptions`, an option a value uses and the target's system property lacks is added to it.
 */
export async function adaptItemValues(
  pool: Pool,
  user: MovedItemUser,
  source: TranslationSource,
  target: TenantPlace,
  translation: RequestTranslation,
  databaseId: string,
  properties: Record<string, unknown>,
  { bringsOptions }: { bringsOptions: boolean },
): Promise<ItemValues> {
  const schema = await readSchema(pool, user, target);
  const databaseKey = [...schema.databases].find(([, id]) => id === databaseId)?.[0];
  const before = new Map([...translation.ids].map(([oldId, newId]) => [newId, oldId]));
  const columns = translation.propertyKeys.get(before.get(databaseId) ?? databaseId);
  const named = new Map<string, unknown>();
  for (const [key, value] of Object.entries(properties)) {
    const column = columns?.get(key) ?? key;
    const property = schema.properties.get(`${databaseKey}.${column}`);
    const spaceOnly = databaseKey !== undefined && SPACE_ONLY_KEYS.has(column);
    if (!property && target.member === null && spaceOnly) continue;
    const options = property && translation.optionKeys.get(before.get(property.id) ?? property.id);
    const renamed = (entry: unknown): unknown =>
      typeof entry === "string" ? (options?.get(entry) ?? entry) : translateValue(entry, translation.ids);
    named.set(column, Array.isArray(value) ? value.map(renamed) : renamed(value));
  }

  // Past an ended space the request is in the owner's personal words, and an option it added is there.
  const from = "place" in source ? source.place : personalPlace(user);
  let areas: string[] | undefined;
  if (databaseKey === PROJECTS_MODULE_ID && target.member !== null && from.member === null && named.has("tags")) {
    areas = await readOwnAreas(pool, user, named.get("tags"));
    named.delete("tags");
  }
  if (bringsOptions && from.tenantId !== target.tenantId && databaseKey !== undefined) {
    await bringOptions(pool, user, from, target, databaseKey, named);
  }

  const shared: Record<string, unknown> = {};
  const personal: Record<string, unknown> = {};
  for (const [key, value] of named) {
    const mine = target.member !== null && schema.properties.get(`${databaseKey}.${key}`)?.personal === true;
    (mine ? personal : shared)[key] = value;
  }
  return { properties: shared, personal, ...(areas === undefined ? {} : { areas }) };
}

async function bringOptions(
  pool: Pool,
  user: MovedItemUser,
  source: TenantPlace,
  target: TenantPlace,
  databaseKey: string,
  values: Map<string, unknown>,
): Promise<void> {
  const used = [...values].flatMap(([key, value]) =>
    (Array.isArray(value) ? value : [value]).flatMap((entry: unknown) =>
      typeof entry === "string" ? [{ name: `${databaseKey}.${key}`, key: entry }] : [],
    ),
  );
  // A viewer's write of the space's schema would be refused, and so is a value that needs it.
  if (used.length === 0 || target.member?.role === "viewer") return;
  const sourceSchema = await readSchema(pool, user, source);
  const targetSchema = await readSchema(pool, user, target);
  const readOption = (place: TenantPlace, propertyId: string, key: string) =>
    inPlace(user, place, () =>
      withTransaction(pool, async (client) => {
        const { rows } = await client.query<{ label: string | null; color: string | null; icon: string | null }>(
          `SELECT option.value ->> 'label' AS label, option.value ->> 'color' AS color, option.value ->> 'icon' AS icon
             FROM properties p CROSS JOIN LATERAL jsonb_array_elements(coalesce(p.config -> 'options', '[]')) option
            WHERE p.tenant_id = app_tenant_default() AND p.id = $1 AND option.value ->> 'key' = $2`,
          [propertyId, key],
        );
        return rows[0];
      }),
    );
  const renamed = new Map<string, Map<string, string>>();
  for (const { name, key } of used) {
    const from = sourceSchema.properties.get(name);
    const to = targetSchema.properties.get(name);
    if (!to || (from?.type !== "select" && from?.type !== "multi_select")) continue;
    const option = await readOption(source, from.id, key);
    // An option without a label comes from the seed, which the target had too.
    if (!option || option.label === null) continue;
    const own = await readOption(target, to.id, key);
    if (own && (own.label === option.label || own.label === null)) continue;
    const input = {
      label: option.label,
      ...(option.color === null ? {} : { color: option.color }),
      ...(option.icon === null ? {} : { icon: option.icon }),
    };
    const newKey = await inPlace(user, target, async () => {
      try {
        return (await createChokePoint(pool).addPropertyOption(to.id, input, user.userId)).key;
      } catch (error) {
        // The label is there already, under the key the value takes.
        if (error instanceof OptionLabelExistsError) return error.details.key;
        throw error;
      }
    });
    if (newKey !== key) renamed.set(name, (renamed.get(name) ?? new Map<string, string>()).set(key, newKey));
  }
  for (const [name, keys] of renamed) {
    const key = name.slice(databaseKey.length + 1);
    const value = values.get(key);
    const to = (entry: unknown): unknown => (typeof entry === "string" ? (keys.get(entry) ?? entry) : entry);
    values.set(key, Array.isArray(value) ? value.map(to) : to(value));
  }
}
