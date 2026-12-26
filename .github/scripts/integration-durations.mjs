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
const shards = new Map();
const unsharded = { summary: undefined };
let current = unsharded;
let shardCount = 0;
function refuse(message) {
  console.error(message);
  process.exit(1);
}
for (const line of log.split(/\r?\n/)) {
  for (const match of line.matchAll(/--shard=(\d+)\/(\d+)/g)) {
    const index = Number(match[1]);
    const count = Number(match[2]);
    if ((shardCount && shardCount !== count) || index < 1 || index > count) refuse("Invalid shard identifier");
    shardCount = count;
    if (!shards.has(index)) shards.set(index, { summary: undefined });
    current = shards.get(index);
  }
  const summary = line.match(/\bTest Files\s+(.+)/);
  if (summary) {
    if (current) {
      if (current.summary !== undefined) refuse("Duplicate shard summary");
      current.summary = Number(summary[1].match(/\b(\d+) passed\b/)?.[1] ?? 0);
    }
  }
  const match = line.match(
    /^\d{4}-\d\d-\d\dT\S+Z\s+✓\s+((?:packages|services)\/\S+\.test\.ts)\s+\([^\n]*\)\s+(\d+)ms\s*$/,
  );
  if (match) {
    if (measured.has(match[1])) refuse(`File passed twice: ${match[1]}`);
    if (Number(match[2]) <= 0) refuse(`Invalid measured duration for ${match[1]}`);
    measured.set(match[1], Number(match[2]));
  }
}
if (!measured.size) refuse("No passed files found");
const missingShards = Array.from({ length: shardCount }, (_, index) => index + 1).filter((index) => !shards.has(index));
if (missingShards.length) console.warn(`Missing shard logs: ${missingShards.join(", ")}`);
if (!shards.size) shards.set(1, unsharded);
const missingSummaries = [...shards].filter(([, shard]) => shard.summary === undefined).map(([index]) => index);
if (missingSummaries.length) {
  console.warn(`No summary for shard(s): ${missingSummaries.join(", ")}; passed file count was not checked`);
} else if (shards.size) {
  const total = [...shards.values()].reduce((sum, shard) => sum + shard.summary, 0);
  if (total !== measured.size) refuse(`Passed file count differs from summaries: ${measured.size} versus ${total}`);
}
const old = JSON.parse(readFileSync(target, "utf8"));
if (typeof old !== "object" || old === null || Array.isArray(old)) refuse(`${target}: expected an object`);
for (const [file, value] of Object.entries(old)) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    refuse(`${target}: invalid duration for ${file}`);
}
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
if (median === undefined) refuse("No durations available for median");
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
