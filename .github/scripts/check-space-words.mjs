#!/usr/bin/env node
/**
 * Fails when a text a person reads uses "space" / "prostor" for sharing: a person shares a project.
 *
 * Read, from the files git tracks: the String Catalogs of the Apple apps, the string resources of the Android app, the
 * two catalogs of the web and the i18n catalogs of the server. A word that means something else (disk space, white
 * space) is allowed by an entry of `space-words-allowed.json`: `{ file, key, language, reason }`, exact values.
 *
 * Not read: error messages of the API (`error.message`), which no client shows, since each maps the code to its own
 * text; prompts and tool descriptions, which a model reads.
 *
 * Usage, from any directory: `node .github/scripts/check-space-words.mjs`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntryScript } from "./is-entry-script.mjs";

const WORDS = [/\bspaces?\b/i, /(?<!\p{L})prostor/iu];
const ARGUMENT = /\{[A-Za-z0-9_]*\}|%@/g;
const WEB_CATALOG = "web/src/i18n/messages.ts";
export const ALLOWED_FILE = ".github/scripts/space-words-allowed.json";

/** A problem that keeps the check from judging the texts; its message is the whole report. */
export class CheckError extends Error {}

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function parseJson(file, source) {
  try {
    return JSON.parse(source);
  } catch (error) {
    throw new CheckError(`${file}: the catalog cannot be read: ${error.message}`);
  }
}

/** Every `stringUnit.value` of a localization, plural and device variations included. */
function stringUnits(node) {
  if (!isRecord(node)) return [];
  const own = typeof node.stringUnit?.value === "string" ? [node.stringUnit.value] : [];
  return [
    ...own,
    ...Object.entries(node)
      .filter(([name]) => name !== "stringUnit")
      .flatMap(([, child]) => stringUnits(child)),
  ];
}

export function appleTexts(file, source) {
  const catalog = parseJson(file, source);
  if (!isRecord(catalog) || typeof catalog.sourceLanguage !== "string" || !isRecord(catalog.strings)) {
    throw new CheckError(`${file}: the catalog cannot be read: no sourceLanguage and strings`);
  }
  return Object.entries(catalog.strings).flatMap(([key, entry]) => {
    if (!isRecord(entry) || (entry.localizations !== undefined && !isRecord(entry.localizations))) {
      throw new CheckError(`${file}: the catalog cannot be read: the entry '${key}' has another shape`);
    }
    const localizations = entry.localizations ?? {};
    const texts = Object.entries(localizations).flatMap(([language, localization]) =>
      stringUnits(localization).map((text) => ({ file, key, language, text })),
    );
    // A key without a localization in the source language is the text shown in it.
    if (!(catalog.sourceLanguage in localizations)) {
      texts.push({ file, key, language: catalog.sourceLanguage, text: key });
    }
    return texts;
  });
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

const decodeEntities = (text, broken) =>
  text.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, name) => {
    if (!name.startsWith("#")) return ENTITIES[name] ?? whole;
    const code = name.startsWith("#x") ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    if (code > 0x10ffff) throw broken(`an invalid character reference ${whole}`);
    return String.fromCodePoint(code);
  });

/** The escapes of a string literal; an escaped letter would otherwise join the word that follows it. */
const unescapeLiteral = (text) =>
  text.replace(/\\(u[0-9a-fA-F]{4}|.)/gs, (_whole, escape) => {
    if (escape.length > 1) return String.fromCharCode(parseInt(escape.slice(1), 16));
    return escape === "n" || escape === "t" || escape === "r" ? " " : escape;
  });

const XML_TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<(\/?)([\w:.-]+)((?:[^<>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)|(<)/g;

/** The `string`, `string-array` item and `plurals` item texts of a resource file, without markup. */
export function androidTexts(file, source, language) {
  const broken = (why) => new CheckError(`${file}: the catalog cannot be read: ${why}`);
  const open = [];
  const texts = [];
  let current = null;
  for (const [, cdata, closing, tag, attributes, selfClosing, chars, stray] of source.matchAll(XML_TOKEN)) {
    if (stray !== undefined) throw broken("a stray '<'");
    if (cdata !== undefined || chars !== undefined) {
      if (current) current.text += cdata ?? decodeEntities(chars, broken);
      continue;
    }
    if (tag === undefined) continue;
    if (closing) {
      if (open.pop()?.tag !== tag) throw broken(`an unexpected </${tag}>`);
      if (current?.depth === open.length) {
        texts.push({ file, key: current.key, language, text: unescapeLiteral(current.text) });
        current = null;
      }
      continue;
    }
    const quoted = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attributes);
    const name = quoted?.[1] ?? quoted?.[2];
    const parent = open.at(-1);
    const isString = tag === "string" && parent?.tag === "resources";
    const isItem = tag === "item" && (parent?.tag === "string-array" || parent?.tag === "plurals");
    if (selfClosing) continue;
    if (isString || isItem) current = { key: isItem ? parent.name : name, depth: open.length, text: "" };
    open.push({ tag, name });
  }
  if (open.length > 0) throw broken(`<${open.at(-1).tag}> is not closed`);
  return texts;
}

const TS_TOKEN = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|([:,}])|([\s\S])/g;

