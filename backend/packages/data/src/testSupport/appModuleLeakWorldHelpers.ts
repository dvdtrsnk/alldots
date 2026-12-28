import { randomUUID } from "node:crypto";
import { runInTenant } from "@alldots/shared";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { withTransaction } from "../db/pool.js";
import type { PropertyRow } from "../types.js";
import type { AppModuleLeakWorld } from "./appModuleLeakFixtures.js";

// Small reads and writes of the leak world that `seedAppModuleLeakData` repeats for every app module.

const IMAGE_BYTES = 5;

/** The first writable property of `type` of the database, or `null`. */
export async function userProperty(
  world: Pick<AppModuleLeakWorld, "tenantId" | "chokePoint">,
  databaseId: string,
  types: readonly string[],
): Promise<PropertyRow | null> {
  const properties = await runInTenant(world.tenantId, () => world.chokePoint.listProperties(databaseId));
  return properties.find((property) => property.owner === "user" && types.includes(property.type)) ?? null;
}

/**
 * A select property of the database an item can hold a choice in: a writable one, else one the system owns, which the
 * item is then created through the owning process (Transcripts holds its pipeline status only).
 */
export async function selectProperty(
  world: Pick<AppModuleLeakWorld, "tenantId" | "chokePoint">,
  databaseId: string,
): Promise<PropertyRow | null> {
  const properties = await runInTenant(world.tenantId, () => world.chokePoint.listProperties(databaseId));
  return (
    properties.find((property) => property.type === "select" && property.owner === "user") ??
    properties.find((property) => property.type === "select") ??
    null
  );
}

/** A blob row of a small image, through the production write, and its id. */
export async function newBlob(world: Pick<AppModuleLeakWorld, "tenantId" | "pool">): Promise<string> {
  const blob = await runInTenant(world.tenantId, () =>
    withTransaction(world.pool, async (client) =>
      createBlob(client, {
        mimeType: "image/png",
        byteSize: IMAGE_BYTES,
        storageKey: await tenantBlobStorageKey(client, `blobs/${randomUUID()}`),
      }),
    ),
  );
  return blob.id;
}
