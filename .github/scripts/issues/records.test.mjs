import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blockers, createRecord, diagnoseCatalog, digest, identifier, loadCatalog, parseRecord, readyIssues, serializeRecord, specDigest, validateMetadata, validateSpecification } from "./records.mjs";
import { approveIssue, handoverIds, mutateIssue, reopenIssue, writeImportedFile } from "./store.mjs";
import { archiveIssues } from "./archive.mjs";
import { main } from "../issues.mjs";

const now = "2026-10-27T12:00:00.000Z";
export const body = "**Blocked by:** none\n\n## Context\nOne existing mechanism.\n\n## Task\nImplement the operation.\n\n## Touches\n- backend/packages/data/src/example.ts\n\n## Scope\n### In scope\nThe operation.\n### Out of scope\nOther operations.\n\n## Acceptance criteria\nThe operation returns the specified result.\n";
export function issue() { return createRecord({ title: "Implement operation", body, now }); }
function approved() { return approveIssue(issue(), "maintainer", now); }
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "alldots-issues-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "issues/items"), { recursive: true });
  await mkdir(join(root, "issues/handovers"), { recursive: true });
  return root;
}

test("frontmatter roundtrip preserves Markdown bytes including CRLF, unicode and delimiter lines", () => {
  const value = issue(); value.body += "\r\n---\r\nAttachment \u010d 😀\r\n";
  assert.deepEqual(parseRecord(serializeRecord(value)), value);
});
test("frontmatter refuses malformed, duplicate, unknown and implicit-YAML fields", () => {
  const text = serializeRecord(issue());
  for (const bad of ["no header", text.replace("schemaVersion: 1", "schemaVersion: 2"), text.replace("schemaVersion: 1", "schemaVersion: 1\nschemaVersion: 1"), text.replace("schemaVersion: 1", "unknown: 1"), text.replace('state: "open"', "state: open")]) assert.throws(() => parseRecord(bad));
});
test("ids reject traversal, unsafe integers, zero and invalid UUIDs", () => {
  for (const id of ["../foo", "gh-0", "gh-9007199254740992", "gh-01", "sp-nope", null]) assert.throws(() => identifier(id));
  assert.equal(identifier("gh-2035"), "gh-2035");
  assert.equal(identifier(issue().metadata.id).slice(0, 3), "sp-");
});
test("metadata rejects missing fields, bad dates, foreign source and contradictory closure", () => {
  for (const change of [meta => delete meta.labels, meta => meta.createdAt = "yesterday", meta => meta.state = "closed", meta => meta.kind = "unknown", meta => meta.parent = meta.id, meta => meta.source = { system: "github", repository: "other/repo" }]) {
    const value = issue(); change(value.metadata); assert.throws(() => validateMetadata(value.metadata));
  }
});
test("implementation specification requires ordered unique sections and scope", () => {
  assert.doesNotThrow(() => validateSpecification(issue()));
  for (const text of [body.replace("## Task", "## Tasks"), body.replace("### Out of scope", "### Later"), body.replace("## Task", "## Context\n## Task"), body.replace("**Blocked by:** none", "Blocked later"), body.replace("## Context", "## Task").replace("## Task\nImplement", "## Context\nImplement")]) {
    const value = issue(); value.body = text; assert.throws(() => validateSpecification(value));
  }
});
test("blockers support historical numbers and local ids but reject ambiguous grammar", () => {
  const value = issue(); const local = issue().metadata.id;
  value.body = body.replace("none", `#42, ${local}`);
  assert.deepEqual(blockers(value), ["gh-42", local]);
  for (const deps of ["#42 #43", "#42, #42", "none, #42", "#0", "#42 (later)"]) {
    value.body = body.replace("none", deps); assert.throws(() => blockers(value));
  }
});
test("ready requires approval, a valid specification and open state", () => {
  const value = approved(); const catalog = new Map([[value.metadata.id, value]]);
  assert.deepEqual(readyIssues(catalog), [value]);
  for (const change of [v => v.metadata.labels = [], v => v.metadata.approval = null, v => v.metadata.labels.push("spec:proposed"), v => v.metadata.state = "closed", v => v.metadata.kind = "epic", v => v.body = "bad"]) {
    const changed = structuredClone(value); change(changed);
    assert.deepEqual(readyIssues(new Map([[changed.metadata.id, changed]])), []);
  }
});
test("title, parent and body changes invalidate approval; unrelated runtime label does not", () => {
  const value = approved(); const original = specDigest(value);
  for (const change of [v => v.body += "Changed scope", v => v.metadata.title += " changed", v => v.metadata.parent = issue().metadata.id]) {
    const changed = structuredClone(value); change(changed);
    assert.notEqual(specDigest(changed), original);
    assert.ok(diagnoseCatalog(new Map([[changed.metadata.id, changed]])).some(item => item.message === "Approval is stale"));
    assert.deepEqual(readyIssues(new Map([[changed.metadata.id, changed]])), []);
  }
  value.metadata.labels.push("custom:label"); assert.equal(specDigest(value), original);
});
test("missing, cancelled and completed-without-handover dependencies fail closed", () => {
  const parent = approved(); const child = issue();
  child.body = body.replace("none", parent.metadata.id); approveIssue(child, "maintainer", now);
  const catalog = new Map([[parent.metadata.id, parent], [child.metadata.id, child]]);
  assert.ok(!readyIssues(catalog).includes(child));
  catalog.delete(parent.metadata.id); assert.deepEqual(readyIssues(catalog), []);
  catalog.set(parent.metadata.id, parent); parent.metadata.state = "closed"; parent.metadata.stateReason = "not_planned";
  assert.deepEqual(readyIssues(catalog, new Set([parent.metadata.id])), []);
  parent.metadata.stateReason = "completed";
  assert.deepEqual(readyIssues(catalog), []);
  assert.deepEqual(readyIssues(catalog, new Set([parent.metadata.id])), [child]);
});
test("dependency cycles, epic blockers, missing parents and hierarchy cycles are diagnosed", () => {
  const first = issue(); const second = issue();
  first.body = body.replace("none", second.metadata.id); second.body = body.replace("none", first.metadata.id);
  const catalog = new Map([[first.metadata.id, first], [second.metadata.id, second]]);
  assert.ok(diagnoseCatalog(catalog).some(item => item.message === "Dependency cycle"));
  first.metadata.kind = "epic"; second.metadata.parent = first.metadata.id; first.metadata.parent = second.metadata.id;
  const messages = diagnoseCatalog(catalog).map(item => item.message);
  assert.ok(messages.some(message => message.startsWith("Epic cannot")));
  assert.ok(messages.includes("Parent cycle"));
  assert.ok(messages.some(message => message.startsWith("Parent is not epic")));
  catalog.delete(first.metadata.id);
  assert.ok(diagnoseCatalog(catalog).some(item => item.message.startsWith("Missing parent")));
});
test("approval refuses closed, malformed or non-implementation work", () => {
  const value = approveIssue(issue(), "maintainer", now);
  assert.ok(value.metadata.labels.includes("spec:approved"));
  assert.equal(value.metadata.approval.specSha256, specDigest(value));
  for (const change of [v => v.metadata.state = "closed", v => v.metadata.kind = "epic", v => v.body = "invalid"]) {
    const bad = issue(); change(bad); assert.throws(() => approveIssue(bad, "maintainer", now));
  }
  assert.throws(() => approveIssue(issue(), "", now));
});
test("reopening restores an open issue without resolution and refuses an open one", () => {
  const value = approved(); const hash = specDigest(value);
  assert.throws(() => reopenIssue(value));
  value.metadata.state = "closed"; value.metadata.stateReason = "completed"; value.metadata.closedAt = now;
  reopenIssue(value, now);
  assert.equal(value.metadata.state, "open"); assert.equal(value.metadata.closedAt, null); assert.equal(value.metadata.resolution, null);
  assert.equal(specDigest(value), hash);
});
test("filesystem catalog detects id mismatch, unexpected entries and symlinks", async t => {
  const root = await fixture(t); const value = issue();
  const path = join(root, `issues/items/${value.metadata.id}.md`);
  await writeFile(path, serializeRecord(value));
  assert.equal((await loadCatalog(root)).size, 1);
  await writeFile(join(root, "issues/items/gh-1.md"), serializeRecord(value));
  await assert.rejects(loadCatalog(root), /mismatch/);
  await rm(join(root, "issues/items/gh-1.md"));
  await symlink(path, join(root, "issues/items/gh-1.md"));
  await assert.rejects(loadCatalog(root), /Unexpected/);
});
test("concurrent CLI writers cannot overwrite one another and stale writes leave file unchanged", { timeout: 5000 }, async t => {
  const root = await fixture(t); const value = issue(); const text = serializeRecord(value);
  const path = join(root, `issues/items/${value.metadata.id}.md`); await writeFile(path, text);
  let entered; const started = new Promise(resolve => { entered = resolve; });
  let release; const gate = new Promise(resolve => { release = resolve; });
  const writer = mutateIssue(root, value.metadata.id, digest(text), async current => { entered(); await gate; return approveIssue(current, "maintainer", now); });
  await started;
  await assert.rejects(mutateIssue(root, value.metadata.id, digest(text), current => current), { code: "EEXIST" });
  release(); await writer;
  const approvedText = await readFile(path, "utf8");
  await assert.rejects(mutateIssue(root, value.metadata.id, digest(text), current => current), /changed/);
  assert.equal(await readFile(path, "utf8"), approvedText);
});
test("failed mutation releases reservation without changing content", async t => {
  const root = await fixture(t); const value = issue(); const text = serializeRecord(value);
  const path = join(root, `issues/items/${value.metadata.id}.md`); await writeFile(path, text);
  await assert.rejects(mutateIssue(root, value.metadata.id, digest(text), () => { throw new Error("refused"); }), /refused/);
  assert.equal(await readFile(path, "utf8"), text);
  await mutateIssue(root, value.metadata.id, digest(text), current => approveIssue(current, "maintainer", now));
  assert.ok(parseRecord(await readFile(path, "utf8")).metadata.labels.includes("spec:approved"));
});
test("import replay accepts identical files but refuses local edits", async t => {
  const root = await fixture(t); const path = join(root, "issues/history/gh-1/comments/1.md");
  await writeImportedFile(path, "original"); await writeImportedFile(path, "original");
  await writeFile(path, "local edit"); await assert.rejects(writeImportedFile(path, "original"), /conflicts/);
  assert.equal(await readFile(path, "utf8"), "local edit");
});
test("CLI create/show/list/approve/ready use the production store without network", async t => {
  const root = await fixture(t); await writeFile(join(root, "body.md"), body);
  const logs = []; const out = value => logs.push(value);
  await main(["create", "Implement operation", "body.md"], root, out);
  const id = logs.at(-1); assert.ok(id.startsWith("sp-"));
  await main(["show", id], root, out); const shown = JSON.parse(logs.at(-1));
  assert.equal(shown.body, body);
  await main(["approve", id, shown.fileSha256, "maintainer"], root, out);
  await main(["ready"], root, out); assert.equal(JSON.parse(logs.at(-1))[0].id, id);
  await main(["validate"], root, out); assert.equal(JSON.parse(logs.at(-1)).count, 1);
  await main(["list"], root, out); assert.equal(JSON.parse(logs.at(-1)).length, 1);
  await assert.rejects(main(["show", "gh-1"], root, out), /not found/);
  await assert.rejects(main(["list", "unexpected"], root, out));
});

