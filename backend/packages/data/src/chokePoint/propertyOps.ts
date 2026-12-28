// The properties domain of the choke point: list, read, resolve, create, rename, reconfigure, retype
// and delete properties, add and change select options, and the transaction-scoped
// `propertyDeleteWithClient` for the approved-operation executor. Relation-definition writes are not
// here.
import type { PoolClient } from "pg";
import { assertMemberMayWrite, runAfterCommit, withTransaction } from "../db/pool.js";
import { notifyInvalidation } from "../realtimeHook.js";
import { ForbiddenError, NotFoundError, OptionLabelExistsError, ValidationError } from "../errors.js";
import type { DatabaseRow, PropertyRow, PropertyType } from "../types.js";
import type { ChokePointDeps } from "./chokePointDeps.js";
import * as propertiesStore from "./propertiesStore.js";
import * as relationsStore from "./relationsStore.js";
import * as databasesStore from "./databasesStore.js";
import { assertNoComputedKeyCollision } from "./computedKeyRegistry.js";
import { applyRollupConfig } from "../rollup/config.js";
import { enqueueRollupBackfill } from "../rollup/recompute.js";
import { assertRelationDeletable, assertSourceDeletable, assertSourceRetypeAllowed } from "../rollup/mirror.js";
import { enqueuePropertyTypeMigration, isConversionSupported } from "../migrationJob/propertyTypeMigration.js";
import { currentTenantScope } from "@alldots/shared";
import { enqueueItemSearchBackfill } from "../search/itemSearchBackfill.js";
import { EMAILS_MODULE_ID } from "../seed/emailModuleKeys.js";
import type { DatabaseReader } from "../agentGrants/agentDatabaseAccess.js";
import { leaveOutClosedRelationProperties } from "../appModules/closedAppModuleDatabases.js";
import {
  leaveOutClosedDatabaseOptionsOfProperties,
  leaveOutClosedDatabaseOptionsOfProperty,
} from "../appModules/closedDatabaseOptions.js";
import { assertPropertyOptionAppModuleOpen } from "./databaseGuards.js";
import {
  assertReaderDatabaseRead,
  assertReaderDatabaseWrite,
  assertReaderPropertyAccess,
  assertReaderPropertyOptionWrite,
  assertReaderPropertyWrite,
} from "./readerObjectAccess.js";
import {
  createCatalogResolver,
  resolveProperty,
  toManifestLocale,
  type CatalogResolver,
  type ResolvedOption,
} from "../manifest/catalogResolution.js";
import { loadFullModuleRegistry } from "../manifest/fullModuleRegistry.js";

/**
 * After a property changes, its database's search documents are rebuilt by the backfill queued in
 * this transaction, so existing values become searchable or stop being. The job key names the
 * database, so repeated writes collapse. Emails are not reindexed (mail owns their rows). Outside a tenant scope the job cannot be keyed, so nothing is queued.
 */
export async function enqueuePropertySearchReindex(client: PoolClient, databaseIds: Iterable<string>): Promise<void> {
  if (currentTenantScope()?.kind !== "tenant") return;
  for (const databaseId of new Set(databaseIds)) {
    const database = await databasesStore.getDatabase(client, databaseId);
    if (!database || database.ownerModuleId === EMAILS_MODULE_ID) continue;
    await enqueueItemSearchBackfill(client, { databaseId });
  }
}

let optionCatalogResolverPromise: Promise<CatalogResolver> | undefined;

/**
 * Built once per process from `loadFullModuleRegistry`, since the choke point is constructed from a
 * pool alone. A failed load is not cached, so the next call retries.
 */
function getOptionCatalogResolver(): Promise<CatalogResolver> {
  optionCatalogResolverPromise ??= loadFullModuleRegistry()
    .then((registry) => createCatalogResolver(registry))
    .catch((error: unknown) => {
      optionCatalogResolverPromise = undefined;
      throw error;
    });
  return optionCatalogResolverPromise;
}

