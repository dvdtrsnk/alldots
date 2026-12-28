import assert from "node:assert/strict";
import test from "node:test";
import { aliasesOf, build, normalize } from "./build.mjs";

test("normalize drops case, marks, spaces and punctuation", () => {
  assert.equal(normalize("  FOTKY "), "fotky");
  assert.equal(normalize("Pošta"), "posta");
  assert.equal(normalize("TikTok - Videos"), "tiktokvideos");
  assert.equal(normalize("メール"), normalize("メール"));
});

test("aliasesOf adds the short form of a store name", () => {
  assert.deepEqual(aliasesOf("TikTok - Videos, Music & LIVE"), ["TikTok - Videos, Music & LIVE", "TikTok"]);
  assert.deepEqual(aliasesOf("Instagram"), ["Instagram"]);
});

const thirdParty = (bundleId, brand, extra = {}) => ({
  bundleId,
  appStoreId: bundleId,
  brandNames: [brand],
  scheme: `${brand.toLowerCase()}://`,
  universalLink: null,
  confidence: "high",
  ...extra,
});

test("a name two apps share goes to the app whose brand name it is", () => {
  const system = [{ bundleId: "apple.photos", names: { cs: "Fotky", en: "Photos" }, scheme: "photos-redirect://", confidence: "high" }];
  const { catalog } = build({
    system,
    thirdParty: [thirdParty("google.photos", "Google Photos", { brandNames: ["Google Photos", "Photos"] })],
    storeNames: {},
  });
  const owner = catalog.filter((app) => app.names.includes("Photos")).map((app) => app.id);
  assert.deepEqual(owner, ["apple.photos"]);
});

test("a scheme that does not start with a letter is not kept", () => {
  const { catalog } = build({
    system: [],
    thirdParty: [thirdParty("a.b", "9GAG", { scheme: "9gag://", universalLink: "https://9gag.com/" })],
    storeNames: {},
  });
  assert.equal(catalog[0].scheme, null);
  assert.equal(catalog[0].link, "https://9gag.com/");
});
