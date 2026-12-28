import { Readable } from "node:stream";
import type { FetchMessageObject, ImapFlow, MessageStructureObject } from "imapflow";
import { describe, expect, it } from "vitest";
import { ImapFlowMailClient } from "../mail/imapFlowClient.js";
import { AttachmentCapExceededError, MAX_ATTACHMENT_BYTES } from "../mail/providerTypes.js";

const CHUNK_BYTES = 64 * 1024;

/** What imapflow's byte limiter delivers: the part cut off at `maxBytes`, the rest discarded without an error. */
function limitedPart(partBytes: number, maxBytes: number): Readable {
  return Readable.from(
    (async function* () {
      let remaining = Math.min(partBytes, maxBytes);
      while (remaining > 0) {
        const length = Math.min(CHUNK_BYTES, remaining);
        remaining -= length;
        yield Buffer.alloc(length);
      }
    })(),
  );
}

function attachmentClient(
  partBytes: number,
  bodyStructure: MessageStructureObject = { type: "application/pdf", part: "2", disposition: "attachment" },
): { client: ImapFlowMailClient; fetchOneCalls: () => number } {
  let fetchOneCalls = 0;
  const flow = {
    mailbox: { path: "INBOX" },
    async fetchOne(): Promise<Pick<FetchMessageObject, "bodyStructure">> {
      fetchOneCalls += 1;
      return { bodyStructure };
    },
    async download(_uid: string, _part: string, options: { maxBytes?: number }) {
      return { content: limitedPart(partBytes, options.maxBytes ?? Infinity) };
    },
  };
  return { client: new ImapFlowMailClient(flow as unknown as ImapFlow), fetchOneCalls: () => fetchOneCalls };
}

async function drainedBytes(stream: Readable): Promise<number> {
  let total = 0;
  for await (const chunk of stream) total += Buffer.from(chunk).length;
  return total;
}

describe("ImapFlowMailClient attachment size cap", () => {
  it("delivers a part of exactly the cap in full", async () => {
    const { client } = attachmentClient(MAX_ATTACHMENT_BYTES);
    const stream = await client.downloadPart("INBOX", 1, "2");

    expect(await drainedBytes(stream!)).toBe(MAX_ATTACHMENT_BYTES);
  });

  it("fails a part over the cap instead of delivering it truncated, without falling back to ranges", async () => {
    const { client, fetchOneCalls } = attachmentClient(MAX_ATTACHMENT_BYTES + 1);
    const stream = await client.downloadPart("INBOX", 1, "2");
    // One call read the BODYSTRUCTURE; a range fallback would add more.
    const callsBeforeDrain = fetchOneCalls();

    await expect(drainedBytes(stream!)).rejects.toBeInstanceOf(AttachmentCapExceededError);
    expect(fetchOneCalls()).toBe(callsBeforeDrain);
    expect(client.isReusable()).toBe(false);
  });

  it("streams an attached message that wraps a multipart message as one opaque part", async () => {
    const { client } = attachmentClient(1024, {
      type: "multipart/mixed",
      childNodes: [
        { type: "text/plain", part: "1" },
        {
          type: "message/rfc822",
          part: "2",
          disposition: "attachment",
          childNodes: [
            {
              type: "multipart/alternative",
              part: "2",
              childNodes: [
                { type: "text/plain", part: "2.1" },
                { type: "text/html", part: "2.2" },
              ],
            },
          ],
        },
      ],
    });

    expect(await drainedBytes((await client.downloadPart("INBOX", 1, "2"))!)).toBe(1024);
    expect(await client.downloadPart("INBOX", 1, "2.1")).toBeNull();
  });
});
