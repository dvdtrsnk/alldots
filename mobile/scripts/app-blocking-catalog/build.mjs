#!/usr/bin/env node
// Builds the app catalog the App blocking pause looks the current app up in:
// `apple/Projects/App/Resources/AppBlockingCatalog.json`, from the files in `sources/`:
//   system.json         Apple apps: bundle id, scheme and the home-screen name in every language of iOS (read from the
//                       localizations of the iOS simulator runtime and of macOS).
//   third-party.json    other apps: bundle id, App Store id, brand names, a URL scheme and a universal link, with the
//                       confidence of each and where it was found.
//   store-names.json    the App Store name of each third-party app in each storefront (iTunes lookup).
// Usage: build.mjs [output file]

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUTPUT = resolve(here, "../../apple/Projects/App/Resources/AppBlockingCatalog.json");

/// The key two names are compared by, the same on the device (`AppBlockingCatalog.normalize`): decomposed, marks
/// removed, lower case, letters and digits only.
export function normalize(name) {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/// The name as the App Store gives it and the short form of it that the home screen shows: "TikTok - Videos, Music &
/// LIVE" is "TikTok" under the icon.
export function aliasesOf(name) {
  const trimmed = name.trim();
  const first = trimmed.split(/\s[-–—|·•:]\s|:\s|\s\(|\s\[|,\s/u)[0].trim();
  return first && first !== trimmed ? [trimmed, first] : [trimmed];
}

/// A scheme `UIApplication.open` can use: it starts with a letter, as RFC 3986 requires.
const VALID_SCHEME = /^[a-z][a-z0-9+.-]*:(\/\/)?$/i;

export function build({ system, thirdParty, storeNames }) {
  const apps = [];
  const byId = new Map();
  const add = (id, names, scheme, link, primary) => {
    let app = byId.get(id);
    if (!app) {
      app = { id, names: new Map(), scheme: null, link: null, primary: new Set() };
      byId.set(id, app);
      apps.push(app);
    }
    for (const name of names) {
      for (const alias of aliasesOf(name)) {
        const key = normalize(alias);
        if (key.length >= 2 && !app.names.has(key)) app.names.set(key, alias);
      }
    }
    for (const name of primary) app.primary.add(normalize(name));
    if (scheme && VALID_SCHEME.test(scheme)) app.scheme ??= scheme;
    app.link ??= link;
  };

  for (const entry of system) {
    const names = Object.values(entry.names);
    add(entry.bundleId, names, entry.scheme ?? null, null, [entry.names.en ?? names[0]]);
  }
  for (const entry of thirdParty) {
    const stores = Object.values(storeNames[entry.appStoreId] ?? {}).filter(Boolean);
    add(
      entry.bundleId,
      [...entry.brandNames, ...stores],
      entry.confidence === "none" ? null : entry.scheme ?? null,
      entry.universalLink ?? null,
      entry.brandNames.slice(0, 1),
    );
  }

  // A name two apps share points at neither, unless it is the brand name of exactly one of them.
  const owners = new Map();
  for (const app of apps) for (const key of app.names.keys()) owners.set(key, [...(owners.get(key) ?? []), app]);
  const dropped = [];
  for (const [key, list] of owners) {
    if (list.length < 2) continue;
    const brand = list.filter((app) => app.primary.has(key));
    const keep = brand.length === 1 ? brand[0] : null;
    for (const app of list) if (app !== keep) app.names.delete(key);
    dropped.push({ name: key, apps: list.map((app) => app.id), keptBy: keep?.id ?? null });
  }

  const catalog = apps
    .filter((app) => app.names.size > 0)
    .map((app) => ({ id: app.id, names: [...app.names.values()], scheme: app.scheme, link: app.link }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { catalog, dropped, withoutTarget: apps.filter((app) => app.names.size > 0 && !app.scheme && !app.link).map((app) => app.id) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = (file) => JSON.parse(readFileSync(join(here, "sources", file), "utf8"));
  const { catalog, dropped, withoutTarget } = build({
    system: read("system.json"),
    thirdParty: read("third-party.json"),
    storeNames: read("store-names.json"),
  });
  const output = process.argv[2] ?? DEFAULT_OUTPUT;
  writeFileSync(output, `${JSON.stringify({ version: 1, apps: catalog })}\n`);
  console.log(`${catalog.length} apps, ${catalog.reduce((n, a) => n + a.names.length, 0)} names -> ${output}`);
  console.log(`${dropped.length} shared names dropped, ${withoutTarget.length} apps have neither scheme nor link`);
}
