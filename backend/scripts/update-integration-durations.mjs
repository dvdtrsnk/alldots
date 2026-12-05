// Rewrites packages/data/src/testSupport/integrationFileDurations.json from a vitest JSON report of the integration
// tier: `npx vitest run --config vitest.integration.config.ts --reporter=json --outputFile=<report.json>`.
import { readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

const reportPath = process.argv[2];
if (!reportPath) {
  console.error("usage: node backend/scripts/update-integration-durations.mjs <vitest-json-report>");
  process.exit(2);
}
const backendRoot = fileURLToPath(new URL("..", import.meta.url));
const target = fileURLToPath(
  new URL("../packages/data/src/testSupport/integrationFileDurations.json", import.meta.url),
);
const report = JSON.parse(readFileSync(reportPath, "utf8"));
if (!Array.isArray(report.testResults)) throw new Error(`${reportPath} is not a vitest JSON report`);
const durations = Object.fromEntries(
  report.testResults
    .map((file) => [relative(backendRoot, file.name), Math.round(file.endTime - file.startTime)])
    .filter(([name, ms]) => name.endsWith(".test.ts") && Number.isFinite(ms) && ms >= 0)
    .sort(([a], [b]) => a.localeCompare(b)),
);
writeFileSync(target, `${JSON.stringify(durations, null, 2)}\n`);
console.log(`${Object.keys(durations).length} file durations written to ${relative(backendRoot, target)}`);
