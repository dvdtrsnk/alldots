import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";

// What a person is told about a shared project names the project and never a space.

const CATALOGS = ["auth", "notifications", "chokePoint", "inbox"].flatMap((module) =>
  (["en", "cs"] as const).map((locale) => `${module}/i18n/${locale}.json`),
);

/** The keys of a catalog that hold a text about sharing. */
const ABOUT_SHARING = /space|project_invitation|calendar_merge|calendarChange/i;

describe("the texts about a shared project", () => {
  it.each(CATALOGS)("%s names no space", (catalog) => {
    const texts = z
      .record(z.string(), z.string())
      .parse(JSON.parse(readFileSync(new URL(`../${catalog}`, import.meta.url), "utf8")));
    const named = Object.entries(texts)
      .filter(([key]) => ABOUT_SHARING.test(key))
      // Placeholders are filled with a name, which is the person's own.
      .filter(([, text]) => /\bspace|prostor/i.test(text.replaceAll(/\{\w+\}/g, "")))
      .map(([key]) => key);
    expect(named).toEqual([]);
  });
});
