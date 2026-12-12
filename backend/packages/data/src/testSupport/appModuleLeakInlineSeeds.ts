import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import type { AppModuleKey } from "../appModules/appModuleCatalog.js";
import type { ChokePoint } from "../chokePoint/chokePoint.js";
import { withTransaction } from "../db/pool.js";
import type { DocStore } from "../docs/docStore.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { recomputeRollupCell } from "../rollup/recompute.js";
import type { DatabaseRow, ItemRow, PropertyRow } from "../types.js";
import type {
  BlobInlineDatabase,
  DeepPage,
  HostedInlineDatabase,
  InlineDatabaseHost,
  LiveInlineDatabase,
} from "./appModuleLeakInlineDatabases.js";

// What the leak fixture seeds for the inline databases that hang under what a disabled app module hides, apart from the
// archived ones: the live databases with an item and a page each, the pages two steps below the item, and what reaches
// into a live inline database through a relation, a rollup or a link. `seedAppModuleLeakData` calls these in the
// middle of its own writes, so they take what they need from it instead of importing it.

/** What the world of the fixture gives these seeds, and the app module and the suffix of the data being seeded. */
export interface InlineSeedScope {
  world: {
    tenantId: string;
    pool: Pool;
    chokePoint: ChokePoint;
    people: DatabaseRow;
    files: DatabaseRow;
    person: ItemRow;
  };
  key: AppModuleKey;
  suffix: string;
}

/** The live inline database of `host`. */
export function liveInlineOf(live: readonly LiveInlineDatabase[], host: InlineDatabaseHost): LiveInlineDatabase {
  const found = live.find((candidate) => candidate.host === host);
  if (!found) throw new Error(`The live inline database of the ${host} was not seeded`);
  return found;
}

/**
 * Live inline databases hosted by the item, a satellite and the two pages below them, each with an item and a block on
 * its page, and one that hangs under the item of the one below the item's subpage: the item, the subpage, the item of
 * that database and the database itself are the chain, so nothing a test asks of it is answered by a walk of one step.
 * They lie in no database of the app module, which is why a reader that only looks at the owner of the database reads them.
 */
export async function seedLiveInlineDatabases(
  { world, key, suffix }: InlineSeedScope,
  docs: DocStore,
  hostItemIds: Record<Exclude<InlineDatabaseHost, "itemOfInlineDatabase">, string>,
): Promise<LiveInlineDatabase[]> {
  const { chokePoint } = world;
  const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(world.tenantId, fn);
  const liveInlineDatabases: LiveInlineDatabase[] = [];
  const seed = async (host: InlineDatabaseHost, hostItemId: string): Promise<void> => {
    const name = `Leak ${key} live inline of ${host} ${suffix}`;
    const itemTitle = `Leak ${key} live inline item of ${host} ${suffix}`;
    const pageText = `Leak ${key} live inline page text of ${host} ${suffix}`;
    const database = await inTenant(async () => {
      const inline = await chokePoint.createDatabase({ name, parentItemId: hostItemId });
      await chokePoint.createProperty({ databaseId: inline.id, key: "name", name: "Name", type: "title" });
      return inline;
    });
    const item = await inTenant(() =>
      chokePoint.createItem({ databaseId: database.id, properties: { name: itemTitle } }),
    );
    await inTenant(() =>
      docs.putBlock(item.id, { id: randomUUID(), flavour: "paragraph", fields: { text: pageText } }, "user"),
    );
    liveInlineDatabases.push({ host, hostItemId, database, name, item, itemTitle, pageText });
  };
  for (const host of ["item", "satellite", "pageUnderSatellite", "pageUnderItem"] as const) {
    await seed(host, hostItemIds[host]);
  }
  await seed("itemOfInlineDatabase", liveInlineOf(liveInlineDatabases, "pageUnderItem").item.id);
  return liveInlineDatabases;
}