/** The values of `export const en` and `export const cs`, each a flat object of string literals. */
export function webTexts(file, source) {
  const shape = (why) => new CheckError(`${file}: the catalog has another shape than the two constants: ${why}`);
  return ["en", "cs"].flatMap((language) => {
    const head = new RegExp(`^export const ${language}(?::\\s*\\w+)?\\s*=\\s*\\{`, "m").exec(source);
    if (!head) throw shape(`no 'export const ${language} = {'`);
    const tokens = [];
    TS_TOKEN.lastIndex = head.index + head[0].length;
    let token;
    let closed = false;
    while (!closed && (token = TS_TOKEN.exec(source))) {
      const [, double, single, punctuation, other] = token;
      if (other !== undefined) throw shape(`'${other}' in '${language}'`);
      if (punctuation === "}") closed = true;
      else if (punctuation !== undefined) tokens.push({ punctuation });
      else if (double !== undefined || single !== undefined) tokens.push({ string: unescapeLiteral(double ?? single) });
    }
    TS_TOKEN.lastIndex = 0;
    if (!closed) throw shape(`'${language}' is not closed`);
    const texts = [];
    for (let i = 0; i < tokens.length; i += 4) {
      const [key, colon, value, comma] = tokens.slice(i, i + 4);
      const entry = key?.string !== undefined && colon?.punctuation === ":" && value?.string !== undefined;
      if (!entry || (comma !== undefined && comma.punctuation !== ",")) throw shape(`an entry of '${language}'`);
      texts.push({ file, key: key.string, language, text: value.string });
    }
    return texts;
  });
}

export function serverTexts(file, source, language) {
  const catalog = parseJson(file, source);
  if (!isRecord(catalog) || Object.values(catalog).some((value) => typeof value !== "string")) {
    throw new CheckError(`${file}: the catalog cannot be read: not an object of strings`);
  }
  return Object.entries(catalog).map(([key, text]) => ({ file, key, language, text }));
}

const SOURCES = [
  {
    name: "Apple",
    matches: (file) => file.startsWith("mobile/apple/") && file.endsWith(".xcstrings"),
    texts: appleTexts,
  },
  {
    name: "Android",
    matches: (file) => /^mobile\/android\/(?:.*\/)?src\/main\/res\/values(?:-cs)?\/[^/]+\.xml$/.test(file),
    texts: (file, source) => androidTexts(file, source, file.includes("/values-cs/") ? "cs" : "en"),
  },
  { name: "Web", matches: (file) => file === WEB_CATALOG, texts: webTexts },
  {
    name: "Server",
    matches: (file) =>
      /^backend\/(?:.*\/)?src\/(?:.*\/)?i18n\/(?:en|cs)\.json$/.test(file) && !file.includes("/__tests__/"),
    texts: (file, source) => serverTexts(file, source, path.basename(file, ".json")),
  },
];

const ALLOWED_FIELDS = ["file", "key", "language", "reason"];

function readAllowed(root) {
  const list = parseJson(ALLOWED_FILE, readFileSync(path.join(root, ALLOWED_FILE), "utf8"));
  const complete = (entry) =>
    isRecord(entry) &&
    Object.keys(entry).length === ALLOWED_FIELDS.length &&
    ALLOWED_FIELDS.every((field) => typeof entry[field] === "string" && entry[field].trim() !== "");
  if (!Array.isArray(list) || !list.every(complete)) {
    throw new CheckError(`${ALLOWED_FILE}: every entry is { ${ALLOWED_FIELDS.join(", ")} }, all of them non-empty`);
  }
  return list;
}

/**
 * The texts of the repository at `root` that use the word, without the allowed ones, and the entries of the list that
 * allow nothing. Throws `CheckError` when a source yields no file or no text, or cannot be read.
 */
export function checkSpaceWords(root) {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter(Boolean);
  const texts = SOURCES.flatMap((source) => {
    const files = tracked.filter(source.matches);
    if (files.length === 0) throw new CheckError(`${source.name}: no catalog is tracked where the check looks`);
    const found = files.flatMap((file) => source.texts(file, readFileSync(path.join(root, file), "utf8")));
    if (found.length === 0) throw new CheckError(`${source.name}: the catalogs hold no text`);
    return found;
  });

  const allowed = readAllowed(root);
  const used = new Set();
  const findings = texts.filter(({ file, key, language, text }) => {
    const words = text.replace(ARGUMENT, " ");
    if (!WORDS.some((word) => word.test(words))) return false;
    const entry = allowed.find((a) => a.file === file && a.key === key && a.language === language);
    if (entry) used.add(entry);
    return !entry;
  });
  return { findings, unused: allowed.filter((entry) => !used.has(entry)) };
}

export function main(root, log = console.error) {
  let result;
  try {
    result = checkSpaceWords(root);
  } catch (error) {
    if (!(error instanceof CheckError)) throw error;
    log(error.message);
    return 1;
  }
  const { findings, unused } = result;
  for (const { file, key, language, text } of findings) log(`${file}: ${key} (${language}): ${text}`);
  if (findings.length > 0) {
    log(`Write "shared project" / "sdílený projekt", or add an entry to ${ALLOWED_FILE} when the word means else.`);
  }
  for (const { file, key, language } of unused) {
    log(`${ALLOWED_FILE}: the entry ${file}: ${key} (${language}) matches no finding; remove it`);
  }
  return findings.length + unused.length > 0 ? 1 : 0;
}

if (isEntryScript(import.meta.url)) {
  process.exitCode = main(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".."));
}
