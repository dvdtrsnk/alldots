import type { ImapFlow } from "imapflow";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImapFlowMailClient } from "../mail/imapFlowClient.js";

const FLAG_FETCH_STEP_TIMEOUT_MS = 30_000;

/** A FETCH whose first response line never arrives; closing the connection is the only thing that ends it. */
function stalledFetch(): AsyncIterable<never> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<never>>(() => undefined),
    }),
  };
}

afterEach(() => vi.useRealTimers());

describe("ImapFlowMailClient.fetchFlagsChangedSince", () => {
  it("fails once a response step has stalled for the step timeout, without waiting for the server", async () => {
    vi.useFakeTimers();
    const flow = { mailbox: { path: "INBOX" }, fetch: stalledFetch };
    const client = new ImapFlowMailClient(flow as unknown as ImapFlow);

    const fetching = client.fetchFlagsChangedSince("INBOX", null);
    const outcome = expect(fetching).rejects.toThrow("IMAP flag fetch timed out");
    await vi.advanceTimersByTimeAsync(FLAG_FETCH_STEP_TIMEOUT_MS);

    await outcome;
    expect(client.isReusable()).toBe(false);
  });
});