/** The pages two steps below the item: the page of its subpage, and the page of the item of the inline database below it. */
export async function seedDeepPages(
  { world, key, suffix }: InlineSeedScope,
  docs: DocStore,
  hosts: { subpageId: string; inlineItemId: string },
): Promise<DeepPage[]> {
  const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(world.tenantId, fn);
  const deepPages: DeepPage[] = [];
  for (const [host, hostItemId] of [
    ["subpage", hosts.subpageId],
    ["inlineItem", hosts.inlineItemId],
  ] as const) {
    const title = `Leak ${key} deep page of the ${host} ${suffix}`;
    const text = `Leak ${key} deep page text of the ${host} ${suffix}`;
    const pageItemId = (
      await inTenant(() =>
        withTransaction(world.pool, (client) =>
          createSubpageWithClient(client, { parent: { itemId: hostItemId }, title }, "user"),
        ),
      )
    ).pages[0]?.pageItemId;
    if (!pageItemId) throw new Error(`The page below the ${host} of ${key} was not created`);
    await inTenant(() =>
      docs.putBlock(pageItemId, { id: randomUUID(), flavour: "paragraph", fields: { text } }, "user"),
    );
    const page = await inTenant(() => world.chokePoint.findItem(pageItemId));
    if (!page) throw new Error(`The page below the ${host} of ${key} is missing`);
    deepPages.push({ host, hostItemId, page, title, text });
  }
  return deepPages;
}

/** What `seedInlineRelations` wrote. */
export interface InlineRelationSeed {
  /** The properties of People and Files into the live inline databases, the one back, and the rollup over them. */
  relation: {
    property: PropertyRow;
    backProperty: PropertyRow;
    rollupProperty: PropertyRow;
    filesProperty: PropertyRow;
    deepFilesProperty: PropertyRow;
  };
  /** A Files item linked only to the items of live inline databases that hang under the item, and its blob. */
  file: { item: ItemRow; title: string; blobId: string };
  /** A Person that was related to the item and to the inline item and trashed, with both rollups recomputed. */
  trashedPerson: ItemRow;
}

/**
 * What reaches into a live inline database through a relation: a relation property of People and one of Files into the
 * database below the item and one of Files into the deepest, a rollup of People over the first, the edges of the
 * Person (in both directions) and of a Files item that is linked to the items of inline databases only, and a Person
 * that was trashed after it was related to the item and to the inline item.
 */
export async function seedInlineRelations(
  { world, key, suffix }: InlineSeedScope,
  seed: {
    /** The rollup of People over the relation into the app module's database, which the trashed Person has too. */
    rollupProperty: PropertyRow;
    /** The key of the relation property from People (and from Files) into the live inline database below the item. */
    inlineKey: string;
    /** The key of the back relation property that lists a database among the collections related to the Person. */
    backRelationKey: string;
    shallowInline: LiveInlineDatabase;
    deepInline: LiveInlineDatabase;
    /** Relates a Person to the app module's item. */
    relatePerson: (person: ItemRow) => Promise<void>;
    newBlob: () => Promise<string>;
  },
): Promise<InlineRelationSeed> {
  const { chokePoint, pool, people, files, person } = world;
  const { shallowInline, deepInline, inlineKey } = seed;
  const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(world.tenantId, fn);
  const relationProperty = async (
    source: DatabaseRow,
    propertyKey: string,
    target: DatabaseRow,
  ): Promise<PropertyRow> =>
    (
      await inTenant(() =>
        chokePoint.createRelationProperty({
          sourceDatabaseId: source.id,
          key: propertyKey,
          name: propertyKey,
          targetDatabaseId: target.id,
          cardinality: "many_to_many",
        }),
      )
    ).property;
  const relate = (property: PropertyRow, callerItemId: string, targetItemId: string) =>
    inTenant(() => chokePoint.createRelation({ relationPropertyId: property.id, callerItemId, targetItemId }));

  const property = await relationProperty(people, inlineKey, shallowInline.database);
  const rollupProperty = await inTenant(() =>
    chokePoint.createProperty({
      databaseId: people.id,
      key: `${inlineKey}Count`,
      name: `${inlineKey}Count`,
      type: "rollup",
      config: { relationPropertyKey: inlineKey, aggregation: "count" },
    }),
  );
  await relate(property, person.id, shallowInline.item.id);
  await inTenant(() => recomputeRollupCell(pool, rollupProperty.id, person.id));
  // The back property of the inline database is what lists it among the collections related to the Person.
  const backProperty = await relationProperty(shallowInline.database, seed.backRelationKey, people);
  await relate(backProperty, shallowInline.item.id, person.id);
  const filesProperty = await relationProperty(files, inlineKey, shallowInline.database);
  const deepFilesProperty = await relationProperty(files, `${inlineKey}Deep`, deepInline.database);

  const trashedPerson = await inTenant(() =>
    chokePoint.createItem({ databaseId: people.id, properties: { name: `Leak ${key} trashed person ${suffix}` } }),
  );
  await seed.relatePerson(trashedPerson);
  await relate(property, trashedPerson.id, shallowInline.item.id);
  for (const rollup of [seed.rollupProperty, rollupProperty]) {
    await inTenant(() => recomputeRollupCell(pool, rollup.id, trashedPerson.id));
  }
  await inTenant(() => chokePoint.softDeleteItem(people.id, trashedPerson.id));

  const title = `Leak ${key} inline file ${suffix}`;
  const blobId = await seed.newBlob();
  const item = await inTenant(() =>
    chokePoint.createItem({
      databaseId: files.id,
      properties: { name: title, type: "png", file: { blobId } },
    }),
  );
  await relate(filesProperty, item.id, shallowInline.item.id);
  await relate(deepFilesProperty, item.id, deepInline.item.id);
  return {
    relation: { property, backProperty, rollupProperty, filesProperty, deepFilesProperty },
    file: { item, title, blobId },
    trashedPerson,
  };
}

