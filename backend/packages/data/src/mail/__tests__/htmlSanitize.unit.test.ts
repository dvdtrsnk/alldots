import { describe, expect, it } from "vitest";
import { sanitizeMailHtml } from "../htmlSanitize.js";

const MODES = [
  ["by default", undefined],
  ["with allowRemoteImages false", false],
  ["with allowRemoteImages true", true],
] as const;

function sanitize(html: string, allowRemoteImages: boolean | undefined): string {
  return allowRemoteImages === undefined ? sanitizeMailHtml(html) : sanitizeMailHtml(html, { allowRemoteImages });
}

describe("sanitizeMailHtml link attributes", () => {
  it.each(MODES)("makes every link open without opener or referrer %s", (_mode, allow) => {
    const sanitized = sanitize('<a href="https://x.test/p">x</a>', allow);
    expect(sanitized).toContain('href="https://x.test/p"');
    expect(sanitized).toContain('rel="noopener noreferrer"');
    expect(sanitized).toContain('target="_blank"');
  });

  it.each(["opener", "foo"])("replaces a sender-supplied rel of %s", (rel) => {
    const sanitized = sanitizeMailHtml(`<a href="https://x.test/" rel="${rel}">x</a>`);
    expect(sanitized).toContain('rel="noopener noreferrer"');
    expect(sanitized).not.toContain(`rel="${rel}"`);
  });
});

describe("sanitizeMailHtml URLs that hide behind an HTML comment", () => {
  // sanitize-html's URL check strips `<!-- ... -->` from a URL one comment at a time, which is quadratic over a
  // value made of many; such a URL is dropped before the check, whatever whitespace breaks up the comment opener.
  const COMMENT_OPENERS = [
    { opener: "a plain comment opener", text: "<!--" },
    { opener: "a comment opener split by a tab", text: "<\t!--" },
    { opener: "a comment opener split by a newline", text: "<\n!--" },
  ];
  const URL_ATTRIBUTES = [
    { element: "link", tag: "a", attribute: "href", kept: 'title="kept"' },
    { element: "image", tag: "img", attribute: "src", kept: 'alt="kept"' },
  ];

  it.each(
    URL_ATTRIBUTES.flatMap((target) =>
      COMMENT_OPENERS.flatMap((comment) => MODES.map(([mode, allow]) => ({ ...target, ...comment, mode, allow }))),
    ),
  )("drops the URL of a $element written with $opener $mode and keeps the rest", (c) => {
    const url = `p/${`x${c.text}-->`.repeat(20_000)}`;
    const html = `<${c.tag} ${c.attribute}="${url}" alt="kept" title="kept">link text</${c.tag}>`;

    const sanitized = sanitize(html, c.allow);

    expect(sanitized).not.toContain(`${c.attribute}=`);
    expect(sanitized).toContain(c.kept);
    expect(sanitized).toContain("link text");
  });

  it.each(MODES)("keeps a link whose text, not its URL, holds a comment %s", (_mode, allow) => {
    const sanitized = sanitize('<a href="https://x.test/p">a &lt;!-- b --&gt;</a>', allow);
    expect(sanitized).toContain('href="https://x.test/p"');
  });
});

describe("sanitizeMailHtml image sources", () => {
  it.each([
    ["two slashes", "//evil.test/x"],
    ["a backslash and a slash", "\\/evil.test/x"],
    ["slashes split by spaces", " / / evil.test"],
    ["a comment before the slashes", "<!-- -->//evil.test/x"],
    ["a comment between the slashes", "/<!-- -->/evil.test/x"],
  ])("drops a protocol-relative source of %s unless remote images are allowed", (_name, src) => {
    expect(sanitizeMailHtml(`<img src="${src}" alt="p">`)).not.toContain("src=");
    expect(sanitizeMailHtml(`<img src="${src}" alt="p">`, { allowRemoteImages: false })).not.toContain("src=");
  });

  it.each([
    ["a data URI", "data:image/png;base64,AAAA"],
    ["a content id", "cid:logo"],
    ["a relative path", "/local.png"],
  ])("keeps %s as an image source", (_name, src) => {
    expect(sanitizeMailHtml(`<img src="${src}" alt="p">`)).toContain(`src="${src}"`);
  });
});
