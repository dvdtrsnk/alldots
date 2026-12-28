import { describe, expect, it } from "vitest";
import {
  SHARED_PROJECT_FAILURE_CODES,
  SharedProjectOperationError,
  createSharedProjectOperations,
  type SharedProjectOperations,
} from "../sharedProjectOperations.js";

const SPACE = {
  id: "space-1",
  role: "editor",
  timezone: "Europe/Prague",
  name: "Cottage repair",
  locale: "cs",
  color: null,
  icon: null,
  project: { id: "project-1", name: "Cottage repair" },
};
const EXPORT = {
  id: "export-1",
  status: "pending",
  createdAt: "2026-12-10T08:00:00.000Z",
  completedAt: null,
  expiresAt: null,
  byteSize: null,
};
const INVITATION = {
  id: "inv-1",
  project: { id: "project-1", name: "Cottage repair" },
  inviterName: "Sam",
  role: "editor",
  createdAt: "2026-12-01T10:00:00.000Z",
  expiresAt: "2026-12-15T10:00:00.000Z",
};
const SHARING = {
  projectId: "project-1",
  rootProjectId: "project-1",
  rootProjectName: "Cottage repair",
  state: "ending",
  role: "owner",
  spaceId: "space-1",
  progress: { bytesDone: 0, bytesTotal: 10 },
  failure: null,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function recording(response: () => Response) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const operations = createSharedProjectOperations({
    baseUrl: "/api/",
    fetchImpl: async (input, init) => {
      calls.push({ url: String(input), init });
      return response();
    },
  });
  return { operations, calls };
}

function failingWith(response: () => Response) {
  return createSharedProjectOperations({ baseUrl: "/api", fetchImpl: async () => response() });
}

const ID = "a b/c";
const ENCODED = "a%20b%2Fc";

interface RouteCase {
  name: string;
  call: (operations: SharedProjectOperations) => Promise<unknown>;
  method: string;
  url: string;
  body: unknown;
  answer: unknown;
  status?: number;
  result: unknown;
}

