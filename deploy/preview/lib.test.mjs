import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildVersion,
  freePort,
  labelFor,
  parseTitlePrefix,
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
