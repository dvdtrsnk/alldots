import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRecord, digest, serializeRecord } from "./records.mjs";
import { approveIssue, completeIssue } from "./store.mjs";
import { verifyCompletion } from "./completion.mjs";

const body = "**Blocked by:** none\n\n## Context\nOne mechanism.\n\n## Task\nDeliver it.\n\n## Touches\n- example.txt\n\n## Scope\n### In scope\nThe mechanism.\n### Out of scope\nOther work.\n\n## Acceptance criteria\nThe mechanism works.\n";
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "alldots-local-lifecycle-")); t.after(() => rm(root, { recursive: true, force: true }));
  for (const path of ["items", "handovers", "migration"]) await mkdir(join(root, "issues", path), { recursive: true });
  await writeFile(join(root, "issues/migration/state.json"), JSON.stringify({ schemaVersion: 1, repository: "dvdtrsnk/alldots", authority: "repository" }));
  const save = issue => writeFile(join(root, `issues/items/${issue.metadata.id}.md`), serializeRecord(issue));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  return { root, save, git };
}

test("completion proves frozen approved bytes and handover while recording a valid original proposal", async t => {
  const { root, save, git } = await fixture(t);
  const issue = approveIssue(createRecord({ title: "Deliver", body }), "maintainer"); await save(issue);
  git("init", "-q"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.com"); git("add", "."); git("commit", "-qm", "Approved task");
  const revision = git("rev-parse", "HEAD"); const hash = digest(serializeRecord(issue));
  await assert.rejects(verifyCompletion(root, issue.metadata.id, revision, hash), /completion metadata/);
  await completeIssue(root, issue.metadata.id, hash, { handover: "Delivered and verified the mechanism.\n", commit: revision });
  assert.equal((await verifyCompletion(root, issue.metadata.id, revision, hash)).commit, revision);
  await assert.rejects(verifyCompletion(root, issue.metadata.id, revision, "a".repeat(64)), /dispatch/);
  const path = join(root, `issues/items/${issue.metadata.id}.md`);
  await writeFile(path, (await readFile(path, "utf8")) + "Changed task");
  await assert.rejects(verifyCompletion(root, issue.metadata.id, revision, hash), /approved specification/);
});

test("every implementation PR revision retains completion even when a later edit keeps approval valid", async t => {
  const { checkPullRequestCompletion } = await import("./check-pr-completion.mjs");
  const { root, save, git } = await fixture(t);
  assert.deepEqual(await checkPullRequestCompletion(root, {}), { skipped: true });
  assert.deepEqual(await checkPullRequestCompletion(root, { pull_request: { body: "Maintenance" } }), { skipped: true });
  await assert.rejects(checkPullRequestCompletion(root, { pull_request: { body: "Repository-Issue: invalid" } }));
  const issue = approveIssue(createRecord({ title: "Deliver", body }), "maintainer"); await save(issue);
  git("init", "-q"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.com"); git("add", "."); git("commit", "-qm", "Approved task");
  const sha = git("rev-parse", "HEAD"); const event = { pull_request: { body: `Repository-Issue: ${issue.metadata.id}\n`, base: { sha } } };
  await completeIssue(root, issue.metadata.id, digest(serializeRecord(issue)), { handover: "Delivered the mechanism", commit: sha });
  assert.equal((await checkPullRequestCompletion(root, event)).completed, true);
  await save(issue); // A later fix pushed the still-valid original open metadata.
  await assert.rejects(checkPullRequestCompletion(root, event), /completion metadata/);
});
