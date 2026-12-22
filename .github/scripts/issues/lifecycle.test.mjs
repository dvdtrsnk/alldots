import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRecord, digest, serializeRecord } from "./records.mjs";
import { approveIssue, completeIssue } from "./store.mjs";
import { verifyCompletion } from "./completion.mjs";
import { checkPullRequestCompletion } from "./check-pr-completion.mjs";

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

/** The history GitHub checks out for a pull request: `base` moves on and `feature` completes the issue. */
async function pullRequestFixture(t, { correctBase = false, finish = "complete" } = {}) {
  const { root, save, git } = await fixture(t);
  const issue = approveIssue(createRecord({ title: "Deliver", body }), "maintainer"); const id = issue.metadata.id; await save(issue);
  git("init", "-q", "-b", "base"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.com");
  const commit = message => { git("add", "."); git("commit", "-qm", message); return git("rev-parse", "HEAD"); };
  const openedBase = commit("Approved task");
  git("checkout", "-qb", "feature"); await writeFile(join(root, "example.txt"), "Mechanism"); const implementation = commit("Implement");
  git("checkout", "-q", "base"); await writeFile(join(root, "other.txt"), "Other work");
  const correct = async () => { issue.body = issue.body.replace("Deliver it.", "Deliver it corrected."); approveIssue(issue, "maintainer"); await save(issue); };
  if (correctBase) await correct();
  const movedBase = commit("Move the base");
  git("checkout", "-q", "feature");
  if (correctBase) git("merge", "-q", "--no-edit", "base");
  if (finish === "changeSpecification") await correct();
  if (finish !== "leaveOpen") await completeIssue(root, id, digest(serializeRecord(issue)), { handover: "Delivered the mechanism", commit: implementation });
  await writeFile(join(root, "example.txt"), "Finished mechanism"); const head = commit("Finish");
  git("checkout", "-q", "base"); git("merge", "-q", "--no-ff", "--no-edit", "feature");
  assert.equal(git("rev-list", "--parents", "-n", "1", "HEAD").split(" ").slice(1).join(" "), `${movedBase} ${head}`);
  const event = { pull_request: { body: `Repository-Issue: ${id}\n`, base: { sha: openedBase }, head: { sha: head } } };
  return { root, save, git, issue, id, openedBase, movedBase, head, event };
}

test("every implementation PR revision retains completion even when a later edit keeps approval valid", async t => {
  const { root: empty } = await fixture(t);
  assert.deepEqual(await checkPullRequestCompletion(empty, {}), { skipped: true });
  assert.deepEqual(await checkPullRequestCompletion(empty, { pull_request: { body: "Maintenance" } }), { skipped: true });
  await assert.rejects(checkPullRequestCompletion(empty, { pull_request: { body: "Repository-Issue: invalid" } }), /Invalid issue id/);
  const { root, save, issue, event } = await pullRequestFixture(t);
  assert.equal((await checkPullRequestCompletion(root, event)).completed, true);
  await save(issue); // A later fix pushed the still-valid original open metadata.
  await assert.rejects(checkPullRequestCompletion(root, event), /completion metadata/);
});

test("a checkout of depth 2 passes when the event names a base older than the merge commit's", async t => {
  const { root, id, openedBase, movedBase, event } = await pullRequestFixture(t);
  const clone = await mkdtemp(join(tmpdir(), "alldots-local-lifecycle-clone-")); t.after(() => rm(clone, { recursive: true, force: true }));
  execFileSync("git", ["clone", "-q", "--depth", "2", "--branch", "base", pathToFileURL(root).href, clone], { stdio: "pipe" });
  const present = sha => spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd: clone }).status === 0;
  assert.equal(present(movedBase), true);
  assert.equal(present(openedBase), false);
  assert.deepEqual(await checkPullRequestCompletion(clone, event), { id, completed: true });
});

test("a completion is compared with the specification corrected on the base after the PR was opened", async t => {
  const { root, git, id, openedBase, event } = await pullRequestFixture(t, { correctBase: true });
  const opened = execFileSync("git", ["show", `${openedBase}:issues/items/${id}.md`], { cwd: root, encoding: "utf8" });
  await assert.rejects(verifyCompletion(root, id, openedBase, digest(opened)), /Completion changed the approved specification/);
  assert.equal(git("status", "--porcelain"), "");
  assert.deepEqual(await checkPullRequestCompletion(root, event), { id, completed: true });
});

for (const [finish, message] of [
  ["changeSpecification", /Completion changed the approved specification/],
  ["leaveOpen", /Issue completion metadata is missing/],
]) test(`a merge commit is refused against its first parent: ${finish}`, async t => {
  const { root, event } = await pullRequestFixture(t, { finish });
  await assert.rejects(checkPullRequestCompletion(root, event), message);
});

test("only the merge commit of the event's head is checked, and a skipped PR needs none", async t => {
  const { root, git, event, movedBase, head } = await pullRequestFixture(t);
  const refused = /The checkout is not the merge commit of this pull request/;
  const pr = event.pull_request;
  await assert.rejects(checkPullRequestCompletion(root, { pull_request: { ...pr, head: { sha: movedBase } } }), refused);
  for (const [malformed, message] of [[undefined, /PR head: expected object/], [{}, /PR head SHA is required/], [{ sha: head.slice(0, 12) }, /PR head SHA is required/]])
    await assert.rejects(checkPullRequestCompletion(root, { pull_request: { ...pr, head: malformed } }), message);
  git("checkout", "-q", "--detach", head);
  await assert.rejects(checkPullRequestCompletion(root, event), refused);
  assert.deepEqual(await checkPullRequestCompletion(root, {}), { skipped: true });
  assert.deepEqual(await checkPullRequestCompletion(root, { pull_request: { ...pr, body: "Maintenance" } }), { skipped: true });
});
