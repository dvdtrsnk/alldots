/**
 * Pure helpers of the preview manager (`preview.mjs`): naming a thread, choosing a port and deciding which
 * previews to retire. Nothing here touches the file system, the network or `bb`, so `lib.test.mjs` covers every
 * branch without a Mini.
 */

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