test("CLI creates epics with parent relationships and rejects invalid options", async t => {
  const root = await fixture(t); await writeFile(join(root, "epic.md"), "## Context\nApproved behavior\n");
  const logs = []; const output = value => logs.push(value);
  await main(["create", "Batch — epic", "epic.md", "--kind", "epic"], root, output);
  const epicId = logs.at(-1);
  await writeFile(join(root, "child.md"), body);
  await main(["create", "Child", "child.md", "--parent", epicId], root, output);
  const catalog = await loadCatalog(root);
  assert.equal(catalog.get(epicId).metadata.kind, "epic");
  assert.equal(catalog.get(logs.at(-1)).metadata.parent, epicId);
  assert.deepEqual(readyIssues(catalog), []);
  for (const args of [["--kind", "unknown"], ["--unknown", "x"], ["--kind", "epic", "--kind", "epic"], ["--parent", "../bad"]])
    await assert.rejects(main(["create", "Invalid", "epic.md", ...args], root, output));
  assert.equal((await loadCatalog(root)).size, 2);
});

test("validate checks active issues only and resolves blockers and parents from the archive", async t => {
  const root = await fixture(t);
  const parent = issue(); parent.metadata.kind = "epic"; parent.body = "Container";
  const blocker = issue(); blocker.metadata.state = "closed"; blocker.metadata.stateReason = "completed"; blocker.metadata.closedAt = now;
  const child = issue(); child.metadata.parent = parent.metadata.id; child.body = body.replace("none", blocker.metadata.id);
  const stale = issue(); stale.metadata.state = "closed"; stale.metadata.stateReason = "completed"; stale.metadata.closedAt = now; stale.body = "an invalid archived specification";
  for (const value of [parent, blocker, child, stale]) await writeFile(join(root, `issues/items/${value.metadata.id}.md`), serializeRecord(value));
  await writeFile(join(root, `issues/handovers/${blocker.metadata.id}.md`), "Delivered\n");
  await writeFile(join(root, `issues/handovers/${stale.metadata.id}.md`), "Delivered\n");
  const logs = []; const out = value => logs.push(value);
  assert.deepEqual(await main(["archive"], root, out), undefined);
  assert.deepEqual(JSON.parse(logs.at(-1)), { archived: 2, restored: 0 });
  assert.deepEqual([...await loadCatalog(root)].map(([id]) => id).sort(), [parent.metadata.id, child.metadata.id].sort());
  assert.equal((await loadCatalog(root, { archive: "all" })).size, 4);
  assert.deepEqual([...await loadCatalog(root, { archive: "referenced" })].map(([id]) => id).sort(), [parent.metadata.id, blocker.metadata.id, child.metadata.id].sort());
  await main(["validate"], root, out); assert.deepEqual(JSON.parse(logs.at(-1)), { count: 2, errors: [] });
  await main(["show", blocker.metadata.id], root, out); assert.equal(JSON.parse(logs.at(-1)).metadata.state, "closed");
  await main(["handover", blocker.metadata.id], root, out); assert.equal(logs.at(-1), "Delivered\n");
  await readFile(join(root, `issues/archive/handovers/${blocker.metadata.id}.md`), "utf8");
  await main(["list"], root, out); assert.equal(JSON.parse(logs.at(-1)).length, 2);
  await main(["list", "--all"], root, out); assert.equal(JSON.parse(logs.at(-1)).length, 4);
  await main(["ready"], root, out); assert.deepEqual(JSON.parse(logs.at(-1)), []);
  await rm(join(root, `issues/archive/items/${blocker.metadata.id}.md`));
  await assert.rejects(main(["validate"], root, out), /1 new or changed diagnostic/);
});

