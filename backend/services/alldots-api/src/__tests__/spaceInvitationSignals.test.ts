// The frame `spaces` tells an account that its list of invitations changed, and no other account is told of one.
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { RawData, WebSocket } from "ws";
import { MEMBERSHIP_CHANNEL } from "@alldots/data";
import { endShare, shareWithEditor } from "@alldots/data/testSupport/projectReturnFixtures";
import { movedItemsHarness, type Person } from "./movedItemsHarness.js";

const frameType = z.object({ type: z.string() });
const offers = z.object({ invitations: z.array(z.object({ id: z.string(), role: z.string() })) });

describe("the frame of a changed invitation", () => {
  const harness = movedItemsHarness();
  const { newPerson, newProject, call, socketOf } = harness;
  const adminPool = () => harness.adminPool;
  const runtimePool = () => harness.runtimePool;

  /** An open socket of `person`, with the number of frames `spaces` it has had. */
  async function connect(person: Person) {
    const socket: WebSocket = socketOf(person);
    let seen = 0;
    socket.on("message", (data: RawData, isBinary: boolean) => {
      if (isBinary || !Buffer.isBuffer(data)) return;
      if (frameType.parse(JSON.parse(data.toString())).type === "spaces") seen += 1;
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    return { userId: person.userId, seen: () => seen, reset: () => (seen = 0), close: () => socket.close() };
  }

  type Device = Awaited<ReturnType<typeof connect>>;

  const told = (device: Device) => vi.waitFor(() => expect(device.seen()).toBeGreaterThan(0), { timeout: 20_000 });

  /** Fails when a device had a frame: each gets one signal of its own, and that frame must be its only one. */
  async function toldNothing(...devices: Device[]) {
    for (const device of devices) {
      await adminPool().query("SELECT pg_notify($1, $2)", [
        MEMBERSHIP_CHANNEL,
        JSON.stringify({ spaceId: randomUUID(), userId: device.userId }),
      ]);
      await told(device);
      expect(device.seen()).toBe(1);
      device.reset();
    }
  }

  const emailOf = async (person: Person) =>
    z
      .object({ email: z.string() })
      .parse((await adminPool().query("SELECT email FROM users WHERE id = $1", [person.userId])).rows[0]).email;

  const offered = async (person: Person) =>
    offers.parse((await call(person, "GET", "/api/space-invitations")).body).invitations;

  /** A shared project of an owner, a guest who is no member of it yet, and the open sockets of both. */
  async function world() {
    const [owner, guest] = [await newPerson(), await newPerson()];
    const project = await newProject(owner);
    const shared = await shareWithEditor(adminPool(), runtimePool(), owner, project.id);
    const space = `/api/spaces/${shared.spaceId}`;
    const email = await emailOf(guest);
    const invite = (role: string, to = email) => call(owner, "POST", `${space}/invitations`, { email: to, role });
    const [ownerDevice, guestDevice] = [await connect(owner), await connect(guest)];
    return { owner, guest, project, space, invite, ownerDevice, guestDevice };
  }

  type World = Awaited<ReturnType<typeof world>>;

  const invitationId = async ({ guest }: World) => (await offered(guest))[0]?.id;

  it.each<[string, boolean, (w: World) => Promise<unknown>, string[]]>([
    ["an invitation", false, (w) => w.invite("editor"), ["editor"]],
    ["the same invitation with another role", true, (w) => w.invite("viewer"), ["viewer"]],
    [
      "a revocation",
      true,
      async (w) => call(w.owner, "POST", `${w.space}/invitations/${await invitationId(w)}/revoke`, {}),
      [],
    ],
    [
      "a decline",
      true,
      async (w) => call(w.guest, "POST", `/api/space-invitations/${await invitationId(w)}/decline`, {}),
      [],
    ],
    ["the start of the sharing's end", true, (w) => endShare(runtimePool(), w.owner, w.project.id), []],
  ])("tells the invited account alone of %s", async (_name, invited, write, after) => {
    const w = await world();
    if (invited) {
      await w.invite("editor");
      await told(w.guestDevice);
      await toldNothing(w.ownerDevice);
    }
    w.guestDevice.reset();
    await write(w);
    await told(w.guestDevice);
    expect((await offered(w.guest)).map((invitation) => invitation.role)).toEqual(after);
    await toldNothing(w.ownerDevice);
  });

  it("tells the invited account when a space with an open invitation is deleted", async () => {
    const [owner, guest] = [await newPerson(), await newPerson()];
    const made = await call(owner, "POST", "/api/spaces", { name: "Allotment" });
    const { id } = z.object({ space: z.object({ id: z.string() }) }).parse(made.body).space;
    await call(owner, "POST", `/api/spaces/${id}/invitations`, { email: await emailOf(guest), role: "editor" });
    const guestDevice = await connect(guest);

    expect((await call(owner, "DELETE", `/api/spaces/${id}`, { name: "Allotment" })).status).toBeLessThan(300);

    await told(guestDevice);
    expect(await offered(guest)).toEqual([]);
  });

  it("tells the account's other device of an acceptance", async () => {
    const w = await world();
    await w.invite("editor");
    await told(w.guestDevice);
    const other = await connect(w.guest);

    await call(w.guest, "POST", `/api/space-invitations/${await invitationId(w)}/accept`, {});

    await told(other);
    expect(await offered(w.guest)).toEqual([]);
  });

  it("tells nobody of an address without an account, or of a refused invitation", async () => {
    const w = await world();
    const known = await w.invite("editor");
    await told(w.guestDevice);
    w.guestDevice.reset();
    await toldNothing(w.ownerDevice);

    const unknown = await w.invite("editor", `${randomUUID()}@example.test`);
    expect([unknown.status, unknown.body]).toEqual([known.status, known.body]);
    expect((await w.invite("owner")).status).toBe(400);

    await toldNothing(w.ownerDevice, w.guestDevice);
  });
});
