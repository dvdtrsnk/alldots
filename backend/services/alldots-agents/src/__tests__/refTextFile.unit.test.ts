import { describe, expect, it } from "vitest";
import { decodeTextFile, isTextFileUpload } from "../refTextFile.js";

describe("text files uploaded as application/octet-stream", () => {
  it.each([
    ["application/octet-stream", "notes.md", true],
    ["application/octet-stream", "Data.CSV", true],
    ["application/octet-stream", "archive.zip", false],
    ["application/octet-stream", "txt", false],
    ["application/zip", "notes.md", false],
  ])("reads %s %s as text: %s", (mimeType, fileName, expected) => {
    expect(isTextFileUpload(mimeType, fileName)).toBe(expected);
  });

  it.each([
    [Buffer.from("žlutý kůň"), "žlutý kůň"],
    [Buffer.from([0x61, 0x00, 0x62]), null],
    [Buffer.from([0xff, 0xfe, 0x41]), null],
  ])("decodes %o", (bytes, expected) => {
    expect(decodeTextFile(bytes)).toBe(expected);
  });
});
