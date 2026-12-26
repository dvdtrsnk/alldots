// An account is told when the list of its spaces or of its invitations changes, and no other account is.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MEMBERSHIP_CHANNEL, parseMembershipSignal } from "@alldots/data";
import { endShare, shareWithEditor } from "@alldots/data/testSupport/projectReturnFixtures";
import { movedItemsHarness, type Person } from "./movedItemsHarness.js";

describe("the signal of a changed invitation", () => {
  const { harness, newPerson, newProject, call } = movedItemsHarness();

  /** The users the writes of `write` signal. */
  async function signalled(write: () => Promise<unknown>): Promise<string[]> {
    const listener = await harness.adminPool.connect();
    const users: string[] = [];
    const marker = randomUUID();
    const arrived = new Promise<void>((resolve) => {
      listener.on("notification", (message) => {
        if (message.payload === marker) resolve();
        else users.push(parseMembershipSignal(message.payload ?? "")?.userId ?? "");
      });
    });
    try {
      await listener.query(`LISTEN ${MEMBERSHIP_CHANNEL}`);
      await write();
      // Notifications arrive in commit order, so every signal of the write is read before the marker.
      await harness.adminPool.query("SELECT pg_notify($1, $2)", [MEMBERSHIP_CHANNEL, marker]);
      await arrived;
      return users;
    } finally {
      await listener.query("UNLISTEN *");
      listener.release();
    }
  }

  const emailOf = async (person: Person) =>
    z
      .object({ email: z.string() })
      .parse((await harness.adminPool.query("SELECT email FROM users WHERE id = $1", [person.userId])).rows[0]).email;

  it("reaches the invited account on every change of its invitations and spaces, and nobody else", async () => {
    const [owner, guest, stranger] = [await newPerson(), await newPerson(), await newPerson()];
    const project = await newProject(owner);
    const shared = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, project.id);
    const space = `/api/spaces/${shared.spaceId}`;
    const email = await emailOf(guest);
    const invite = (role: string, to = email) => call(owner, "POST", `${space}/invitations`, { email: to, role });
    const invitationId = async () =>
      z.object({ id: z.string() }).parse(
        (
          await harness.adminPool.query(
            `SELECT id FROM space_invitations WHERE tenant_id = $1 AND email = $2
              AND accepted_at IS NULL AND declined_at IS NULL AND revoked_at IS NULL`,
            [shared.spaceId, email],
          )
        ).rows[0],
      ).id;
    const answer = async (how: "accept" | "decline") =>
      call(guest, "POST", `/api/space-invitations/${await invitationId()}/${how}`, {});

    const writes: [string, () => Promise<{ status: number }>][] = [
      ["invite", () => invite("editor")],
      ["repeated invite with another role", () => invite("viewer")],
      ["rename while invited", () => call(owner, "PATCH", space, { name: "Orchard" })],
      ["revoke", async () => call(owner, "POST", `${space}/invitations/${await invitationId()}/revoke`, {})],
      ["invite again", () => invite("editor")],
      ["decline", () => answer("decline")],
      ["invite after a decline", () => invite("editor")],
      ["accept", () => answer("accept")],
      ["rename as a member", () => call(owner, "PATCH", space, { name: "Garden" })],
    ];
    for (const [name, write] of writes) {
      let status = 0;
      const users = await signalled(async () => ({ status } = await write()));
      expect([name, status < 300, users.includes(guest.userId), users.includes(stranger.userId)]).toEqual([
        name,
        true,
        true,
        false,
      ]);
    }

    const unknown = await invite("editor", `${randomUUID()}@example.test`);
    expect(unknown.status).toBe((await invite("editor", await emailOf(stranger))).status);
    expect(await signalled(() => invite("editor", `${randomUUID()}@example.test`))).toEqual([]);

    const ending = await signalled(() => endShare(harness.runtimePool, owner, project.id));
    expect(ending).toContain(stranger.userId);
  });
});