/**
 * In the option write's transaction: queue the search reindex, register the schema invalidation for
 * after commit, and return the option as `resolveProperty` projects it, labelled in `locale`.
 */
async function finishOptionWrite(
  client: PoolClient,
  written: propertiesStore.PropertyOptionWrite,
  catalogResolver: CatalogResolver,
  locale: string,
  actingUserId: string | undefined,
): Promise<ResolvedOption> {
  const { property, database, optionKey } = written;
  const catalogs = await catalogResolver.getCatalogsForDbKey(database.key);
  const option = resolveProperty(property, database.key, catalogs, toManifestLocale(locale)).options?.find(
    (candidate) => candidate.key === optionKey,
  );
  if (!option) {
    // An invariant breach, not a domain NotFoundError: the option was written in this transaction.
    throw new Error(`Option written to property ${property.id} in this transaction is missing from its projection`);
  }
  await enqueuePropertySearchReindex(client, [property.databaseId]);
  runAfterCommit(client, () =>
    notifyInvalidation({ scope: "schema", databaseId: property.databaseId, userId: actingUserId }),
  );
  return option;
}

/**
 * `propertiesStore.adoptPropertyOption` in the caller's transaction, with the reindex and the schema invalidation of any
 * option write. Returns the key to store, `null` when the property is full.
 */
export async function adoptPropertyOptionWithClient(
  client: PoolClient,
  propertyId: string,
  option: { key: string; label?: string },
): Promise<string | null> {
  const written = await propertiesStore.adoptPropertyOption(client, propertyId, option);
  if (!written?.added) return written?.optionKey ?? null;
  await enqueuePropertySearchReindex(client, [written.property.databaseId]);
  runAfterCommit(client, () => notifyInvalidation({ scope: "schema", databaseId: written.property.databaseId }));
  return written.optionKey;
}

/**
 * The store write of an option (`write`) for a reader. A label another option already has is `option_label_exists`
 * with that option's key; when that option names a database of a disabled app module the reader is not told it, so the
 * conflict is refused as a write to that option (`assertPropertyOptionAppModuleOpen`: 403 `app_module_disabled`) and the
 * key stays out of the answer. Both option writes that check a label (`add`, `update`) go through here. The check runs
 * after the store took the property row and, for the one property that can name databases (the select `targetDatabase`
 * of the Inbox item types database, no other), takes the switch rows `FOR SHARE` then; `setAppModules` locks the switch
 * rows and no property row, so the order cannot deadlock. Without a reader
 * the conflict is the system writer's and passes as it is.
 */
async function writeOptionRefusingHiddenLabelConflict(
  client: PoolClient,
  reader: DatabaseReader | undefined,
  propertyId: string,
  write: () => Promise<propertiesStore.PropertyOptionWrite>,
): Promise<propertiesStore.PropertyOptionWrite> {
  try {
    return await write();
  } catch (error) {
    if (reader !== undefined && error instanceof OptionLabelExistsError) {
      await assertPropertyOptionAppModuleOpen(client, propertyId, error.details.key);
    }
    throw error;
  }
}

/** Transaction-scoped counterpart to `chokePoint.deleteProperty`, for `ApprovedOperationExecutor`'s locked transaction. */
export async function propertyDeleteWithClient(
  client: PoolClient,
  id: string,
  actingUserId?: string,
): Promise<PropertyRow> {
  const property = await propertiesStore.getProperty(client, id);
  if (!property) throw new NotFoundError(`Property ${id} not found`);

  const invalidatedDatabaseIds = new Set([property.databaseId]);
  if (property.type === "relation") {
    const reldef = await relationsStore.getRelationDefinitionByPropertyId(client, id);
    if (reldef) {
      await assertRelationDeletable(client, reldef.id);
      const otherPropertyId = reldef.propertyIdA === id ? reldef.propertyIdB : reldef.propertyIdA;
      if (otherPropertyId) {
        const otherProperty = await propertiesStore.getProperty(client, otherPropertyId);
        if (otherProperty?.locked) {
          throw new ForbiddenError(`Cannot delete: the paired relation property ${otherPropertyId} is locked`);
        }
        if (otherProperty) invalidatedDatabaseIds.add(otherProperty.databaseId);
        await propertiesStore.deleteProperty(client, otherPropertyId);
      }
    }
  } else {
    await assertSourceDeletable(client, property.databaseId, property.key);
  }
  const deleted = await propertiesStore.deleteProperty(client, id);
  await enqueuePropertySearchReindex(client, invalidatedDatabaseIds);
  runAfterCommit(client, () => {
    for (const databaseId of invalidatedDatabaseIds)
      notifyInvalidation({ scope: "schema", databaseId, userId: actingUserId });
  });
  return deleted;
}

