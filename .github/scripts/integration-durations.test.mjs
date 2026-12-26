import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const script = fileURLToPath(new URL("./integration-durations.mjs", import.meta.url));
const stamp = "2026-12-26T14:04:37.0134299Z";
const line = (name, time) =>
  `${stamp}  \u001b[32m✓\u001b[39m packages/data/src/${name}.test.ts (2 tests | 1 skipped) ${time}ms\n`;
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "durations-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const src = join(root, "backend/packages/data/src");
  mkdirSync(join(src, "testSupport"), { recursive: true });
  mkdirSync(join(root, "backend/services"), { recursive: true });
  for (const name of [
    "a.test.ts",
    "b.test.ts",
    "c.test.ts",
    "d.test.ts",
    "ignored.unit.test.ts",
    "ignored.e2e.test.ts",
  ])
    writeFileSync(join(src, name), "");
  const target = join(src, "testSupport/integrationFileDurations.json");
  writeFileSync(
    target,
    JSON.stringify({ "packages/data/src/a.test.ts": 3, "packages/data/src/c.test.ts": 30, "removed.test.ts": 5 }),
  );
  return { root, target };
}
function run(root, input, args = []) {
  return spawnSync(process.execPath, [script, ...args], { cwd: root, input, encoding: "utf8" });
}
const shard = (n, count) => `${stamp} vitest --shard=${n}/2\n${stamp} Test Files ${count} passed (2)\n`;
test("refreshes tier files from coloured logs and accepts stdin or files", (t) => {
  const { root, target } = fixture(t);
  const logs =
    shard(1, 1) +
    line("a", 10) +
    shard(2, 1) +
    line("b", 50) +
    `${stamp}  ✓ packages/data/src/no.test.ts > single test 9ms\n` +
    `${stamp} stderr | packages/data/src/no.test.ts > a test\n` +
    `${stamp}  ❯ packages/data/src/c.test.ts (1 failed) 99ms\n` +
    `${stamp}  ↓ packages/data/src/d.test.ts (1 skipped)\n`;
  const file = join(root, "log");
  writeFileSync(file, logs);
  const result = run(root, "", [file]);
  assert.equal(result.status, 0, result.stderr);
  const actual = readFileSync(target, "utf8");
  assert.deepEqual(JSON.parse(actual), {
    "packages/data/src/a.test.ts": 10,
    "packages/data/src/b.test.ts": 50,
    "packages/data/src/c.test.ts": 30,
    "packages/data/src/d.test.ts": 30,
  });
  assert.match(result.stdout, /Longest:/);
  assert.equal(run(root, logs).status, 0);
  assert.equal(readFileSync(target, "utf8"), actual);
});
test("accepts a stopped shard with unfinished files", (t) => {
  const { root, target } = fixture(t);
  const result = run(
    root,
    shard(1, 2) +
      line("a", 10) +
      `${stamp} vitest --shard=2/2\n` +
      line("b", 50) +
      `${stamp} ✓ packages/data/src/c.test.ts > unfinished test\n`,
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /No summary for shard\(s\): 2/);
  assert.deepEqual(JSON.parse(readFileSync(target, "utf8")), {
    "packages/data/src/a.test.ts": 10,
    "packages/data/src/b.test.ts": 50,
    "packages/data/src/c.test.ts": 30,
    "packages/data/src/d.test.ts": 30,
  });
  assert.match(result.stdout, /kept: 1; median: 1/);
});
test("accepts missing shard logs and retains unmeasured durations", (t) => {
  const { root, target } = fixture(t);
  const result = run(root, shard(1, 1) + line("a", 10));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Missing shard logs: 2/);
  assert.equal(JSON.parse(readFileSync(target, "utf8"))["packages/data/src/c.test.ts"], 30);
});
test("refuses invalid logs and old durations without writing", (t) => {
  const cases = [
    { logs: "no results", message: /No passed files/ },
    {
      logs: shard(1, 1) + line("a", 0) + shard(2, 0),
      message: /Invalid measured duration for packages\/data\/src\/a.test.ts/,
    },
    { logs: shard(1, 2) + line("a", 10) + line("a", 20), message: /passed twice/ },
    { logs: `${stamp} Test Files 3 passed (3)\n` + line("a", 10), message: /Passed file count differs from summaries/ },
    {
      logs:
        shard(1, 1) + line("a", 10) + `${stamp} vitest --shard=2/2\n${stamp} Test Files 1 failed (1)\n` + line("b", 50),
      message: /Passed file count differs from summaries/,
    },
    {
      logs: `${stamp} vitest --shard=3/2\n` + line("a", 10),
      message: /Invalid shard identifier/,
    },
    { logs: `${stamp} vitest --shard=1/2\n${stamp} vitest --shard=2/3\n`, message: /Invalid shard identifier/ },
    { logs: shard(1, 1) + shard(1, 1) + line("a", 10), message: /Duplicate shard summary/ },
    { logs: shard(1, 1) + line("a", 10) + shard(2, 0), old: '{"bad":"value"}', message: /invalid duration for bad/ },
    { logs: shard(1, 1) + line("a", 10) + shard(2, 0), old: "[]", message: /expected an object/ },
    { logs: shard(1, 1) + line("outside", 10) + shard(2, 0), old: "{}", message: /No durations available for median/ },
  ];
  for (const { logs, old, message } of cases) {
    const { root, target } = fixture(t);
    if (old) writeFileSync(target, old);
    const before = readFileSync(target, "utf8");
    const result = run(root, logs);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.equal(readFileSync(target, "utf8"), before);
  }
});
