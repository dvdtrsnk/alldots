import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { main } from "./check-space-words.mjs";

const APPLE = "mobile/apple/Modules/Core/Resources/Localizable.xcstrings";
const ANDROID_EN = "mobile/android/app/src/main/res/values/strings.xml";
const ANDROID_CS = "mobile/android/app/src/main/res/values-cs/strings.xml";
const WEB = "web/src/i18n/messages.ts";
const SERVER_EN = "backend/packages/data/src/auth/i18n/en.json";
const SERVER_CS = "backend/packages/data/src/auth/i18n/cs.json";
const ALLOWED = ".github/scripts/space-words-allowed.json";

const unit = (value) => ({ stringUnit: { state: "translated", value } });
const apple = (strings) => JSON.stringify({ sourceLanguage: "en", strings });
const android = (body) => `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n${body}\n</resources>\n`;
const web = (en, cs, comment = "") =>
  `${comment}export const en = {\n${en}\n} as const;\n\nexport const cs: Messages = {\n${cs}\n};\n`;

/** Catalogs that pass; a case replaces the ones it is about. */
const CLEAN = {
  [APPLE]: apple({ title: { localizations: { en: unit("Shared project"), cs: unit("Sdílený projekt") } } }),
  [ANDROID_EN]: android('<string name="title">Shared project</string>'),
  [ANDROID_CS]: android('<string name="title">Sdílený projekt</string>'),
  [WEB]: web('  "title": "Shared project",', '  "title": "Sdílený projekt",'),
  [SERVER_EN]: JSON.stringify({ title: "Shared project" }),
  [SERVER_CS]: JSON.stringify({ title: "Sdílený projekt" }),
  [ALLOWED]: "[]",
};

function run(files) {
  const root = mkdtempSync(path.join(tmpdir(), "space-words-"));
  try {
    for (const [file, content] of Object.entries({ ...CLEAN, ...files })) {
      if (content === null) continue;
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), content);
    }
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "-A"], { cwd: root });
    const lines = [];
    return { code: main(root, (line) => lines.push(line)), lines };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const found = [
  [
    "an Apple text, English, at the start",
    APPLE,
    apple({ k: { localizations: { en: unit("Space of Ann") } } }),
    "k (en): Space of Ann",
  ],
  [
    "an Apple text, Czech, at the end",
    APPLE,
    apple({ k: { localizations: { en: unit("x"), cs: unit("Do prostoru") } } }),
    "k (cs): Do prostoru",
  ],
  [
    "an Apple plural variation",
    APPLE,
    apple({ k: { localizations: { en: { variations: { plural: { other: unit("%lld spaces") } } } } } }),
    "k (en): %lld spaces",
  ],
  ["an Apple key that is the text", APPLE, apple({ "Open space": {} }), "Open space (en): Open space"],
  [
    "an Android string, English",
    ANDROID_EN,
    android('<string name="k">Leave the <b>space</b></string>'),
    "k (en): Leave the space",
  ],
  [
    "an Android string after an escaped line break",
    ANDROID_EN,
    android('<string name="k">A\\nspace</string>'),
    "k (en): A space",
  ],
  [
    "an Android array item",
    ANDROID_CS,
    android('<string-array name="k"><item>Prostory</item></string-array>'),
    "k (cs): Prostory",
  ],
  [
    "an Android plural item",
    ANDROID_CS,
    android('<plurals name="k"><item quantity="other">v %d prostorech</item></plurals>'),
    "k (cs): v %d prostorech",
  ],
  ["a CDATA string", ANDROID_EN, android('<string name="k"><![CDATA[space]]></string>'), "k (en): space"],
  ["an entity in a string", ANDROID_EN, android('<string name="k">sp&#97;c&#x65;</string>'), "k (en): space"],
  ["an escaped letter in a string", ANDROID_EN, android('<string name="k">sp\\u0061ce</string>'), "k (en): space"],
  ["a single-quoted name", ANDROID_EN, android("<string name='k'>space</string>"), "k (en): space"],
  ["a web text, English", WEB, web('  "k":\n    \'"Spaces" of yours\',', '  "k": "x",'), 'k (en): "Spaces" of yours'],
  ["a web text, Czech", WEB, web('  "k": "x",', '  "k": "Nový prostor",'), "k (cs): Nový prostor"],
  ["a server text, English", SERVER_EN, JSON.stringify({ k: "The space" }), "k (en): The space"],
  ["a server text, Czech", SERVER_CS, JSON.stringify({ k: "Prostor" }), "k (cs): Prostor"],
  ["a Czech word in an English catalog", SERVER_EN, JSON.stringify({ k: "prostoru" }), "k (en): prostoru"],
];

for (const [name, file, content, finding] of found) {
  test(`finds ${name}`, () => {
    const { code, lines } = run({ [file]: content });
    assert.equal(code, 1);
    assert.equal(lines[0], `${file}: ${finding}`);
    assert.match(lines[1], /shared project.*sdílený projekt/);
  });
}

