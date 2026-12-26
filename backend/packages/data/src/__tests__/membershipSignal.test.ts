import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { createUser } from "../auth/usersStore.js";
import {
  activateMembership,
  deleteTenantMemberships,
  deleteUserMemberships,
  endMembership,
  insertSpaceOwnerMembership,
  removeUserFromSpaces,
  setMembershipRole,
} from "../tenancy/membershipsStore.js";
import {
  MEMBERSHIP_CHANNEL,
  parseMembershipSignal,
  publishInvitationsChanged,
  publishSpaceActivated,
} from "../tenancy/membershipSignal.js";
import { createTenant } from "../tenancy/tenantsStore.js";
import { createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

let adminPool: Pool;

beforeAll(() => {
  adminPool = getTestPool();
});

afterAll(async () => {
  await adminPool?.end();
});

beforeEach(async () => {
  await resetDatabase(adminPool);
});

async function newUser(): Promise<string> {
  const tenantId = await createTestTenant(adminPool);
  const user = await createUser(adminPool, { email: `${randomUUID()}@example.test`, passwordHash: "x", tenantId });
  return user.id;
}

async function newSpace(status: "provisioning" | "active" = "active"): Promise<string> {
  const client = await adminPool.connect();
  try {
    return await createTenant(client, "space", status);
  } finally {
    client.release();
  }
}

/** The signals one transaction publishes, as the realtime server reads them, after its `COMMIT` or `ROLLBACK`. */
async function signalsOf(
  write: (client: PoolClient) => Promise<unknown>,
  outcome: "COMMIT" | "ROLLBACK" = "COMMIT",
): Promise<Array<{ spaceId: string; userId: string }>> {
  const listener = await adminPool.connect();
  const writer = await adminPool.connect();
  const payloads: string[] = [];
  const marker = JSON.stringify({ marker: randomUUID() });
  const arrived = new Promise<void>((resolve) => {
    listener.on("notification", (message) => {
      if (message.payload === marker) resolve();
      else if (message.payload !== undefined) payloads.push(message.payload);
    });
  });
  try {
    await listener.query(`LISTEN ${MEMBERSHIP_CHANNEL}`);
    await writer.query("BEGIN");
    await write(writer);
    await writer.query(outcome);
    // Notifications arrive in commit order, so everything the transaction published is read before the marker.
    await writer.query("SELECT pg_notify($1, $2)", [MEMBERSHIP_CHANNEL, marker]);
    await arrived;
    return payloads.flatMap((payload) => parseMembershipSignal(payload) ?? []);
  } finally {
    await listener.query("UNLISTEN *");
    listener.release();
    writer.release();
  }
}

describe("membership signal", () => {
  it("is published by the insert of a space's owner, naming the space and the user", async () => {
    const spaceId = await newSpace();
    const userId = await newUser();
    expect(await signalsOf((client) => insertSpaceOwnerMembership(client, spaceId, userId))).toEqual([
      { spaceId, userId },
    ]);
  });

  it("is published by a role change, an end of membership and a reactivation", async () => {
    const spaceId = await newSpace();
    const owner = await newUser();
    const member = await newUser();
    await signalsOf((client) => insertSpaceOwnerMembership(client, spaceId, owner));
    expect(await signalsOf((client) => activateMembership(client, spaceId, member, "editor"))).toEqual([
      { spaceId, userId: member },
    ]);
    expect(await signalsOf((client) => setMembershipRole(client, spaceId, member, "viewer"))).toEqual([
      { spaceId, userId: member },
    ]);
    expect(await signalsOf((client) => endMembership(client, spaceId, member, "removed"))).toEqual([
      { spaceId, userId: member },
    ]);
    expect(await signalsOf((client) => activateMembership(client, spaceId, member, "viewer"))).toEqual([
      { spaceId, userId: member },
    ]);
  });

  it("is not published for an activation that changes nothing", async () => {
    const spaceId = await newSpace();
    const member = await newUser();
    await signalsOf((client) => activateMembership(client, spaceId, member, "editor"));
    expect(await signalsOf((client) => activateMembership(client, spaceId, member, "viewer"))).toEqual([]);
  });

  it("is published for every membership of the user a removal from spaces ends, and for none it leaves", async () => {
    const [first, second] = [await newSpace(), await newSpace()];
    const owner = await newUser();
    const member = await newUser();
    await signalsOf(async (client) => {
      await insertSpaceOwnerMembership(client, first, owner);
      await insertSpaceOwnerMembership(client, second, owner);
      await activateMembership(client, first, member, "editor");
      await activateMembership(client, second, member, "viewer");
    });
    const signals = await signalsOf((client) => removeUserFromSpaces(client, member, async () => {}));
    expect(signals).toHaveLength(2);
    expect(signals).toEqual(
      expect.arrayContaining([
        { spaceId: first, userId: member },
        { spaceId: second, userId: member },
      ]),
    );
  });

  it("is published for each membership an erasure deletes", async () => {
    const spaceId = await newSpace();
    const owner = await newUser();
    const member = await newUser();
    await signalsOf(async (client) => {
      await insertSpaceOwnerMembership(client, spaceId, owner);
      await activateMembership(client, spaceId, member, "editor");
    });
    // The member's membership of their personal tenant goes with it and is signalled alike.
    const erased = await signalsOf((client) => deleteUserMemberships(client, member));
    expect(erased).toHaveLength(2);
    expect(erased).toContainEqual({ spaceId, userId: member });
    expect(erased.every((signal) => signal.userId === member)).toBe(true);
    expect(await signalsOf((client) => deleteTenantMemberships(client, spaceId))).toEqual([{ spaceId, userId: owner }]);
  });

  it("is published for each active member when a provisioning space becomes active", async () => {
    const spaceId = await newSpace("provisioning");
    const owner = await newUser();
    const left = await newUser();
    await signalsOf(async (client) => {
      await insertSpaceOwnerMembership(client, spaceId, owner);
      await activateMembership(client, spaceId, left, "editor");
      await endMembership(client, spaceId, left, "left");
    });
    expect(await signalsOf((client) => publishSpaceActivated(client, spaceId))).toEqual([{ spaceId, userId: owner }]);
  });

  it("is published for the account of an invited address, and for no address without one", async () => {
    const spaceId = await newSpace();
    const userId = await newUser();
    const { rows } = await adminPool.query<{ email: string }>("SELECT email FROM users WHERE id = $1", [userId]);
    const emails = [rows[0]?.email ?? "", `${randomUUID()}@example.test`];
    const publish = (client: PoolClient) => publishInvitationsChanged(client, spaceId, emails);
    expect(await signalsOf(publish)).toEqual([{ spaceId, userId }]);
    expect(await signalsOf(publish, "ROLLBACK")).toEqual([]);
  });

  it("is not delivered when the transaction rolls back", async () => {
    const spaceId = await newSpace();
    const userId = await newUser();
    expect(await signalsOf((client) => insertSpaceOwnerMembership(client, spaceId, userId), "ROLLBACK")).toEqual([]);
  });
});
