import { Readable } from "node:stream";
import type { FetchMessageObject, ImapFlow } from "imapflow";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IMAP_CONTENT_MAX_PART_BYTES, ImapFlowMailClient } from "../mail/imapFlowClient.js";
import type { ImapFetchedMessage } from "../mail/imapReconcile.js";

const CONTENT_DOWNLOAD_TIMEOUT_MS = 60_000;

interface DownloadCall {
  part: string;
  maxBytes: number | undefined;
}

function textAndHtmlMessage(): FetchMessageObject {
  return {
    seq: 1,
    uid: 1,
    envelope: { from: [{ address: "a@example.test" }], to: [], cc: [] },
    bodyStructure: {
      type: "multipart/alternative",
      childNodes: [
        { type: "text/plain", part: "1" },
        { type: "text/html", part: "2" },
      ],
    },
    headers: Buffer.from(""),
  };
}

async function fetchedMessage(download: ImapFlow["download"]): Promise<{
  message: ImapFetchedMessage;
  client: ImapFlowMailClient;
}> {
  const flow = {
    mailbox: { path: "INBOX" },
    async search() {
      return [1];
    },
    fetch() {
      return (async function* () {
        yield textAndHtmlMessage();
      })();
    },
    download,
  };
  const client = new ImapFlowMailClient(flow as unknown as ImapFlow);
  const { messages } = await client.fetchMessagesSince("INBOX", 1, 10);
  return { message: messages[0]!, client };
}

afterEach(() => vi.useRealTimers());

describe("ImapFlowMailClient full-message body parts", () => {
  it("reads the text and html parts up to the content cap", async () => {
    const calls: DownloadCall[] = [];
    const { message } = await fetchedMessage((async (_uid: string, part: string, options: { maxBytes?: number }) => {
      calls.push({ part, maxBytes: options.maxBytes });
      return { content: Readable.from([Buffer.from(`part ${part}`)]) };
    }) as unknown as ImapFlow["download"]);

    const content = await message.fetchContent();

    expect(content.bodyText).toBe("part 1");
    expect(content.bodyHtml).toBe("part 2");
    expect(calls).toEqual([
      { part: "1", maxBytes: IMAP_CONTENT_MAX_PART_BYTES },
      { part: "2", maxBytes: IMAP_CONTENT_MAX_PART_BYTES },
    ]);
  });

  it("fails a part the server never finishes sending once the download deadline passes", async () => {
    vi.useFakeTimers();
    const stalled = new Readable({ read() {} });
    const { message, client } = await fetchedMessage((async () => ({
      content: stalled,
    })) as unknown as ImapFlow["download"]);

    const fetching = message.fetchContent();
    const outcome = expect(fetching).rejects.toThrow("content download timed out");
    await vi.advanceTimersByTimeAsync(CONTENT_DOWNLOAD_TIMEOUT_MS);

    await outcome;
    expect(stalled.destroyed).toBe(true);
    expect(client.isReusable()).toBe(false);
  });
});
