import { beforeAll, describe, expect, it } from "vitest";
import { ModuleRegistry } from "@alldots/module-registry";
import { resolveProperty } from "../../manifest/catalogResolution.js";
import type { PropertyRow } from "../../types.js";

/** The `systemDatabases` module's cs/en catalogs, loaded through the registry as the server loads them. */
const SYSTEM_DATABASES_PATH = new URL("../../seed/systemDatabasesModuleManifest.js", import.meta.url).href;

/** The row a built-in relation property of Projects has: its label is read from the catalog, not stored. */
function relationRow(key: string): PropertyRow {
  return {
    id: `${key}-id`,
    databaseId: "projects-database",
    key,
    name: null,
    type: "relation",
    config: {},
    owner: "user",
    ownerProcess: null,
    locked: false,
    migrationStatus: "stable",
    personal: false,
  };
}

describe("the labels of the project tree properties", () => {
  let catalogs: Awaited<ReturnType<ModuleRegistry["getCatalogs"]>>;

  beforeAll(async () => {
    const registry = new ModuleRegistry(() => new Set(["systemDatabases"]));
    await registry.loadModule(SYSTEM_DATABASES_PATH);
    catalogs = await registry.getCatalogs("systemDatabases");
  }, 30_000);

  it.each([
    ["subprojects", "Podprojekty", "Subprojects"],
    ["parent", "Nadřazený projekt", "Parent project"],
  ] as const)("resolves Projects.%s to its Czech and English label", (key, cs, en) => {
    expect(resolveProperty(relationRow(key), "projects", catalogs, "cs").name).toBe(cs);
    expect(resolveProperty(relationRow(key), "projects", catalogs, "en").name).toBe(en);
  });

  it("has both labels in both languages in the catalog", () => {
    for (const language of ["cs", "en"] as const) {
      expect(catalogs?.[language]["property.projects.subprojects.name"]).toBeTypeOf("string");
      expect(catalogs?.[language]["property.projects.parent.name"]).toBeTypeOf("string");
    }
  });
});
