import type { ModuleDatabaseDescriptor, ModuleManifest } from "@alldots/module-registry";
import { APP_BLOCKING_PAUSES_MODULE_ID, APP_BLOCKING_SETTINGS_MODULE_ID } from "../seed/appBlockingModuleKeys.js";

/** No overview or switcher position, so `clientVisible` resolves false; `seed/seedAppBlockingModule.ts` uses these keys and names. */
export const APP_BLOCKING_DATABASE_DESCRIPTORS = {
  settings: { key: APP_BLOCKING_SETTINGS_MODULE_ID, name: "App blocking settings" },
  pauses: { key: APP_BLOCKING_PAUSES_MODULE_ID, name: "App blocking pauses" },
} as const satisfies Record<string, ModuleDatabaseDescriptor>;

/** The shape and app-module-switch checks are choke-point hooks in `domainWriteHooks.ts`, not manifest declarations. */
export const manifest: ModuleManifest = {
  id: "appBlocking",
  version: "1.0.0",
  name: "App blocking",
  removable: false,
  systemProject: true,
  databases: [APP_BLOCKING_DATABASE_DESCRIPTORS.settings, APP_BLOCKING_DATABASE_DESCRIPTORS.pauses],
  capabilities: [],
  agentTools: [],
};
