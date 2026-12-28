import { describe, expect, it } from "vitest";
import { buildMailPreviewFromBody, htmlToPlainText } from "../mail/mailPlainText.js";

describe("htmlToPlainText", () => {
  it.each([
    [
      "decodes the entities of adjacent paragraphs",
      "<p>Fish &amp; Chips</p><p>Second &lt;b&gt; paragraph</p>",
      "Fish & Chips\nSecond <b> paragraph",
    ],
    ["keeps an unescaped ampersand and comparison as written", "Tom & Jerry 5 > 3", "Tom & Jerry 5 > 3"],
    ["separates table cells", "<table><tr><td>Order</td><td>123</td></tr></table>", "Order\n123"],
    ["breaks a line at <br> and around a div", "Hello<br>World<div>x</div>y", "Hello\nWorld\nx\ny"],
    ["breaks at every <br>, so an empty line survives", "a<br /><br>b", "a\n\nb"],
    ["decodes an escaped entity once", "&amp;lt;", "&lt;"],
    ["does not treat <pre> or <param> as one tag", "a<pre>b</pre>c<param>d", "a\nb\ncd"],
  ])("%s", (_name, html, text) => {
    expect(htmlToPlainText(html)).toBe(text);
  });

  it("strips every tag and attribute, including script and style content", () => {
    expect(htmlToPlainText('<span style="x" onclick="y">a</span><script>alert(1)</script><style>p{}</style>b')).toBe(
      "ab",
    );
  });

  it("builds the preview of an HTML-only body from the decoded text", () => {
    expect(buildMailPreviewFromBody(null, "<p>Tom &amp; Jerry</p><p>Second</p>")).toBe("Tom & Jerry Second");
  });
});
