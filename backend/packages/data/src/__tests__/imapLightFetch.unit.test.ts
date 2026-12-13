import type { FetchMessageObject, MessageStructureObject } from "imapflow";
import { describe, expect, it } from "vitest";
import { lightFetchedMessageOf, walkBodyStructure } from "../mail/imapLightFetch.js";

const note: MessageStructureObject = { type: "text/plain", part: "1", encoding: "7bit", size: 10 };
const embeddedText: MessageStructureObject = { type: "text/plain", part: "2", encoding: "7bit", size: 20 };
const embeddedHtml: MessageStructureObject = { type: "text/html", part: "2", encoding: "7bit", size: 30 };
const forwarded: MessageStructureObject = {
  type: "message/rfc822",
  part: "2",
  disposition: "attachment",
  dispositionParameters: { filename: "forwarded.eml" },
  size: 500,
  childNodes: [{ type: "multipart/alternative", part: "2", childNodes: [embeddedText, embeddedHtml] }],
};
const mixed: MessageStructureObject = { type: "multipart/mixed", childNodes: [note, forwarded] };

describe("walkBodyStructure", () => {
  it("takes an attached message as one attachment and no body from inside it", () => {
    const tree = walkBodyStructure(mixed);

    expect(tree.textPlainPart).toBe(note);
    expect(tree.textHtmlPart).toBeUndefined();
    expect(tree.attachmentParts).toEqual([forwarded]);
  });

  it("gives a message holding only an attached message no body", () => {
    const tree = walkBodyStructure({ type: "multipart/mixed", childNodes: [forwarded] });

    expect(tree.textPlainPart).toBeUndefined();
    expect(tree.textHtmlPart).toBeUndefined();
    expect(tree.attachmentParts).toEqual([forwarded]);
  });
});

describe("lightFetchedMessageOf", () => {
  it("lists an attached message as an attachment and takes the snippet from the outer message's own text", () => {
    const light = lightFetchedMessageOf({ uid: 7, bodyStructure: mixed } as FetchMessageObject);

    expect(light.attachments).toEqual([
      {
        filename: "forwarded.eml",
        contentType: "message/rfc822",
        contentId: null,
        disposition: "attachment",
        providerPart: "2",
        byteSize: 500,
      },
    ]);
    expect(light.snippetPart).toMatchObject({ section: "1", html: false });
  });
});
