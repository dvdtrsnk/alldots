import type { Pool } from "pg";
import type { ModuleAgentToolDescriptor } from "@alldots/module-registry";
import type { HeartbeatRuleKindRegistry } from "../scheduler/rule.js";

/**
 * How the composer of the module tools calls a manifest's factory. `args` is `never` so that a tool may declare the
 * shape its argument schema parses.
 */
type ComposedFactory<Result> = (
  pool: Pool,
  ruleKinds: HeartbeatRuleKindRegistry,
) => (runId: string, args: never) => Promise<Result>;

interface ToolAnswer {
  result: string;
  error: boolean;
}

/**
 * The `agentTools` of a manifest. The registry resolves a factory by its export name and gives it out untyped, so this
 * is where each one is compared with the way it is called: `handlerExport` and `snapshotExport` can only name a given
 * factory, and a factory that takes another second argument does not compile.
 */
export function moduleAgentTools<Factories extends Record<string, ComposedFactory<unknown>>>(
  _factories: Factories,
  tools: Array<
    Omit<ModuleAgentToolDescriptor, "handlerExport" | "snapshotExport"> & {
      handlerExport: {
        [Name in keyof Factories]: Factories[Name] extends ComposedFactory<ToolAnswer> ? Name : never;
      }[keyof Factories] &
        string;
      snapshotExport?: keyof Factories & string;
    }
  >,
): ModuleAgentToolDescriptor[] {
  return tools;
}
