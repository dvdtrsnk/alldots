import { describe, expect, it } from "vitest";
import { SPACE_FAILURE_CODES, SpaceOperationError, createSpaceOperations } from "../spaceOperations.js";
import type { SpaceOperations } from "../spaceOperations.js";

const SPACE = {
  id: "0d0b2f55-8f7f-4a6f-9c2e-0a5a1d7f3c11",
  role: "owner",
  timezone: "Europe/Prague",
  name: "Home",
  locale: "cs",
  color: null,
  icon: null,
};
const MEMBER = {
  userId: "6c1f6a0e-3b57-4d3e-9a54-0f8f0a3b7d21",
  displayName: null,
  email: "alex@example.test",
  role: "editor",
  state: "active",
};
const PENDING = {
  id: "inv-1",
  email: "new@example.test",
  role: "viewer",
  createdAt: "2026-12-01T10:00:00.000Z",
  expiresAt: "2026-12-15T10:00:00.000Z",
};
const EXPORT = {
  id: "export-1",
  status: "pending",
  createdAt: "2026-12-10T08:00:00.000Z",
  completedAt: null,
  expiresAt: null,
  byteSize: null,
};
const OWN_INVITATION = {
  id: "inv-2",
  spaceName: "Family",
  inviterName: "Sam",
  role: "editor",
  createdAt: "2026-12-01T10:00:00.000Z",
  expiresAt: "2026-12-15T10:00:00.000Z",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function recording(response: () => Response) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const operations = createSpaceOperations({
    baseUrl: "/api/",
    fetchImpl: async (input, init) => {
      calls.push({ url: String(input), init });
      return response();
    },
  });
  return { operations, calls };
}

function failingWith(response: () => Response) {
  return createSpaceOperations({ baseUrl: "/api", fetchImpl: async () => response() });
}

const ID = "a b/c";
const ENCODED = "a%20b%2Fc";

interface RouteCase {
  name: string;
  call: (operations: SpaceOperations) => Promise<unknown>;
  method: string;
  url: string;
  body: unknown;
  answer: unknown;
  status?: number;
  result: unknown;
}

