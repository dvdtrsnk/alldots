import { BOOKS_MODULE_ID, MOVIES_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { TRANSCRIPTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";

/**
 * The parts of Alldots a person switches on or off, in the order Settings lists them. `databaseModuleIds` are the
 * `databases.owner_module_id` values of the databases the app module owns. An app module is not a module-registry
 * manifest: the `library` manifest declares both Books and Movies, and the `systemDatabases` manifest declares the
 * Transcripts database next to the core ones.
 */
export const APP_MODULES = [
  { key: "books", databaseModuleIds: [BOOKS_MODULE_ID] },
  { key: "movies", databaseModuleIds: [MOVIES_MODULE_ID] },
  { key: "recipes", databaseModuleIds: [RECIPES_MODULE_ID] },
  { key: "transcripts", databaseModuleIds: [TRANSCRIPTS_MODULE_ID] },
] as const satisfies readonly { key: string; databaseModuleIds: readonly string[] }[];

export type AppModuleKey = (typeof APP_MODULES)[number]["key"];

export function isAppModuleKey(value: string): value is AppModuleKey {
  return APP_MODULES.some((appModule) => appModule.key === value);
}
