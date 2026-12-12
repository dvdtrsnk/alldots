import { mkdir, readdir, rename } from "node:fs/promises";
import { resolve } from "node:path";
import { ACTIVE_DIRECTORY, ARCHIVE_DIRECTORY, loadCatalog } from "./records.mjs";

/** Per-issue companions that move with the issue file: `<id>.md` or `<id>-*.md` files, or an `<id>` directory. */
const COMPANIONS = [
  { active: "issues/handovers", archived: "issues/archive/handovers" },
  { active: "issues/decisions", archived: "issues/archive/decisions" },
  { active: "issues/history", archived: "issues/archive/history" },
];

const belongsTo = (name, id) => name === id || name === `${id}.md` || name.startsWith(`${id}-`);

async function entries(directory) {
  try { return (await readdir(directory)).filter(name => name !== ".gitkeep"); }
  catch (error) { if (error instanceof Error && "code" in error && error.code === "ENOENT") return []; throw error; }
}

async function move(root, from, to, names) {
  if (!names.length) return;
  await mkdir(resolve(root, to), { recursive: true });
  for (const name of names) await rename(resolve(root, from, name), resolve(root, to, name));
}

/**
 * Puts every issue where its state says: closed issues and their handovers, decisions and history go
 * to `issues/archive/`, open issues (a reopened one included) come back. Returns the moved counts.
 */
export async function archiveIssues(root) {
  const active = await loadCatalog(root);
  const archived = new Map(); const all = await loadCatalog(root, { archive: "all" });
  for (const [id, issue] of all) if (!active.has(id)) archived.set(id, issue);
  const toArchive = [...active].filter(([, issue]) => issue.metadata.state === "closed").map(([id]) => id);
  const toRestore = [...archived].filter(([, issue]) => issue.metadata.state === "open").map(([id]) => id);
  await move(root, ACTIVE_DIRECTORY, ARCHIVE_DIRECTORY, toArchive.map(id => `${id}.md`));
  await move(root, ARCHIVE_DIRECTORY, ACTIVE_DIRECTORY, toRestore.map(id => `${id}.md`));
  for (const { active: from, archived: to } of COMPANIONS) {
    for (const [source, target, ids] of [[from, to, toArchive], [to, from, toRestore]]) {
      const names = await entries(resolve(root, source));
      await move(root, source, target, names.filter(name => ids.some(id => belongsTo(name, id))));
    }
  }
  return { archived: toArchive.length, restored: toRestore.length };
}
