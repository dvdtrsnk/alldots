import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMarkers, readMarkers, releaseContexts, renderDoc, renderReleaseList, renderTable } from "./required-checks.mjs";

const CI = ["jobs:", "  # required-check unit develop,main - unit tier", "  unit:", "    runs-on: x", "  # required-check promotion-source main", "  promotion-source:", "    runs-on: x"].join("\n");

test("markers are read with branches and an optional description", () => {
  assert.deepEqual(parseMarkers("ci.yml", CI), [
    { context: "unit", file: "ci.yml", branches: ["develop", "main"], description: "unit tier", isJob: true },
    { context: "promotion-source", file: "ci.yml", branches: ["main"], description: "", isJob: true },
  ]);
});

test("a check name published by a job is accepted through GH_CHECK_NAME", () => {
  const text = "jobs:\n  review:\n    env:\n      GH_CHECK_NAME: code-review\n  # required-check code-review develop";
  assert.equal(parseMarkers("code-review.yml", text)[0].isJob, false);
});

for (const [name, text, error] of [
  ["a context that is no job", "jobs:\n  # required-check ghost develop\n  unit:", /neither a job id nor a GH_CHECK_NAME/],
  ["an unknown branch", "jobs:\n  # required-check unit staging\n  unit:", /develop or main/],
  ["a repeated branch", "jobs:\n  # required-check unit main,main\n  unit:", /repeats a branch/],
  ["a context declared twice", "jobs:\n  # required-check unit main\n  # required-check unit develop\n  unit:", /declared twice/],
  ["a malformed marker", "jobs:\n  # required-check unit\n  unit:", /malformed/],
]) {
  test(`${name} is refused`, () => assert.throws(() => parseMarkers("ci.yml", text), error));
}

test("a context declared in two workflows is refused, and no markers at all is refused", () => {
  const files = { ".github/workflows/ci.yml": CI, ".github/workflows/code-review.yml": CI };
  assert.throws(() => readMarkers((path) => files[path]), /declared twice|two workflows/);
  assert.throws(() => readMarkers(() => "jobs:\n  unit:"), /no required-check markers/);
});

test("only ci.yml jobs required on main reach the release list", () => {
  const markers = [
    ...parseMarkers(".github/workflows/ci.yml", CI),
    ...parseMarkers(".github/workflows/code-review.yml", "jobs:\n  review:\n  # required-check review develop,main"),
  ];
  assert.deepEqual(releaseContexts(markers), ["unit", "promotion-source"]);
  assert.match(renderReleaseList(markers), /"unit",\n {2}"promotion-source",\n\] as const;/);
});

test("the table replaces only the span between the document markers", () => {
  const markers = parseMarkers(".github/workflows/ci.yml", CI);
  const doc = renderDoc("before\n<!-- required-checks:start -->\nold\n<!-- required-checks:end -->\nafter", markers);
  assert.equal(doc, `before\n<!-- required-checks:start -->\n${renderTable(markers)}\n<!-- required-checks:end -->\nafter`);
  assert.throws(() => renderDoc("no markers", markers), /needs/);
});

test("the repository's generated files are current", async () => {
  const { spawnSync } = await import("node:child_process");
  const result = spawnSync(process.execPath, [new URL("./required-checks.mjs", import.meta.url).pathname], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});