const passing = [
  [
    "workspace and prostředí",
    { [SERVER_EN]: JSON.stringify({ k: "workspace" }), [SERVER_CS]: JSON.stringify({ k: "prostředí" }) },
  ],
  ["a key with the word", { [SERVER_EN]: JSON.stringify({ "space.title": "Shared project" }) }],
  ["arguments", { [SERVER_EN]: JSON.stringify({ k: "Join {space} of {spaceName} %@" }) }],
  [
    "a comment and a key of messages.ts",
    { [WEB]: web('  // the space\n  /* a space */\n  "space.k": "x",', '  "space.k": "y",', "// space\n") },
  ],
  ["a server catalog of tests", { "backend/packages/data/src/__tests__/i18n/en.json": JSON.stringify({ k: "space" }) }],
  ["a self-closing Android string", { [ANDROID_EN]: android('<string name="e" /><string name="k">x</string>') }],
  ["a comment of an Android file", { [ANDROID_EN]: android('<!-- the space --><string name="k">x</string>') }],
  [
    "an allowed text",
    {
      [SERVER_EN]: JSON.stringify({ disk: "No space left" }),
      [ALLOWED]: JSON.stringify([{ file: SERVER_EN, key: "disk", language: "en", reason: "disk space" }]),
    },
  ],
];

for (const [name, files] of passing) {
  test(`passes ${name}`, () => {
    assert.deepEqual(run(files), { code: 0, lines: [] });
  });
}

const failing = [
  [
    "an entry that matches nothing",
    { [ALLOWED]: JSON.stringify([{ file: SERVER_EN, key: "title", language: "en", reason: "old" }]) },
    /the entry .*title \(en\) matches no finding/,
  ],
  [
    "an entry without a reason",
    { [ALLOWED]: JSON.stringify([{ file: SERVER_EN, key: "title", language: "en" }]) },
    /every entry is \{ file, key, language, reason \}/,
  ],
  ["an allow list that is not an array", { [ALLOWED]: "{}" }, /every entry is \{ file, key, language, reason \}/],
  [
    "an entry with an extra field",
    { [ALLOWED]: JSON.stringify([{ file: SERVER_EN, key: "title", language: "en", reason: "r", note: "n" }]) },
    /every entry is \{ file, key, language, reason \}/,
  ],
  [
    "an entry with a blank reason",
    { [ALLOWED]: JSON.stringify([{ file: SERVER_EN, key: "title", language: "en", reason: " " }]) },
    /every entry is \{ file, key, language, reason \}/,
  ],
  ["no Apple catalog", { [APPLE]: null }, /^Apple: no catalog is tracked/],
  ["no Android resources", { [ANDROID_EN]: null, [ANDROID_CS]: null }, /^Android: no catalog is tracked/],
  ["no web catalog", { [WEB]: null }, /^Web: no catalog is tracked/],
  ["no server catalog", { [SERVER_EN]: null, [SERVER_CS]: null }, /^Server: no catalog is tracked/],
  ["catalogs without a text", { [SERVER_EN]: "{}", [SERVER_CS]: "{}" }, /^Server: the catalogs hold no text/],
  ["a broken Apple catalog", { [APPLE]: "{" }, /xcstrings: the catalog cannot be read/],
  [
    "a broken Android file",
    { [ANDROID_EN]: "<resources><string name='k'>x</resources>" },
    /strings\.xml: the catalog cannot be read/,
  ],
  ["an Apple catalog without strings", { [APPLE]: '{"sourceLanguage":"en"}' }, /no sourceLanguage and strings/],
  [
    "an Apple entry of another shape",
    { [APPLE]: apple({ k: { localizations: [] } }) },
    /the entry 'k' has another shape/,
  ],
  ["a stray '<' in an Android file", { [ANDROID_EN]: android("a < b") }, /stray '<'/],
  ["an Android element left open", { [ANDROID_EN]: "<resources>" }, /<resources> is not closed/],
  [
    "a character reference out of range",
    { [ANDROID_EN]: android('<string name="k">&#xFFFFFFFF;</string>') },
    /strings\.xml: .*invalid character reference/,
  ],
  [
    "a constant left open",
    { [WEB]: 'export const en = {\n};\nexport const cs = {\n  "k": "x",\n' },
    /'cs' is not closed/,
  ],
  ["a web entry without a colon", { [WEB]: web('  "k" "x",', '  "k": "x",') }, /an entry of 'en'/],
  ["web entries without a comma", { [WEB]: web('  "k": "x"\n  "l": "y",', '  "k": "x",') }, /an entry of 'en'/],
  ["a broken server catalog", { [SERVER_CS]: "[1]" }, /cs\.json: the catalog cannot be read/],
  ["a missing constant", { [WEB]: "export const en = {\n};\n" }, /another shape.*no 'export const cs/],
  [
    "a value that is not a string literal",
    { [WEB]: web('  "k": shared,', '  "k": "x",') },
    /another shape than the two constants/,
  ],
];

test("an allowed entry covers its file and language only", () => {
  const catalog = apple({ k: { localizations: { en: unit("space"), cs: unit("prostor") } } });
  const { code, lines } = run({
    [APPLE]: catalog,
    [SERVER_EN]: JSON.stringify({ k: "space" }),
    [ALLOWED]: JSON.stringify([{ file: APPLE, key: "k", language: "en", reason: "another meaning" }]),
  });
  assert.equal(code, 1);
  assert.deepEqual(lines.slice(0, -1), [`${APPLE}: k (cs): prostor`, `${SERVER_EN}: k (en): space`]);
});

for (const [name, files, message] of failing) {
  test(`fails on ${name}`, () => {
    const { code, lines } = run(files);
    assert.equal(code, 1);
    assert.equal(lines.length, 1);
    assert.match(lines[0], message);
  });
}
