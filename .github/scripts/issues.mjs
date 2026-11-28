#!/usr/bin/env node
import { resolve } from "node:path";
import { isEntryScript } from "./is-entry-script.mjs";
import { activeIds, createRecord, digest, identifier, loadCatalog, locateIssue, numericIndex, parseRecord, readBounded, readyIssues, serializeRecord } from "./issues/records.mjs";
import { approveIssue, completeIssue, handoverIds, mutateIssue, reopenIssue, writeExclusive } from "./issues/store.mjs";
import { archiveIssues } from "./issues/archive.mjs";
import { validateCatalog } from "./issues/validation.mjs";

const COMMANDS = ["list", "show", "handover", "ready", "validate", "create", "approve", "reopen", "complete", "archive"];
const summary = issue => ({ id: issue.metadata.id, title: issue.metadata.title, kind: issue.metadata.kind, state: issue.metadata.state, labels: issue.metadata.labels });

export async function main(args = process.argv.slice(2), root = process.cwd(), output = console.log) {
  const [command, ...rest] = args;
  if (!COMMANDS.includes(command)) throw new Error(`Usage: node .github/scripts/issues.mjs ${COMMANDS.join("|")} [arguments]`);
  if (command === "create") {
    if (rest.length < 2 || rest.length % 2 !== 0) throw new Error("create <title> <body.md> [--kind implementation|epic|harvest|checkpoint] [--parent <id>]");
    const options = {};
    for (let i = 2; i < rest.length; i += 2) {
      const key = rest[i] === "--kind" ? "kind" : rest[i] === "--parent" ? "parent" : null;
      if (!key || Object.hasOwn(options, key)) throw new Error("Unknown or duplicate create option");
      options[key] = rest[i + 1];
    }
    const issue = createRecord({ title: rest[0], body: await readBounded(resolve(root, rest[1])), ...options });
    numericIndex(new Map([...await loadCatalog(root, { archive: "all" }), [issue.metadata.id, issue]]));
    await writeExclusive(resolve(root, `issues/items/${issue.metadata.id}.md`), serializeRecord(issue));
    output(issue.metadata.id);
    return;
  }
  if (command === "archive") {
    if (rest.length) throw new Error("archive takes no arguments");
    output(JSON.stringify(await archiveIssues(root)));
    return;
  }
  if (command === "list") {
    if (rest.length > 1 || rest.length === 1 && rest[0] !== "--all") throw new Error("list [--all]");
    output(JSON.stringify([...(await loadCatalog(root, { archive: rest.length ? "all" : "none" })).values()].map(summary), null, 2));
    return;
  }
  if (command === "validate" || command === "ready") {
    if (rest.length) throw new Error(`${command} takes no arguments`);
    const catalog = await loadCatalog(root, { archive: "referenced" });
    if (command === "validate") {
      const result = validateCatalog(catalog, await activeIds(root));
      output(JSON.stringify(result, null, 2));
      if (result.errors.length) throw new Error(`Issue validation found ${result.errors.length} new or changed diagnostic(s)`);
    } else output(JSON.stringify(readyIssues(catalog, await handoverIds(root)).map(summary), null, 2));
    return;
  }
  const id = identifier(rest[0]);
  const directory = await locateIssue(root, id);
  if (directory === null) throw new Error(`Issue not found: ${id}`);
  if (command === "show") {
    if (rest.length !== 1) throw new Error("show <id>");
    const text = await readBounded(resolve(root, directory, `${id}.md`));
    output(JSON.stringify({ ...parseRecord(text), fileSha256: digest(text) }, null, 2));
    return;
  }
  if (command === "handover") {
    if (rest.length !== 1) throw new Error("handover <id>");
    for (const base of ["issues/handovers", "issues/archive/handovers"]) {
      try { output(await readBounded(resolve(root, base, `${id}.md`))); return; }
      catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
    }
    throw new Error(`No handover for ${id}`);
  }
  if (command === "complete") {
    if (rest.length < 4 || rest.length > 5) throw new Error("complete <id> <expected-file-sha256> <handover.md> <implementation-commit> [pr-number]");
    await completeIssue(root, id, rest[1], { handover: await readBounded(resolve(root, rest[2])), commit: rest[3], pullRequests: rest[4] ? [Number(rest[4])] : [] });
    output(id); return;
  }
  if (rest.length !== (command === "approve" ? 3 : 2)) throw new Error(`${command} <id> <expected-file-sha256>${command === "approve" ? " <actor>" : ""}`);
  const mutations = { approve: value => approveIssue(value, rest[2]), reopen: reopenIssue };
  await mutateIssue(root, id, rest[1], mutations[command]);
  output(id);
}

if (isEntryScript(import.meta.url)) main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
