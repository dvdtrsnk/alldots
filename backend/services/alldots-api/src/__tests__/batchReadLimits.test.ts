import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { sendJson } from "../adapter/http.js";
import { runBatch, type BatchReadLimits, type Dispatch } from "../batchReadHandler.js";

const limits: BatchReadLimits = { maxBytes: 100, maxMillis: 60_000 };

const entry = (size: number) => ({ tenant: "personal", method: "GET", path: `/api/search?size=${size}` });

/** Answers `size` characters, with an `ETag` of the size. */
const dispatch: Dispatch = (req, res) => {
  const size = Number(new URL(req.url!, "http://localhost").searchParams.get("size"));
  sendJson(res, 200, "x".repeat(size), { ETag: `"${size}"` });
};

const fits = (size: number) => ({ status: 200, etag: `"${size}"`, body: "x".repeat(size) });
const doesNotFit = { status: 0, etag: null, body: null };

describe("the bounds of a batch of reads", () => {
  const caller = () => new IncomingMessage(new Socket());

  it("leaves out each entry whose body would pass the size of the answer, and keeps those that still fit", async () => {
    const answers = await runBatch(dispatch, caller(), [entry(60), entry(60), entry(10), entry(200)], limits);
    expect(answers).toEqual([fits(60), doesNotFit, fits(10), doesNotFit]);
  });

  it.each([
    { bound: "the time of the batch is up", outer: caller, maxMillis: 0 },
    {
      bound: "its caller hung up",
      outer: () => {
        const outer = caller();
        outer.socket.destroy();
        return outer;
      },
      maxMillis: 60_000,
    },
  ])("runs nothing once $bound", async ({ outer, maxMillis }) => {
    let run = 0;
    const answers = await runBatch(
      (req, res) => {
        run += 1;
        dispatch(req, res);
      },
      outer(),
      [entry(1), entry(1)],
      { ...limits, maxMillis },
    );
    expect(answers).toEqual([doesNotFit, doesNotFit]);
    expect(run).toBe(0);
  });
});
