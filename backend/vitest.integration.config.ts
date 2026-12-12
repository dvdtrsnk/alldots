import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/**
 * Integration tier: runs against one real ephemeral Postgres provisioned by `globalSetup`
 * (`packages/data/src/testSupport/globalSetup.ts`). Unit and e2e test files are excluded so no
 * file runs in more than one tier. Files run in parallel workers, each on its own database cloned from the
 * migrated template (`workerDatabase.ts`).
 */

/** `ALLDOTS_TEST_WORKERS` pins the count; by default half the cores, at most 6, since Postgres needs the rest. */
function integrationWorkers(): number {
  const configured = process.env.ALLDOTS_TEST_WORKERS;
  if (configured !== undefined) {
    const workers = Number(configured);
    if (!Number.isInteger(workers) || workers < 1 || workers > 64) {
      throw new Error(`ALLDOTS_TEST_WORKERS is not a worker count between 1 and 64: ${configured}`);
    }
    return workers;
  }
  return Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2)));
}
/**
 * Measured milliseconds per integration file, keyed by its path under `backend/`. Rewrite it from a JSON report with
 * `node scripts/update-integration-durations.mjs <report.json>` when files are added or their run time shifts.
 */
const durationsFile = fileURLToPath(
  new URL("./packages/data/src/testSupport/integrationFileDurations.json", import.meta.url),
);

function readDurations(): Map<string, number> {
  const parsed: unknown = JSON.parse(readFileSync(durationsFile, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${durationsFile} is not an object of file durations`);
  }
  const durations = new Map<string, number>();
  for (const [file, value] of Object.entries(parsed)) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new Error(`${durationsFile}: ${file} has no duration in milliseconds`);
    }
    durations.set(file, value);
  }
  return durations;
}

/**
 * Splits the files across `--shard` runners by measured duration instead of by count, and runs the longest files
 * first, so no shard or worker is left with a tail of slow files. A file missing from the list counts as a median one.
 */
class DurationShardSequencer extends BaseSequencer {
  private durationOf(): (spec: TestSpecification) => number {
    const durations = readDurations();
    const sorted = [...durations.values()].sort((a, b) => a - b);
    const fallback = sorted[Math.floor(sorted.length / 2)] ?? 1;
    const root = this.ctx.config.root;
    return (spec) => durations.get(relative(root, spec.moduleId)) ?? fallback;
  }

  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard ?? { index: 1, count: 1 };
    const durationOf = this.durationOf();
    const root = this.ctx.config.root;
    const ordered = [...files].sort(
      (a, b) => durationOf(b) - durationOf(a) || relative(root, a.moduleId).localeCompare(relative(root, b.moduleId)),
    );
    const loads: number[] = Array.from({ length: count }, () => 0);
    const shards: TestSpecification[][] = Array.from({ length: count }, () => []);
    for (const spec of ordered) {
      const lightest = loads.indexOf(Math.min(...loads));
      loads[lightest] += durationOf(spec);
      shards[lightest].push(spec);
    }
    return shards[index - 1] ?? [];
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const durationOf = this.durationOf();
    return [...files].sort((a, b) => durationOf(b) - durationOf(a));
  }
}

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@alldots\/shared$/,
        replacement: fileURLToPath(new URL("./packages/shared/src/index.ts", import.meta.url)),
      },
      {
        find: /^@alldots\/queue$/,
        replacement: fileURLToPath(new URL("./packages/queue/src/index.ts", import.meta.url)),
      },
      {
        find: /^@alldots\/module-registry$/,
        replacement: fileURLToPath(new URL("./packages/module-registry/src/index.ts", import.meta.url)),
      },
      {
        find: /^@alldots\/block-model$/,
        replacement: fileURLToPath(new URL("../shared/block-model/src/index.ts", import.meta.url)),
      },
      {
        find: /^@alldots\/data$/,
        replacement: fileURLToPath(new URL("./packages/data/src/index.ts", import.meta.url)),
      },
      {
        find: /^@alldots\/realtime$/,
        replacement: fileURLToPath(new URL("./packages/realtime/src/index.ts", import.meta.url)),
      },
      {
        find: /^@alldots\/application$/,
        replacement: fileURLToPath(new URL("./packages/application/src/index.ts", import.meta.url)),
      },
      {
        find: /^@alldots\/notifications$/,
        replacement: fileURLToPath(new URL("./packages/notifications/src/index.ts", import.meta.url)),
      },
      {
        find: /^@alldots\/ai-gateway-client$/,
        replacement: fileURLToPath(new URL("./packages/ai-gateway-client/src/index.ts", import.meta.url)),
      },
      {
        find: /^@alldots\/ai-gateway$/,
        replacement: fileURLToPath(new URL("./packages/ai-gateway/src/index.ts", import.meta.url)),
      },
      {
        find: /^@alldots\/agent-runtime$/,
        replacement: fileURLToPath(new URL("./packages/agent-runtime/src/index.ts", import.meta.url)),
      },
      {
        find: /^@alldots\/credentials$/,
        replacement: fileURLToPath(new URL("./packages/credentials/src/index.ts", import.meta.url)),
      },
      {
        find: /^@alldots\/shared\/src\/logger\.js$/,
        replacement: fileURLToPath(new URL("./packages/shared/src/logger.ts", import.meta.url)),
      },
    ],
  },
  test: {
    include: ["packages/*/src/**/*.test.ts", "services/*/src/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "**/*.unit.test.ts", "**/*.e2e.test.ts"],
    globalSetup: ["./packages/data/src/testSupport/globalSetup.ts"],
    setupFiles: [
      // Gives the file its worker's database and holds the cluster lock (shared, or exclusive for role changers).
      "./packages/data/src/testSupport/workerDatabase.ts",
      // Sets ALLDOTS_TENANT_SCOPE for each test file: `warn` for the files on the shrink-only list, `strict` otherwise.
      "./packages/data/src/testSupport/tenantScopeMode.ts",
    ],
    // The value this vitest process was started with, read here before `globalSetup` runs, so that
    // `tenantScopeModeDefault.test.ts` can tell a developer override from a default that some setup step applied.
    provide: { explicitTenantScopeMode: process.env.ALLDOTS_TENANT_SCOPE ?? null },
    environment: "node",
    // Warn-level output, chiefly tenant_scope_missing, can exceed
    // a log reader's output limit and hide real failures. Preserve developer overrides.
    env: { LOG_LEVEL: process.env.LOG_LEVEL ?? "error" },
    // Embedded Postgres cold starts and the heaviest fan-out cases take 10 to 20 s locally and more on hosted runners.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: true,
    maxWorkers: integrationWorkers(),
    sequence: { sequencer: DurationShardSequencer },
  },
});