const ROUTES: RouteCase[] = [
  {
    name: "listSpaces",
    call: (o) => o.listSpaces(),
    method: "GET",
    url: "/api/spaces",
    body: undefined,
    answer: { spaces: [SPACE] },
    result: [SPACE],
  },
  {
    name: "createSpace",
    call: (o) => o.createSpace("Home"),
    method: "POST",
    url: "/api/spaces",
    body: { name: "Home" },
    answer: { space: SPACE },
    status: 201,
    result: SPACE,
  },
  {
    name: "updateSpace",
    call: (o) => o.updateSpace(ID, { name: "New", timezone: "Europe/Berlin", locale: "en" }),
    method: "PATCH",
    url: `/api/spaces/${ENCODED}`,
    body: { name: "New", timezone: "Europe/Berlin", locale: "en" },
    answer: { space: SPACE },
    result: SPACE,
  },
  {
    name: "deleteSpace",
    call: (o) => o.deleteSpace(ID, "Home"),
    method: "DELETE",
    url: `/api/spaces/${ENCODED}`,
    body: { name: "Home" },
    answer: { ok: true },
    result: undefined,
  },
  {
    name: "listMembers",
    call: (o) => o.listMembers(ID),
    method: "GET",
    url: `/api/spaces/${ENCODED}/members`,
    body: undefined,
    answer: { members: [MEMBER] },
    result: [MEMBER],
  },
  {
    name: "inviteMember",
    call: (o) => o.inviteMember(ID, "new@example.test", "viewer"),
    method: "POST",
    url: `/api/spaces/${ENCODED}/invitations`,
    body: { email: "new@example.test", role: "viewer" },
    answer: { ok: true },
    status: 202,
    result: undefined,
  },
  {
    name: "listInvitations",
    call: (o) => o.listInvitations(ID),
    method: "GET",
    url: `/api/spaces/${ENCODED}/invitations`,
    body: undefined,
    answer: { invitations: [PENDING] },
    result: [PENDING],
  },
  {
    name: "revokeInvitation",
    call: (o) => o.revokeInvitation(ID, ID),
    method: "POST",
    url: `/api/spaces/${ENCODED}/invitations/${ENCODED}/revoke`,
    body: undefined,
    answer: { ok: true },
    result: undefined,
  },
  {
    name: "changeMemberRole",
    call: (o) => o.changeMemberRole(ID, ID, "viewer"),
    method: "PATCH",
    url: `/api/spaces/${ENCODED}/members/${ENCODED}`,
    body: { role: "viewer" },
    answer: { ok: true },
    result: undefined,
  },
  {
    name: "removeMember",
    call: (o) => o.removeMember(ID, ID),
    method: "POST",
    url: `/api/spaces/${ENCODED}/members/${ENCODED}/remove`,
    body: undefined,
    answer: { ok: true },
    result: undefined,
  },
  {
    name: "transferOwnership",
    call: (o) => o.transferOwnership(ID, "user-2"),
    method: "POST",
    url: `/api/spaces/${ENCODED}/ownership`,
    body: { userId: "user-2" },
    answer: { ok: true },
    result: undefined,
  },
  {
    name: "leaveSpace",
    call: (o) => o.leaveSpace(ID),
    method: "POST",
    url: `/api/spaces/${ENCODED}/leave`,
    body: undefined,
    answer: { ok: true },
    result: undefined,
  },
  {
    name: "listOwnInvitations",
    call: (o) => o.listOwnInvitations(),
    method: "GET",
    url: "/api/space-invitations",
    body: undefined,
    answer: { invitations: [OWN_INVITATION] },
    result: [OWN_INVITATION],
  },
  {
    name: "acceptInvitation",
    call: (o) => o.acceptInvitation(ID),
    method: "POST",
    url: `/api/space-invitations/${ENCODED}/accept`,
    body: undefined,
    answer: { ok: true },
    result: undefined,
  },
  {
    name: "declineInvitation",
    call: (o) => o.declineInvitation(ID),
    method: "POST",
    url: `/api/space-invitations/${ENCODED}/decline`,
    body: undefined,
    answer: { ok: true },
    result: undefined,
  },
  {
    name: "feedLinkStatus",
    call: (o) => o.feedLinkStatus(ID),
    method: "GET",
    url: `/api/spaces/${ENCODED}/api/calendar/feed-link`,
    body: undefined,
    answer: { active: true, createdAt: "2026-12-01T10:00:00.000Z" },
    result: { active: true, createdAt: "2026-12-01T10:00:00.000Z" },
  },
  {
    name: "feedLinkStatus of a member with no link",
    call: (o) => o.feedLinkStatus(ID),
    method: "GET",
    url: `/api/spaces/${ENCODED}/api/calendar/feed-link`,
    body: undefined,
    answer: { active: false, createdAt: null },
    result: { active: false, createdAt: null },
  },
  {
    name: "replaceFeedLink",
    call: (o) => o.replaceFeedLink(ID),
    method: "POST",
    url: `/api/spaces/${ENCODED}/api/calendar/feed-link`,
    body: undefined,
    answer: { path: "/api/calendar/feeds/token", createdAt: "2026-12-10T08:00:00.000Z" },
    result: { path: "/api/calendar/feeds/token", createdAt: "2026-12-10T08:00:00.000Z" },
  },
  {
    name: "listExports",
    call: (o) => o.listExports(ID),
    method: "GET",
    url: `/api/spaces/${ENCODED}/api/account/exports`,
    body: undefined,
    answer: { exports: [EXPORT] },
    result: [EXPORT],
  },
  {
    name: "requestExport",
    call: (o) => o.requestExport(ID),
    method: "POST",
    url: `/api/spaces/${ENCODED}/api/account/exports`,
    body: undefined,
    answer: { export: EXPORT },
    status: 202,
    result: EXPORT,
  },
];

