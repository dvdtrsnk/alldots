import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The envelope functions serialize a row as it is stored. A route answers through the adapter, which projects the row
// first (`adapter/shownItems.ts`), so only the adapter and the generic item routes, which project in their own
// transaction, import them.

const SOURCE_DIRECTORY = fileURLToPath(new URL("../../", import.meta.url));
const UNPROJECTING = [
  "toItemEnvelope",
  "toItemEnvelopes",
  "toItemEnvelopesOn",
  "toItemEnvelopeWithBlobs",
  "toItemDetailEnvelope",
];
const ENVELOPE_STATEMENT = /\b(?:import|export)\s+([^;]*?)\s+from\s+"[^"]*\/itemEnvelope\.js"/g;

/** Whether `source` imports or re-exports a function that does not project, by name or as a whole module. */
function takesUnprojected(source: string): boolean {
  return [...source.matchAll(ENVELOPE_STATEMENT)].some(([, clause]) => {
    if (clause!.startsWith("type ")) return false;
    if (clause!.startsWith("*")) return true;
    const names = clause!.replace(/[{}]/g, "").split(",");
    return names.some((name) => UNPROJECTING.includes(name.trim().split(/\s+/)[0]!));
  });
}

function offenders(files: ReadonlyArray<{ path: string; source: string }>): string[] {
  return files
    .filter((file) => !file.path.startsWith("adapter/") && file.path !== "itemsHandler.ts")
    .filter((file) => takesUnprojected(file.source))
    .map((file) => file.path);
}

function sourceFiles(): Array<{ path: string; source: string }> {
  return readdirSync(SOURCE_DIRECTORY, { recursive: true, encoding: "utf8" })
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => file.endsWith(".ts") && !file.includes("__tests__/"))
    .map((file) => ({ path: file, source: readFileSync(path.join(SOURCE_DIRECTORY, file), "utf8") }));
}

describe("who serializes an item without projecting it", () => {
  it("is only the adapter and the generic item routes", () => {
    const files = sourceFiles();

    expect(files.map((file) => file.path)).toContain("filesHandler.ts");
    expect(offenders(files)).toEqual([]);
  });

  it.each([
    ['import { toItemEnvelopeWithBlobs } from "./adapter/itemEnvelope.js";', ["probeHandler.ts"]],
    [
      'import {\n  toItemDetailEnvelope,\n  toItemEnvelope as envelope,\n} from "./adapter/itemEnvelope.js";',
      ["probeHandler.ts"],
    ],
    ['export * from "./adapter/itemEnvelope.js";', ["probeHandler.ts"]],
    ['import { toItemDetailEnvelope } from "./adapter/itemEnvelope.js";', ["probeHandler.ts"]],
    ['import { toItemEnvelopesOn } from "./adapter/itemEnvelope.js";', ["probeHandler.ts"]],
    ['import type { ItemEnvelope } from "./adapter/itemEnvelope.js";', []],
  ])("tells a listener that writes %j", (source, expected) => {
    expect(offenders([{ path: "probeHandler.ts", source }])).toEqual(expected);
  });
});
