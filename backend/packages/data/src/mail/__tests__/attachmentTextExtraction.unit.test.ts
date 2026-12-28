import { crc32, deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AttachmentTextExtractionTimeoutError,
  extractAttachmentText,
  isTextExtractableContentType,
} from "../attachmentTextExtraction.js";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function zip(entries: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name);
    const compressed = deflateRawSync(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(content), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(content), 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, compressed);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  }
  const centralDirectory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(locals.length / 3, 8);
  end.writeUInt16LE(locals.length / 3, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDirectory, end]);
}

function docx(documentXml: Buffer): Buffer {
  return zip({
    "[Content_Types].xml": Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    ),
    "_rels/.rels": Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    "word/document.xml": documentXml,
  });
}

function documentOf(paragraphs: string): Buffer {
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`,
  );
}

function pdf(text: string): Buffer {
  const stream = `BT /F1 24 Tf 20 100 Td (${text}) Tj ET`;
  const objects = [
    "",
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 300 300] /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 1; i < objects.length; i += 1) {
    offsets[i] = Buffer.byteLength(body);
    body += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body);
  body += "xref\n0 6\n0000000000 65535 f \n";
  for (let i = 1; i <= 5; i += 1) body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  return Buffer.from(`${body}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("extractAttachmentText", () => {
  it("reads the text of a PDF and of a DOCX", async () => {
    await expect(extractAttachmentText("application/pdf", pdf("Pdf sentinel"))).resolves.toContain("Pdf sentinel");
    await expect(
      extractAttachmentText(DOCX, docx(documentOf("<w:p><w:r><w:t>Docx sentinel</w:t></w:r></w:p>"))),
    ).resolves.toContain("Docx sentinel");
  });

  it("returns null for a type it cannot read", async () => {
    await expect(extractAttachmentText("text/plain", Buffer.from("x"))).resolves.toBeNull();
    expect(isTextExtractableContentType("text/plain")).toBe(false);
  });

  it("rejects bytes that are not the declared document", async () => {
    await expect(extractAttachmentText(DOCX, Buffer.from("not a zip"))).rejects.toThrow();
    await expect(extractAttachmentText("application/pdf", Buffer.from("not a pdf"))).rejects.toThrow();
  });

  it("rejects a DOCX whose XML expands past the worker's heap and still reads documents afterwards", async () => {
    const paragraph = "<w:p><w:r><w:t>bomb</w:t></w:r></w:p>";
    const bomb = docx(documentOf(paragraph.repeat(Math.ceil((48 * 1024 * 1024) / paragraph.length))));
    expect(bomb.length).toBeLessThan(1024 * 1024);

    await expect(extractAttachmentText(DOCX, bomb)).rejects.toMatchObject({ code: "ERR_WORKER_OUT_OF_MEMORY" });

    await expect(
      extractAttachmentText(DOCX, docx(documentOf("<w:p><w:r><w:t>After</w:t></w:r></w:p>"))),
    ).resolves.toContain("After");
  }, 60_000);

  it("rejects when the extraction outlasts the time limit", async () => {
    vi.useFakeTimers();
    const extraction = extractAttachmentText(DOCX, docx(documentOf("<w:p><w:r><w:t>Slow</w:t></w:r></w:p>")));
    const outcome = expect(extraction).rejects.toBeInstanceOf(AttachmentTextExtractionTimeoutError);

    await vi.advanceTimersByTimeAsync(30_000);

    await outcome;
  });
});
