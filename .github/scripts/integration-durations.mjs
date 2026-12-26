import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const backend = join(process.cwd(), "backend");
const target = join(backend, "packages/data/src/testSupport/integrationFileDurations.json");
const args = process.argv.slice(2);
const log = (args.length ? args.map((file) => readFileSync(file, "utf8")).join("\n") : readFileSync(0, "utf8")).replace(
  /\x1b\[[0-?]*[ -/]*[@-~]/g,
  "",
);
const measured = new Map();
const shards = new Set();
let summaries = 0;
let passed = 0;
let shardCount = 0;
function refuse(message) {
  console.error(message);
  process.exit(1);
}
for (const line of log.split(/\r?\n/)) {
  for (const match of line.matchAll(/--shard=(\d+)\/(\d+)/g)) {
    shards.add(`${match[1]}/${match[2]}`);
    shardCount = Number(match[2]);
  }
  const summary = line.match(/\bTest Files\s+(?:(?:\d+\s+\w+\s*\|\s*)*)(\d+) passed\b/);
  if (summary) {
    summaries++;
    passed += Number(summary[1]);
  }
  const match = line.match(
    /^\d{4}-\d\d-\d\dT\S+Z\s+✓\s+((?:packages|services)\/\S+\.test\.ts)\s+\([^\n]*\)\s+(\d+)ms\s*$/,
  );
  if (match) {
    if (measured.has(match[1])) refuse(`File passed twice: ${match[1]}`);
    measured.set(match[1], Number(match[2]));
  }
}
if (!measured.size) refuse("No passed files found");
if (shards.size && summaries === shards.size && passed !== measured.size)
  refuse(`Passed file count differs from summaries: ${measured.size} versus ${passed}`);
const old = JSON.parse(readFileSync(target, "utf8"));
const files = [];
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (
      entry.isFile() &&
      entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".unit.test.ts") &&
      !entry.name.endsWith(".e2e.test.ts")
    )
      files.push(relative(backend, path));
  }
}
for (const group of ["packages", "services"]) {
  for (const entry of readdirSync(join(backend, group), { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const src = join(backend, group, entry.name, "src");
      if (readdirSync(join(backend, group, entry.name)).includes("src")) walk(src);
    }
  }
}
files.sort();
const known = files
  .map((file) => measured.get(file) ?? old[file])
  .filter((value) => value !== undefined)
  .sort((a, b) => a - b);
const median = known[Math.floor(known.length / 2)];
let kept = 0,
  filled = 0,
  used = 0;
const result = {};
for (const file of files) {
  if (measured.has(file)) {
    result[file] = measured.get(file);
    used++;
  } else if (old[file] !== undefined) {
    result[file] = old[file];
    kept++;
  } else {
    result[file] = median;
    filled++;
  }
}
const removed = Object.keys(old).filter((file) => !Object.hasOwn(result, file)).length;
writeFileSync(target, `${JSON.stringify(result, null, 2)}\n`);
console.log(`Measured: ${used}; kept: ${kept}; median: ${filled}; removed: ${removed}`);
if (shardCount) {
  const loads = Array(shardCount).fill(0);
  for (const file of [...files].sort((a, b) => result[b] - result[a] || a.localeCompare(b))) {
    const index = loads.indexOf(Math.min(...loads));
    loads[index] += result[file];
  }
  const longest = Math.max(...loads),
    average = loads.reduce((a, b) => a + b, 0) / loads.length;
  console.log(`Longest: ${longest}ms; average: ${average.toFixed(2)}ms; ratio: ${(longest / average).toFixed(4)}`);
}