/**
 * An inline database of another page of `hostItemId`, archived once the page is trashed with an item inside it that
 * holds a blob that only what the app module hides holds. It hangs under a trashed page, so that trashing the item
 * above does not cascade into a database that refuses writes.
 */
export async function seedBlobInlineDatabase(
  { world, key, suffix }: InlineSeedScope,
  seed: { pagesDatabaseId: string; newBlob: () => Promise<string> },
  host: BlobInlineDatabase["host"],
  hostItemId: string,
): Promise<BlobInlineDatabase> {
  const { chokePoint, pool } = world;
  const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(world.tenantId, fn);
  const blobId = await seed.newBlob();
  const itemTitle = `Leak ${key} inline attachment of the ${host} ${suffix}`;
  const name = `Leak ${key} inline of the trashed page of the ${host} ${suffix}`;
  const pageId = (
    await inTenant(() =>
      withTransaction(pool, (client) =>
        createSubpageWithClient(
          client,
          { parent: { itemId: hostItemId }, title: `Leak ${key} blob page of the ${host} ${suffix}` },
          "user",
        ),
      ),
    )
  ).pages[0]?.pageItemId;
  if (!pageId) throw new Error(`The blob page below the ${host} of ${key} was not created`);
  const database = await inTenant(async () => {
    const inline = await chokePoint.createDatabase({ name, parentItemId: pageId });
    await chokePoint.createProperty({ databaseId: inline.id, key: "name", name: "Name", type: "title" });
    await chokePoint.createProperty({ databaseId: inline.id, key: "attachment", name: "Attachment", type: "file" });
    return inline;
  });
  const item = await inTenant(() =>
    chokePoint.createItem({ databaseId: database.id, properties: { name: itemTitle, attachment: { blobId } } }),
  );
  await inTenant(() => chokePoint.softDeleteItem(seed.pagesDatabaseId, pageId));
  await inTenant(() => chokePoint.archiveDatabase(database.id));
  return { host, pageId, database, name, item, itemTitle, blobId };
}

/** Archived inline databases, one for each host: what the app module hides without being in a database it owns. */
export async function seedHostedInlineDatabases(
  { world, key, suffix }: InlineSeedScope,
  hosts: readonly (readonly [HostedInlineDatabase["host"], string])[],
): Promise<HostedInlineDatabase[]> {
  const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(world.tenantId, fn);
  const hosted: HostedInlineDatabase[] = [];
  for (const [host, hostItemId] of hosts) {
    const name = `Leak ${key} inline of ${host} ${suffix}`;
    const database = await inTenant(async () => {
      const inline = await world.chokePoint.createDatabase({ name, parentItemId: hostItemId });
      return world.chokePoint.archiveDatabase(inline.id);
    });
    hosted.push({ host, database, name });
  }
  return hosted;
}