test("archive restores a reopened issue with its handover and leaves open issues in place", async t => {
  const root = await fixture(t); const value = issue();
  value.metadata.state = "closed"; value.metadata.stateReason = "completed"; value.metadata.closedAt = now;
  await writeFile(join(root, `issues/items/${value.metadata.id}.md`), serializeRecord(value));
  await writeFile(join(root, `issues/handovers/${value.metadata.id}.md`), "Delivered\n");
  assert.deepEqual(await archiveIssues(root), { archived: 1, restored: 0 });
  assert.deepEqual(await archiveIssues(root), { archived: 0, restored: 0 });
  const path = join(root, `issues/archive/items/${value.metadata.id}.md`);
  await mutateIssue(root, value.metadata.id, digest(await readFile(path, "utf8")), reopenIssue);
  assert.deepEqual(await archiveIssues(root), { archived: 0, restored: 1 });
  assert.equal((await loadCatalog(root)).get(value.metadata.id).metadata.state, "open");
  assert.deepEqual(await handoverIds(root), new Set([value.metadata.id]));
  await readFile(join(root, `issues/handovers/${value.metadata.id}.md`), "utf8");
});

test("checked-in JSON schema covers exactly the serialized metadata fields", async () => {
  const schema = JSON.parse(await readFile(new URL("../../../issues/schema.json", import.meta.url), "utf8"));
  assert.deepEqual(new Set(schema.required), new Set(Object.keys(issue().metadata)));
  assert.deepEqual(new Set(Object.keys(schema.properties)), new Set(schema.required));
  assert.equal(schema.additionalProperties, false);
});

test("handover discovery rejects empty and unexpected files and reads valid local context", async t => {
  const root = await fixture(t);
  assert.equal((await handoverIds(root)).size, 0);
  const path = join(root, "issues/handovers/gh-1.md");
  await writeFile(path, ""); await assert.rejects(handoverIds(root), /Empty handover/);
  await writeFile(path, "# Handover\nDelivered context\n");
  assert.deepEqual(await handoverIds(root), new Set(["gh-1"]));
  await writeFile(join(root, "issues/handovers/unexpected.txt"), "x");
  await assert.rejects(handoverIds(root), /Unexpected/);
});