describe("space operations: routes", () => {
  it.each(ROUTES)("$name sends its request and parses the answer", async (route) => {
    const { operations, calls } = recording(() => jsonResponse(route.answer, route.status ?? 200));

    await expect(route.call(operations)).resolves.toEqual(route.result);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(route.url);
    expect(calls[0]!.init?.method).toBe(route.method);
    expect(calls[0]!.init?.credentials).toBe("same-origin");
    if (route.body === undefined) {
      expect(calls[0]!.init?.body).toBeUndefined();
    } else {
      expect(JSON.parse(String(calls[0]!.init?.body))).toEqual(route.body);
    }
  });

  it.each(ROUTES)("$name treats an answer of the wrong shape as a retryable failure", async (route) => {
    const operations = failingWith(() => jsonResponse({ unexpected: true }));

    await expect(route.call(operations)).rejects.toMatchObject({ kind: "retryable" });
  });
});

describe("space operations: revoking a feed link", () => {
  it("sends a DELETE and accepts an answer with no body", async () => {
    const { operations, calls } = recording(() => new Response(null, { status: 204 }));

    await expect(operations.revokeFeedLink(ID)).resolves.toBeUndefined();

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`/api/spaces/${ENCODED}/api/calendar/feed-link`);
    expect(calls[0]!.init?.method).toBe("DELETE");
    expect(calls[0]!.init?.credentials).toBe("same-origin");
    expect(calls[0]!.init?.body).toBeUndefined();
  });

  it("rejects with the space refusal when the server refuses", async () => {
    const operations = failingWith(() => jsonResponse({ error: { code: "not_found" } }, 404));

    await expect(operations.revokeFeedLink(ID)).rejects.toBeInstanceOf(SpaceOperationError);
  });
});

describe("space operations: the download of an export", () => {
  it("encodes both ids and makes no request", () => {
    const { operations, calls } = recording(() => jsonResponse({}));

    expect(operations.exportDownloadUrl(ID, "e 1")).toBe(`/api/spaces/${ENCODED}/api/account/exports/e%201/download`);
    expect(calls).toHaveLength(0);
  });
});

describe("space operations: refusals", () => {
  const STATUS_OF: Record<(typeof SPACE_FAILURE_CODES)[number], number> = {
    space_owner_required: 403,
    space_owner_cannot_leave: 409,
    space_member_is_owner: 409,
    rate_limited: 429,
    validation_failed: 400,
    not_found: 404,
  };

  it.each(SPACE_FAILURE_CODES)("a %s answer rejects with a SpaceOperationError carrying that code", async (code) => {
    const operations = failingWith(() => jsonResponse({ error: { code } }, STATUS_OF[code]));

    const error = await operations.leaveSpace("space-1").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SpaceOperationError);
    expect(error).toMatchObject({ code, status: STATUS_OF[code], message: code });
  });

  it.each([
    ["not_found", "unavailable"],
    ["space_owner_required", "unavailable"],
    ["rate_limited", "retryable"],
  ] as const)("a %s answer is %s", async (code, kind) => {
    const operations = failingWith(() => jsonResponse({ error: { code } }, STATUS_OF[code]));

    await expect(operations.listSpaces()).rejects.toMatchObject({ kind });
  });

  it("an unnamed code is a plain OperationError carrying the code", async () => {
    const operations = failingWith(() => jsonResponse({ error: { code: "internal_error" } }, 500));

    const error = await operations.listSpaces().catch((caught: unknown) => caught);

    expect(error).not.toBeInstanceOf(SpaceOperationError);
    expect(error).toMatchObject({ kind: "retryable", status: 500, message: "internal_error" });
  });

  it("an error body that is not the envelope falls back to the status message", async () => {
    const operations = failingWith(() => new Response("<html>Bad gateway</html>", { status: 502 }));

    await expect(operations.listSpaces()).rejects.toMatchObject({
      kind: "retryable",
      status: 502,
      message: "Request to /spaces failed with 502",
    });
  });

  it("a network failure rejects as retryable", async () => {
    const operations = createSpaceOperations({
      baseUrl: "/api",
      fetchImpl: async () => {
        throw new TypeError("Failed to fetch");
      },
    });

    await expect(operations.listSpaces()).rejects.toMatchObject({ kind: "retryable", message: "Failed to fetch" });
  });
});
