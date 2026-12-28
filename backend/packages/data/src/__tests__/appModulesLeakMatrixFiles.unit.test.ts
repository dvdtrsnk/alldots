import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { APP_MODULES_WITH_DATABASES } from "../appModules/appModuleCatalog.js";

// A file that registers no rows leaves its app module out of the leak matrix without a failure, so the files are read
// as text and compared with the catalog.
describe("the files of the app module leak matrix", () => {
  it.each(APP_MODULES_WITH_DATABASES)("run the rows of the app module $key", async ({ key }) => {
    const file = `appModulesLeakMatrix${key.charAt(0).toUpperCase()}${key.slice(1)}.test.ts`;
    const text = await readFile(fileURLToPath(new URL(file, import.meta.url)), "utf8");
    const lines = text.split("\n").map((line) => line.trim());
    expect(lines, `${file} does not run the rows of ${key}`).toContain(`registerLeakMatrix("${key}");`);
  });
});