/** Shared by `updatePropertyConfig` and `updateProperty`, so the latter runs it in one transaction with a rename/retype. */
async function updatePropertyConfigWithClient(
  client: PoolClient,
  id: string,
  config: Record<string, unknown>,
): Promise<PropertyRow> {
  const property = await propertiesStore.updatePropertyConfig(client, id, config);
  if (property.type === "rollup") {
    await applyRollupConfig(client, property);
    await enqueueRollupBackfill(client, property.id);
  }
  return property;
}

/** Shared by `changePropertyType` and `updateProperty`, as `updatePropertyConfigWithClient`. */
async function changePropertyTypeWithClient(
  client: PoolClient,
  id: string,
  newType: PropertyType,
  config?: Record<string, unknown>,
): Promise<PropertyRow> {
  const property = await propertiesStore.getPropertyForUpdate(client, id);
  if (!property) throw new ValidationError(`Property ${id} not found`);
  const oldType = property.type;
  if (oldType === newType) return property;

  if ([oldType, newType].includes("relation") || [oldType, newType].includes("rollup")) {
    throw new ValidationError("Retyping into or out of 'relation'/'rollup' is not supported via changePropertyType", {
      field: "type",
    });
  }
  await assertSourceRetypeAllowed(client, property.databaseId, property.key, newType);
  if (!isConversionSupported(oldType, newType)) {
    throw new ValidationError(`No conversion path from '${oldType}' to '${newType}'; create a new property instead`, {
      field: "type",
    });
  }

  const updated = await propertiesStore.changePropertyType(client, id, newType, "pending", config);
  await enqueuePropertyTypeMigration(client, id, oldType);
  return updated;
}

/** Lets `updatePropertyWithDatabase` read the owning database in the same transaction as the patch. */
async function updatePropertyWithClient(
  client: PoolClient,
  id: string,
  input: { name?: string; config?: Record<string, unknown>; type?: PropertyType },
): Promise<{ property: PropertyRow; typeChanged: boolean }> {
  let property = await propertiesStore.getPropertyForUpdate(client, id);
  if (!property) throw new NotFoundError(`Property ${id} not found`);

  // Checked inside the transaction after the existence check, so an unknown id is always 404
  // whatever the patch shape.
  if (input.name === undefined && input.config === undefined && input.type === undefined) {
    throw new ValidationError("Patch must include at least one field", { reason: "empty_patch" });
  }

  // Re-checked against the row this transaction fetched, so a concurrent type change cannot slip a
  // patch past a relation property.
  if (property.type === "relation" && (input.type !== undefined || input.config !== undefined)) {
    const field = input.type !== undefined ? "type" : "config";
    throw new ValidationError(`Property ${id} is a relation; ${field} is changed only via its relation definition`, {
      field,
      reason: "relation_definition_required",
    });
  }

  if (input.name !== undefined) {
    property = await propertiesStore.renameProperty(client, id, input.name);
  }
  let typeChanged = false;
  if (input.type !== undefined && input.type !== property.type) {
    property = await changePropertyTypeWithClient(client, id, input.type, input.config);
    typeChanged = true;
  } else if (input.config !== undefined) {
    property = await updatePropertyConfigWithClient(client, id, input.config);
  }
  return { property, typeChanged };
}

