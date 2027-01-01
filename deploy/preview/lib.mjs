/**
 * Pure helpers of the preview manager (`preview.mjs`): naming a thread, choosing a port, deciding whether a database
 * is kept and which previews to retire. Nothing here touches the file system, the network or `bb`, so `lib.test.mjs`
 * covers every branch without a Mini.
 */
import { createHash } from "node:crypto";

/** The version every preview build carries before its `-T12-slug` suffix; the app's marketing version. */
export const BASE_VERSION = "0.1.0";

const SLUG_MAX_LENGTH = 20;
const TITLE_PREFIX = /^\((\d+\.\d+\.\d+)-(T\d+)-([a-z0-9-]+)\)\s+/;

/**
 * The title a preview adds to a thread: `(0.1.0-T12-lokalni-ci) Original title`. `null` when the title carries none,
 * which is how the first preview run of a thread recognises itself.
 */
export function parseTitlePrefix(title) {
  const match = TITLE_PREFIX.exec(title);
  if (!match) return null;
  return { version: match[1], label: match[2], slug: match[3], rest: title.slice(match[0].length) };
}

/**
 * A short ASCII slug of a thread title for a build version: diacritics folded, lower case, runs of anything else
 * collapsed to one dash, cut to at most 20 characters at a dash where it can be.
 */
export function slugFromTitle(title) {
  const folded = title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (folded.length === 0) return "preview";
  if (folded.length <= SLUG_MAX_LENGTH) return folded;
  const cut = folded.slice(0, SLUG_MAX_LENGTH);
  const lastDash = cut.lastIndexOf("-");
  const trimmed = lastDash >= 8 ? cut.slice(0, lastDash) : cut;
  return trimmed.replace(/-+$/g, "");
}

/** The build version RoamRun lists, for example `0.1.0-T12-lokalni-ci`. */
export function buildVersion(label, slug) {
  return `${BASE_VERSION}-${label}-${slug}`;
}

/** The thread title after the first preview run: the version in parentheses, then the earlier title. */
export function renamedTitle(label, slug, title) {
  return `(${buildVersion(label, slug)}) ${title}`;
}

/** The label of the next thread, `T` and a counter that is never reused, even after a preview is retired. */
export function labelFor(counter) {
  return `T${counter}`;
}

/** The lowest port in `[min, max]` that is not in `used`; throws when the range is full. */
export function freePort(used, min, max) {
  const taken = new Set(used);
  for (let port = min; port <= max; port += 1) {
    if (!taken.has(port)) return port;
  }
  throw new Error(`No free preview port between ${min} and ${max}`);
}

/**
 * The previews to retire: those whose thread was archived at least `thresholdMs` ago and those whose thread no longer
 * exists. `lookup` is what `bb` answered: `archivedAt` by thread id for the archived threads, `live` for the ids it
 * knows as not archived. A thread in neither set is gone. A `null` lookup (bb did not answer) retires nothing.
 */
export function selectExpired(threadIds, lookup, now, thresholdMs) {
  if (lookup === null) return [];
  const expired = [];
  for (const id of threadIds) {
    const archivedAt = lookup.archivedAt.get(id);
    if (archivedAt !== undefined) {
      const archivedMs = Date.parse(archivedAt);
      if (Number.isFinite(archivedMs) && now - archivedMs >= thresholdMs) expired.push({ id, reason: "archived" });
      continue;
    }
    if (!lookup.live.has(id)) expired.push({ id, reason: "missing" });
  }
  return expired;
}

/**
 * Whether a file of `backend/packages/data/src` (`relative` to it, with `/`) is compared to tell whether a database
 * still fits: the baseline migrations, the seed, the module manifests and the translation catalogs.
 */
export function isSchemaSource(relative) {
  if (relative.startsWith("db/migrations/")) return true;
  if (relative.startsWith("seed/")) return relative.endsWith(".ts") || relative.endsWith(".json");
  return relative.endsWith("Manifest.ts") || isCatalog(relative);
}

function isCatalog(relative) {
  return relative.includes("/i18n/") && relative.endsWith(".json");
}

/**
 * Whether the seed writes the word of this catalog key into the database: the names under `seed.` (`seedCalendars.ts`,
 * `seedSleepModule.ts`, `inbox/defaultInboxTypes.ts`) and the task of the weekly Journal cleanup
 * (`journal/journalWeeklyCleanupAction.ts`). The seed writes no other word of a catalog.
 */
function isSeededKey(key) {
  return key.startsWith("seed.") || key === "journalWeeklyCleanup.task";
}

/** The part of a source a database is made from; `null` for a catalog without a word of the seed. */
function seededContent({ relative, content }) {
  if (!isCatalog(relative)) return content;
  const words = Object.entries(JSON.parse(content.toString()))
    .filter(([key]) => isSeededKey(key))
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return words.length === 0 ? null : JSON.stringify(words);
}

const sha256 = (content) => createHash("sha256").update(content).digest("hex");

/** The digest of each source that counts, by its path. `sources` are `{ relative, content }` of `isSchemaSource` files. */
export function fileDigestsOf(sources) {
  const digests = {};
  for (const source of sources) {
    const content = seededContent(source);
    if (content !== null) digests[source.relative] = sha256(content);
  }
  return digests;
}

/** One digest over the digests of the files, whatever their order. */
function digestOf(fileDigests) {
  return sha256(JSON.stringify(Object.entries(fileDigests).sort(([a], [b]) => (a < b ? -1 : 1))));
}

/** The digest of a registry entry without file digests: every source in full, in the order the directories are walked. */
function wholeFilesDigest(sources) {
  const hash = createHash("sha256");
  for (const { relative, content } of sources) hash.update(relative).update(content);
  return hash.digest("hex");
}

/**
 * What `up` does with the database of `entry`, whose current sources are `sources`. A seeded database is never brought
 * up to date, so one made from other sources is made again.
 *
 * | database | entry                                              | keep | reason                       |
 * | -------- | -------------------------------------------------- | ---- | ---------------------------- |
 * | missing  | any                                                | no   | there is none                |
 * | exists   | no digest                                          | no   | no finished run made it      |
 * | exists   | file digests, all equal                            | yes  |                              |
 * | exists   | file digests, some differ                          | no   | names the files that differ  |
 * | exists   | digest without its files, equal to the whole files | yes  |                              |
 * | exists   | digest without its files, not equal                | no   | the files are not known      |
 *
 * File digests belong to `digest` only when they add up to it: a manager that does not know them replaces `digest` and
 * leaves them behind. `digests` are the fields the entry holds once its database fits `sources`.
 */
export function planDatabase(exists, entry, sources) {
  const fileDigests = fileDigestsOf(sources);
  const digests = { digest: digestOf(fileDigests), fileDigests };
  const recreate = (reason) => ({ keep: false, reason, digests });
  const kept = { keep: true, reason: null, digests };

  if (!exists) return recreate("creating the database");
  if (!entry.digest) return recreate("recreating the database: no finished run is recorded for it");
  if (entry.fileDigests && digestOf(entry.fileDigests) === entry.digest) {
    const changed = changedFiles(entry.fileDigests, fileDigests);
    return changed.length === 0 ? kept : recreate(`recreating the database: changed ${changed.join(", ")}`);
  }
  if (entry.digest === wholeFilesDigest(sources)) return kept;
  return recreate("recreating the database: its sources changed, and which files is not known");
}

/** The paths whose digest differs, those only one side has among them. */
function changedFiles(before, after) {
  const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...paths].filter((file) => before[file] !== after[file]).sort();
}
