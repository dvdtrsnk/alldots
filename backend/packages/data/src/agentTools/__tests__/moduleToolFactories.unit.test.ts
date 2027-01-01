import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import type { CarriedRun } from "../../transcription/transcriptAgentTools.js";
import { moduleAgentTools } from "../moduleToolFactories.js";

const tool = { name: "probe", argumentSchemaExport: "probeArgsSchema", approval: "none" as const };
const answer = () => () => Promise.resolve({ result: "", error: false });

/**
 * Never called: the build of the package checks that these do not compile. Each `@ts-expect-error` fails the build once
 * its line is accepted.
 */
export function refusedDeclarations(): void {
  const carried = (_pool: Pool, _carried?: CarriedRun) => answer();
  const limited = (_pool: Pool, _options: { maxFileSizeBytes?: number } = {}) => answer();

  // @ts-expect-error a factory whose second parameter is a carried run
  moduleAgentTools({ carried }, [{ ...tool, handlerExport: "carried" }]);
  // @ts-expect-error a factory whose second parameter is a set of options
  moduleAgentTools({ limited }, [{ ...tool, handlerExport: "limited" }]);
  // @ts-expect-error a handler that is none of the given factories
  moduleAgentTools({ answer }, [{ ...tool, handlerExport: "other" }]);
}

describe("moduleAgentTools", () => {
  it("gives the manifest its descriptors", () => {
    const tools = [{ ...tool, handlerExport: "answer" as const }];

    expect(moduleAgentTools({ answer }, tools)).toEqual(tools);
  });
});
