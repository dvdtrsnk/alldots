import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  buildVersion,
  fileDigestsOf,
  freePort,
  isSchemaSource,
  labelFor,
  parseTitlePrefix,
  planDatabase,
  renamedTitle,
  selectExpired,
  slugFromTitle,
} from "./lib.mjs";

describe("slugFromTitle", () => {
  it("folds diacritics, lower-cases and joins words with dashes", () => {
    assert.equal(slugFromTitle("Lokální CI"), "lokalni-ci");
  });

  it("cuts a long title at a dash within 20 characters", () => {
    assert.equal(slugFromTitle("Lokální agentní workflow s gh-signoff pro"), "lokalni-agentni");
  });

  it("cuts a long single word at 20 characters", () => {
    assert.equal(slugFromTitle("abcdefghijklmnopqrstuvwxyz"), "abcdefghijklmnopqrst");
  });

  it("falls back to preview when nothing usable is left", () => {
    assert.equal(slugFromTitle("— ✓ —"), "preview");
  });
});

describe("title prefix", () => {
  it("renames a plain title and reads the prefix back", () => {
    const title = renamedTitle("T12", "lokalni-ci", "Dosavadní název");
    assert.equal(title, "(0.1.0-T12-lokalni-ci) Dosavadní název");
    assert.deepEqual(parseTitlePrefix(title), {
      version: "0.1.0",
      label: "T12",
      slug: "lokalni-ci",
      rest: "Dosavadní název",
    });
  });

  it("reports no prefix on a plain title, which is the first preview run", () => {
    assert.equal(parseTitlePrefix("Dosavadní název"), null);
  });

  it("does not take a bracketed word that is not a version as a prefix", () => {
    assert.equal(parseTitlePrefix("(draft) Dosavadní název"), null);
  });
});

describe("buildVersion and labelFor", () => {
  it("builds the version RoamRun lists", () => {
    assert.equal(buildVersion(labelFor(12), "lokalni-ci"), "0.1.0-T12-lokalni-ci");
  });
});

describe("freePort", () => {
  it("takes the lowest free port and skips taken ones", () => {
    assert.equal(freePort([4100, 4101, 4103], 4100, 4199), 4102);
  });

  it("throws when the range is full", () => {
    assert.throws(() => freePort([4100, 4101], 4100, 4101), /No free preview port/);
  });
});

describe("selectExpired", () => {
  const hour = 3_600_000;
  const now = Date.parse("2026-12-13T12:00:00Z");
  const lookup = {
    archivedAt: new Map([
      ["old", "2026-12-13T05:00:00Z"],
      ["recent", "2026-12-13T09:00:00Z"],
      ["exactly", "2026-12-13T06:00:00Z"],
    ]),
    live: new Set(["active"]),
  };

  it("retires a preview archived at least the threshold ago, and one whose thread is gone", () => {
    assert.deepEqual(selectExpired(["old", "recent", "exactly", "active", "gone"], lookup, now, 6 * hour), [
      { id: "old", reason: "archived" },
      { id: "exactly", reason: "archived" },
      { id: "gone", reason: "missing" },
    ]);
  });

  it("retires nothing when bb did not answer", () => {
    assert.deepEqual(selectExpired(["old", "gone"], null, now, 6 * hour), []);
  });

  it("keeps a preview whose archive time cannot be read", () => {
    const broken = { archivedAt: new Map([["odd", "not a date"]]), live: new Set() };
    assert.deepEqual(selectExpired(["odd"], broken, now, 6 * hour), []);
  });
});

