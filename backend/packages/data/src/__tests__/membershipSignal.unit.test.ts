import { describe, expect, it } from "vitest";
import { MEMBERSHIP_CHANNEL, parseMembershipSignal } from "../tenancy/membershipSignal.js";

const SPACE = "0b3c9f4e-6d1a-4f43-9a54-2f7d5a1e8c10";
const USER = "7a1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

describe("parseMembershipSignal", () => {
  it("names the channel the realtime server listens on", () => {
    expect(MEMBERSHIP_CHANNEL).toBe("alldots_membership");
  });

  it("reads a payload of exactly the space and the user, lowercased", () => {
    expect(parseMembershipSignal(JSON.stringify({ spaceId: SPACE.toUpperCase(), userId: USER }))).toEqual({
      spaceId: SPACE,
      userId: USER,
    });
  });

  it.each([
    ["not JSON", "not a signal"],
    ["not an object", JSON.stringify([SPACE, USER])],
    ["null", "null"],
    ["a missing user", JSON.stringify({ spaceId: SPACE })],
    ["an extra key", JSON.stringify({ spaceId: SPACE, userId: USER, role: "owner" })],
    ["a space that is no uuid", JSON.stringify({ spaceId: "space", userId: USER })],
    ["a user that is no uuid", JSON.stringify({ spaceId: SPACE, userId: 7 })],
  ])("drops %s", (_name, payload) => {
    expect(parseMembershipSignal(payload)).toBeNull();
  });
});
