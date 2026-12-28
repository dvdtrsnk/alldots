import { describe, expect, it } from "vitest";
import { expectItemsShownAsRead } from "./shownAsRead.js";

const SHOWN = { id: "item", databaseId: "database", properties: { alarm: true }, computed: {}, version: "2" };
const RAW = { ...SHOWN, properties: {} };

const read = async () => ({ status: 200, text: JSON.stringify(SHOWN) });

describe("the comparison of an answer with the read", () => {
  it("fails for a route that answers a raw row in a body", async () => {
    await expect(expectItemsShownAsRead(JSON.stringify({ status: "changed", card: RAW }), read)).rejects.toThrow(
      "item item of the answer",
    );
  });

  it.each([
    ["the item as the member reads it", { card: SHOWN }],
    ["no item", { itemId: "item" }],
  ])("passes an answer with %s", async (_name, body) => {
    await expect(expectItemsShownAsRead(JSON.stringify(body), read)).resolves.toBeUndefined();
  });

  it("skips an item the read no longer finds", async () => {
    await expect(
      expectItemsShownAsRead(JSON.stringify(RAW), async () => ({ status: 404, text: "" })),
    ).resolves.toBeUndefined();
  });
});