const ROUTES: RouteCase[] = [
  {
    name: "listSharedProjects",
    call: (o) => o.listSharedProjects(),
    method: "GET",
    url: "/api/spaces",
    body: undefined,
    answer: { spaces: [SPACE] },
    result: [{ spaceId: "space-1", projectId: "project-1", name: "Cottage repair", role: "editor" }],
  },
  {
    name: "listMembers, with an address the server leaves out",
    call: (o) => o.listMembers(ID),
    method: "GET",
    url: `/api/spaces/${ENCODED}/members`,
    body: undefined,
    answer: { members: [{ userId: "u-1", displayName: null, email: null, role: "viewer", state: "left" }] },
    result: [{ userId: "u-1", state: "left" }],
  },
  {
    name: "sharingState",
    call: (o) => o.sharingState(ID),
    method: "GET",
    url: `/api/projects/${ENCODED}/sharing`,
    body: undefined,
    answer: { sharing: SHARING },
    result: "ending",
  },
  {
    name: "endSharing",
    call: (o) => o.endSharing(ID),
    method: "POST",
    url: `/api/projects/${ENCODED}/sharing/end`,
    body: { trash: false },
    answer: { sharing: SHARING },
    status: 202,
    result: "ending",
  },
  {
    name: "leaveProject",
    call: (o) => o.leaveProject(ID),
    method: "POST",
    url: `/api/spaces/${ENCODED}/leave`,
    body: undefined,
    answer: { ok: true },
    result: undefined,
  },
  {
    name: "listInvitations",
    call: (o) => o.listInvitations(),
    method: "GET",
    url: "/api/space-invitations",
    body: undefined,
    answer: { invitations: [INVITATION] },
    result: [INVITATION],
  },
  {
    name: "acceptInvitation",
    call: (o) => o.acceptInvitation(ID),
    method: "POST",
    url: `/api/space-invitations/${ENCODED}/accept`,
    body: undefined,
    answer: { ok: true, spaceId: "space-1", project: null },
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

describe("shared project operations: routes", () => {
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

describe("shared project operations: entries without a project", () => {
  it("leaves out an entry of the list whose project is null and one without the field, and keeps the others", async () => {
    const byHand = { ...SPACE, id: "space-null", project: null };
    const { project: _project, ...unnamed } = { ...SPACE, id: "space-absent" };
    const second = { ...SPACE, id: "space-2", role: "owner", project: { id: "project-2", name: "Trip" } };
    const operations = failingWith(() => jsonResponse({ spaces: [byHand, SPACE, unnamed, second] }));

    await expect(operations.listSharedProjects()).resolves.toEqual([
      { spaceId: "space-1", projectId: "project-1", name: "Cottage repair", role: "editor" },
      { spaceId: "space-2", projectId: "project-2", name: "Trip", role: "owner" },
    ]);
  });

  it("leaves out an invitation whose project is null", async () => {
    const operations = failingWith(() =>
      jsonResponse({ invitations: [{ ...INVITATION, id: "inv-null", project: null }, INVITATION] }),
    );

    await expect(operations.listInvitations()).resolves.toEqual([INVITATION]);
  });

  it("fails on an invitation without the project field", async () => {
    const { project: _project, ...incomplete } = INVITATION;
    const operations = failingWith(() => jsonResponse({ invitations: [incomplete] }));

    await expect(operations.listInvitations()).rejects.toMatchObject({ kind: "retryable" });
  });
});

describe("shared project operations: the download of an export", () => {
  it("encodes both ids and makes no request", () => {
    const { operations, calls } = recording(() => jsonResponse({}));

    expect(operations.exportDownloadUrl(ID, "e 1")).toBe(`/api/spaces/${ENCODED}/api/account/exports/e%201/download`);
    expect(calls).toHaveLength(0);
  });
});

describe("shared project operations: refusals", () => {
  const REFUSALS: Record<(typeof SHARED_PROJECT_FAILURE_CODES)[number], { status: number; kind: string }> = {
    not_found: { status: 404, kind: "unavailable" },
    space_owner_required: { status: 403, kind: "unavailable" },
    space_owner_cannot_leave: { status: 409, kind: "retryable" },
    project_not_shared: { status: 409, kind: "retryable" },
    project_transfer_running: { status: 409, kind: "retryable" },
    rate_limited: { status: 429, kind: "retryable" },
  };

  it.each(SHARED_PROJECT_FAILURE_CODES)("a %s answer rejects with a typed error carrying that code", async (code) => {
    const { status, kind } = REFUSALS[code];
    const operations = failingWith(() => jsonResponse({ error: { code } }, status));

    const error = await operations.leaveProject("space-1").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SharedProjectOperationError);
    expect(error).toMatchObject({ code, status, kind, message: code });
  });

  it("an unnamed code is a plain OperationError carrying the code", async () => {
    const operations = failingWith(() => jsonResponse({ error: { code: "internal_error" } }, 500));

    const error = await operations.listSharedProjects().catch((caught: unknown) => caught);

    expect(error).not.toBeInstanceOf(SharedProjectOperationError);
    expect(error).toMatchObject({ kind: "retryable", status: 500, message: "internal_error" });
  });

  it("an error body that is not the envelope falls back to the status message", async () => {
    const operations = failingWith(() => new Response("<html>Bad gateway</html>", { status: 502 }));

    await expect(operations.listSharedProjects()).rejects.toMatchObject({
      kind: "retryable",
      status: 502,
      message: "Request to /spaces failed with 502",
    });
  });

  it("a network failure rejects as retryable", async () => {
    const operations = createSharedProjectOperations({
      baseUrl: "/api",
      fetchImpl: async () => {
        throw new TypeError("Failed to fetch");
      },
    });

    await expect(operations.listSharedProjects()).rejects.toMatchObject({
      kind: "retryable",
      message: "Failed to fetch",
    });
  });
});