describe("planDatabase", () => {
  const files = {
    "calendar/calendarModuleManifest.ts": "export default {};",
    "calendar/i18n/en.json": '{"label":"Day","seed.calendars.work.name":"Work"}',
    "db/migrations/0001_baseline.sql": "CREATE TABLE items ();",
    "journal/i18n/en.json": '{"journalWeeklyCleanup.task":"Tidy","journalWeeklyCleanup.duplicatesHeading":"Twice"}',
    "seed/i18n/en.json": '{"label":"Name"}',
    "seed/seedSystem.ts": "export {};",
  };
  const sourcesOf = (changes = {}) =>
    Object.entries({ ...files, ...changes })
      .filter(([relative, text]) => text !== null && isSchemaSource(relative))
      .map(([relative, text]) => ({ relative, content: Buffer.from(text) }));
  const made = { ...planDatabase(false, { digest: null }, sourcesOf()).digests };
  /** The digest as the manager wrote it before it kept one for each file. */
  const oldDigest = (sources) => {
    const hash = createHash("sha256");
    for (const { relative, content } of sources) {
      hash.update(relative);
      hash.update(content);
    }
    return hash.digest("hex");
  };

  const ordinary = {
    "a label of a module": { "calendar/i18n/en.json": '{"label":"Days","seed.calendars.work.name":"Work"}' },
    "a label of the seed's own catalog": { "seed/i18n/en.json": '{"label":"Title"}' },
    "a label beside the word of the Journal": {
      "journal/i18n/en.json":
        '{"journalWeeklyCleanup.task":"Tidy","journalWeeklyCleanup.duplicatesHeading":"Duplicates"}',
    },
    "the order of the keys": { "calendar/i18n/en.json": '{"seed.calendars.work.name":"Work","label":"Day"}' },
    "a file that is no source": { "calendar/calendarStore.ts": "export {};" },
    "a new catalog without a word of the seed": { "recipes/i18n/en.json": '{"label":"Recipe"}' },
  };
  for (const [name, changes] of Object.entries(ordinary)) {
    it(`keeps the database and its digest when only ${name} changed`, () => {
      const plan = planDatabase(true, made, sourcesOf(changes));
      assert.equal(plan.keep, true);
      assert.deepEqual(plan.digests, made);
    });
  }

  const seeded = {
    "a seed. key": { "calendar/i18n/en.json": '{"label":"Day","seed.calendars.work.name":"Job"}' },
    "the task of the weekly Journal cleanup": {
      "journal/i18n/en.json": '{"journalWeeklyCleanup.task":"Clean","journalWeeklyCleanup.duplicatesHeading":"Twice"}',
    },
    "a migration": { "db/migrations/0001_baseline.sql": "CREATE TABLE things ();" },
    "a seed file": { "seed/seedSystem.ts": "export const a = 1;" },
    "a manifest": { "calendar/calendarModuleManifest.ts": "export default { id: 1 };" },
    "a file that is new": { "seed/seedMore.ts": "export {};" },
    "a file that is gone": { "seed/seedSystem.ts": null },
    "two files": { "seed/seedSystem.ts": "export const a = 1;", "db/migrations/0001_baseline.sql": "SELECT 1;" },
  };
  for (const [name, changes] of Object.entries(seeded)) {
    it(`makes the database again and names exactly the files when ${name} changed`, () => {
      const plan = planDatabase(true, made, sourcesOf(changes));
      assert.equal(plan.keep, false);
      assert.notEqual(plan.digests.digest, made.digest);
      assert.equal(plan.reason, `recreating the database: changed ${Object.keys(changes).sort().join(", ")}`);
    });
  }

  it("keeps the database of an entry with only the old digest when nothing changed, and gives it the new digests", () => {
    const plan = planDatabase(true, { digest: oldDigest(sourcesOf()) }, sourcesOf());
    assert.equal(plan.keep, true);
    assert.deepEqual(plan.digests, made);
  });

  it("says that the files are not known when the old digest does not fit", () => {
    const plan = planDatabase(true, { digest: oldDigest(sourcesOf()) }, sourcesOf(seeded["a seed file"]));
    assert.equal(plan.keep, false);
    assert.match(plan.reason, /which files is not known/);
  });

  it("does not trust file digests an older manager left beside its own digest", () => {
    const other = sourcesOf(seeded["a seed file"]);
    const entry = { digest: oldDigest(other), fileDigests: made.fileDigests };
    assert.equal(planDatabase(true, entry, sourcesOf()).keep, false);
    assert.equal(planDatabase(true, entry, other).keep, true);
  });

  it("makes a database again that no finished run is recorded for, and one that is missing", () => {
    assert.match(planDatabase(true, { digest: null }, sourcesOf()).reason, /no finished run/);
    assert.equal(planDatabase(false, made, sourcesOf()).reason, "creating the database");
  });
});

describe("the catalogs of the repository", () => {
  it("count with the words the seed writes", () => {
    const src = new URL("../../backend/packages/data/src/", import.meta.url);
    const catalogs = ["calendar", "inbox", "journal", "seed", "sleep"].map((module) => `${module}/i18n/en.json`);
    assert.ok(catalogs.every(isSchemaSource));
    const sources = catalogs.map((relative) => ({ relative, content: readFileSync(new URL(relative, src)) }));
    assert.deepEqual(
      Object.keys(fileDigestsOf(sources)),
      catalogs.filter((relative) => relative !== "seed/i18n/en.json"),
    );
  });
});