/**
 * What a reader the closed databases are hidden from is told of `properties`: no relation property into a closed
 * database and no option that names one.
 */
async function describeToReader<T extends Pick<PropertyRow, "databaseId" | "key" | "type" | "config">>(
  client: PoolClient,
  properties: T[],
): Promise<T[]> {
  return leaveOutClosedDatabaseOptionsOfProperties(client, await leaveOutClosedRelationProperties(client, properties));
}

export function createPropertyOps(deps: Pick<ChokePointDeps, "pool" | "computedKeyRegistry">) {
  const { pool, computedKeyRegistry } = deps;
  return {
    /**
     * Operations below that take a `reader` need `read` (reads) or `write` (writes) on the property's
     * database, checked first in the operation's transaction. A read of a closed app-module database answers as
     * for a database that does not exist, to every reader; a write requested against one is refused 403
     * `app_module_disabled`, also when the other side of a relation lies in it. `listProperties`, `getProperty` and
     * `findPropertiesByKey` also leave out a relation property into a closed app-module database for a reader: it
     * does not exist for it, as in the schema. They and the answer of `updateProperty` and
     * `updatePropertyWithDatabase` leave out the options that name a closed app-module database too, and
     * `addPropertyOption` and `updatePropertyOption` (each for a label such an option has) and `removePropertyOption`
     * refuse a write that names one with 403 `app_module_disabled`. The stored property keeps every option.
     */
    async listProperties(databaseId: string, reader?: DatabaseReader): Promise<PropertyRow[]> {
      return withTransaction(pool, async (client) => {
        if (reader === undefined) return propertiesStore.listPropertiesByDatabase(client, databaseId);
        await assertReaderDatabaseRead(client, reader, databaseId);
        return describeToReader(client, await propertiesStore.listPropertiesByDatabase(client, databaseId));
      });
    },
    async getProperty(id: string, reader?: DatabaseReader): Promise<PropertyRow | null> {
      return withTransaction(pool, async (client) => {
        if (reader === undefined) return propertiesStore.getProperty(client, id);
        await assertReaderPropertyAccess(client, reader, id, "read");
        const property = await propertiesStore.getProperty(client, id);
        return property === null ? null : ((await describeToReader(client, [property]))[0] ?? null);
      });
    },

    /** Resolves a relation route's `:propertyKey`; edge calls take a property id, never a key. */
    async getPropertyByKey(databaseId: string, key: string): Promise<PropertyRow | null> {
      return withTransaction(pool, (client) => propertiesStore.getPropertyByKey(client, databaseId, key));
    },

    /** See `propertiesStore.findPropertiesByKey`. */
    async findPropertiesByKey(
      databaseId: string,
      key: string,
      type?: PropertyType,
      reader?: DatabaseReader,
    ): Promise<PropertyRow[]> {
      return withTransaction(pool, async (client) => {
        if (reader === undefined) return propertiesStore.findPropertiesByKey(client, databaseId, key, type);
        await assertReaderDatabaseRead(client, reader, databaseId);
        return describeToReader(client, await propertiesStore.findPropertiesByKey(client, databaseId, key, type));
      });
    },

    async createProperty(
      input: propertiesStore.CreatePropertyInput,
      actingUserId?: string,
      reader?: DatabaseReader,
    ): Promise<PropertyRow> {
      assertNoComputedKeyCollision(computedKeyRegistry, input.key);
      if (input.type === "rollup") {
        return withTransaction(pool, async (client) => {
          assertMemberMayWrite();
          if (reader !== undefined) await assertReaderDatabaseWrite(client, reader, input.databaseId);
          const property = await propertiesStore.createProperty(client, input);
          await applyRollupConfig(client, property);
          await enqueueRollupBackfill(client, property.id);
          const finalProperty = await propertiesStore.getProperty(client, property.id);
          if (!finalProperty) {
            // An invariant breach, not a domain NotFoundError: the row was created in this transaction.
            throw new Error(`Rollup property ${property.id} created in this transaction could not be read back`);
          }
          await enqueuePropertySearchReindex(client, [finalProperty.databaseId]);
          runAfterCommit(client, () =>
            notifyInvalidation({ scope: "schema", databaseId: finalProperty.databaseId, userId: actingUserId }),
          );
          return finalProperty;
        });
      }
      return withTransaction(pool, async (client) => {
        assertMemberMayWrite();
        if (reader !== undefined) await assertReaderDatabaseWrite(client, reader, input.databaseId);
        const property = await propertiesStore.createProperty(client, input);
        await enqueuePropertySearchReindex(client, [property.databaseId]);
        runAfterCommit(client, () =>
          notifyInvalidation({ scope: "schema", databaseId: property.databaseId, userId: actingUserId }),
        );
        return property;
      });
    },

    async renameProperty(id: string, name: string, actingUserId?: string): Promise<PropertyRow> {
      return withTransaction(pool, async (client) => {
        assertMemberMayWrite();
        const property = await propertiesStore.renameProperty(client, id, name);
        await enqueuePropertySearchReindex(client, [property.databaseId]);
        runAfterCommit(client, () =>
          notifyInvalidation({ scope: "schema", databaseId: property.databaseId, userId: actingUserId }),
        );
        return property;
      });
    },

    async updatePropertyConfig(
      id: string,
      config: Record<string, unknown>,
      actingUserId?: string,
    ): Promise<PropertyRow> {
      return withTransaction(pool, async (client) => {
        assertMemberMayWrite();
        const property = await updatePropertyConfigWithClient(client, id, config);
        await enqueuePropertySearchReindex(client, [property.databaseId]);
        runAfterCommit(client, () =>
          notifyInvalidation({ scope: "schema", databaseId: property.databaseId, userId: actingUserId }),
        );
        return property;
      });
    },

    async changePropertyType(id: string, newType: PropertyType, actingUserId?: string): Promise<PropertyRow> {
      return withTransaction(pool, async (client) => {
        assertMemberMayWrite();
        const property = await changePropertyTypeWithClient(client, id, newType);
        await enqueuePropertySearchReindex(client, [property.databaseId]);
        runAfterCommit(client, () =>
          notifyInvalidation({ scope: "schema", databaseId: property.databaseId, userId: actingUserId }),
        );
        return property;
      });
    },

    /**
     * `PATCH /api/properties/:id`: applies `name`/`config`/`type` in one transaction, so a 403 from the
     * locked-schema checks also rolls back a rename in the same call.
     */
    async updateProperty(
      id: string,
      input: { name?: string; config?: Record<string, unknown>; type?: PropertyType },
      actingUserId?: string,
      reader?: DatabaseReader,
    ): Promise<{ property: PropertyRow; typeChanged: boolean }> {
      return withTransaction(pool, async (client) => {
        assertMemberMayWrite();
        if (reader !== undefined) await assertReaderPropertyWrite(client, reader, id);
        const result = await updatePropertyWithClient(client, id, input);
        await enqueuePropertySearchReindex(client, [result.property.databaseId]);
        runAfterCommit(client, () =>
          notifyInvalidation({ scope: "schema", databaseId: result.property.databaseId, userId: actingUserId }),
        );
        return {
          ...result,
          property:
            reader === undefined
              ? result.property
              : await leaveOutClosedDatabaseOptionsOfProperty(client, result.property),
        };
      });
    },

    /**
     * `updateProperty` that also reads the owning database in the same transaction, for the REST
     * response's catalog/locale resolution, so a concurrently deleted database cannot fail an update that
     * already succeeded.
     */
    async updatePropertyWithDatabase(
      id: string,
      input: { name?: string; config?: Record<string, unknown>; type?: PropertyType },
      actingUserId?: string,
      reader?: DatabaseReader,
    ): Promise<{ property: PropertyRow; typeChanged: boolean; database: DatabaseRow }> {
      return withTransaction(pool, async (client) => {
        assertMemberMayWrite();
        if (reader !== undefined) await assertReaderPropertyWrite(client, reader, id);
        const result = await updatePropertyWithClient(client, id, input);
        await enqueuePropertySearchReindex(client, [result.property.databaseId]);
        const database = await databasesStore.getDatabase(client, result.property.databaseId);
        if (!database) throw new NotFoundError(`Database ${result.property.databaseId} not found`);
        runAfterCommit(client, () =>
          notifyInvalidation({ scope: "schema", databaseId: result.property.databaseId, userId: actingUserId }),
        );
        return {
          ...result,
          property:
            reader === undefined
              ? result.property
              : await leaveOutClosedDatabaseOptionsOfProperty(client, result.property),
          database,
        };
      });
    },

    /**
     * Appends an option to a select or multi_select property, also on a schema-locked database, and
     * returns it with its generated key. The stored label makes the locale irrelevant. The catalog
     * resolver is obtained before the transaction so it never waits on manifest loading.
     */
    async addPropertyOption(
      propertyId: string,
      input: { label: string; color?: string; icon?: string },
      actingUserId?: string,
      reader?: DatabaseReader,
    ): Promise<ResolvedOption> {
      const catalogResolver = await getOptionCatalogResolver();
      return withTransaction(pool, async (client) => {
        assertMemberMayWrite();
        if (reader !== undefined) await assertReaderPropertyWrite(client, reader, propertyId);
        const written = await writeOptionRefusingHiddenLabelConflict(client, reader, propertyId, () =>
          propertiesStore.addPropertyOption(client, propertyId, input, catalogResolver),
        );
        return finishOptionWrite(client, written, catalogResolver, "en", actingUserId);
      });
    },

    /**
     * Writes the label, color or both of one option, also on a schema-locked database; the key never
     * changes. `locale` picks the catalog language when the option stores no label.
     */
    async updatePropertyOption(
      propertyId: string,
      optionKey: string,
      patch: { label?: string; color?: string; icon?: string | null },
      locale: string,
      actingUserId?: string,
      reader?: DatabaseReader,
    ): Promise<ResolvedOption> {
      const catalogResolver = await getOptionCatalogResolver();
      return withTransaction(pool, async (client) => {
        assertMemberMayWrite();
        if (reader !== undefined) await assertReaderPropertyOptionWrite(client, reader, propertyId, optionKey);
        const written = await writeOptionRefusingHiddenLabelConflict(client, reader, propertyId, () =>
          propertiesStore.updatePropertyOption(client, propertyId, optionKey, patch, catalogResolver),
        );
        return finishOptionWrite(client, written, catalogResolver, locale, actingUserId);
      });
    },

    /**
     * Returns the row the DELETE removed, so a concurrent rename cannot make the response describe a state
     * the deleted row never had.
     */
    async deleteProperty(id: string, actingUserId?: string, reader?: DatabaseReader): Promise<PropertyRow> {
      return withTransaction(pool, async (client) => {
        assertMemberMayWrite();
        if (reader !== undefined) await assertReaderPropertyWrite(client, reader, id);
        return propertyDeleteWithClient(client, id, actingUserId);
      });
    },

    /**
     * `deleteProperty` that also reads the owning database in the same transaction, for the REST response's
     * catalog/locale resolution, so a concurrently deleted database cannot fail a delete that already succeeded.
     */
    async deletePropertyWithDatabase(
      id: string,
      actingUserId?: string,
      reader?: DatabaseReader,
    ): Promise<{ property: PropertyRow; database: DatabaseRow }> {
      return withTransaction(pool, async (client) => {
        assertMemberMayWrite();
        if (reader !== undefined) await assertReaderPropertyWrite(client, reader, id);
        const property = await propertyDeleteWithClient(client, id, actingUserId);
        const database = await databasesStore.getDatabase(client, property.databaseId);
        if (!database) throw new NotFoundError(`Database ${property.databaseId} not found`);
        return { property, database };
      });
    },
  };
}
