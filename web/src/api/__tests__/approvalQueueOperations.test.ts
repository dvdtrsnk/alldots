import { describe, expect, it } from "vitest";
import { OperationError, toOperationError } from "../genericOperations.js";
import { createApprovalQueueOperations } from "../approvalQueueOperations.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeRawRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "req-1",
    toolName: "send_email",
    riskClass: "high",
    requestedAt: "2026-09-01T12:00:00.000Z",
    safeSummary: { kind: "mcpInvoke", mcpToolRegistrationId: "reg-1", mcpServerItemId: "server-1", argKeys: ["to"] },
    agentRunId: "run-1",
    projectItemId: "project-1",
    projectName: "Acme project",
    ...overrides,
  };
}

/** Answers the caller's shared projects with none, and every other request with `answer`. */
function alone(answer: () => Response): typeof fetch {
  return async (input) => (String(input) === "/api/spaces" ? jsonResponse({ spaces: [] }) : answer());
}

function sharedProject(id: string, name: string, role: "owner" | "editor" = "owner") {
  return { id, role, project: { id: `project-${id}`, name } };
}

/** `answers` by the URL of the request; a request without one fails the test. */
function byUrl(answers: Record<string, () => Response>): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    fetchImpl: async (input) => {
      calls.push(String(input));
      const answer = answers[String(input)];
      if (!answer) throw new Error(`Unexpected request ${String(input)}`);
      return answer();
    },
  };
}

describe("approval queue operations", () => {
  it("lists rows and parses them", async () => {
    const operations = createApprovalQueueOperations({
      baseUrl: "/api",
      fetchImpl: alone(() => jsonResponse({ rows: [makeRawRow()] })),
    });

    const { entries } = await operations.listApprovalRequests();

    expect(entries).toEqual([{ kind: "ok", row: { ...makeRawRow(), spaceId: null } }]);
  });

  it("parses a generic-operation-originated row (issue #220), never as malformed", async () => {
    const operations = createApprovalQueueOperations({
      baseUrl: "/api",
      fetchImpl: alone(() =>
        jsonResponse({
          rows: [
            makeRawRow({
              toolName: "item.delete",
              safeSummary: { kind: "genericOperation", operationName: "item.delete", argKeys: ["itemId"] },
            }),
          ],
        }),
      ),
    });

    const { entries } = await operations.listApprovalRequests();

    expect(entries).toEqual([
      {
        kind: "ok",
        row: {
          ...makeRawRow({
            toolName: "item.delete",
            safeSummary: { kind: "genericOperation", operationName: "item.delete", argKeys: ["itemId"] },
          }),
          spaceId: null,
        },
      },
    ]);
  });

  it("degrades a single malformed row to a placeholder, keeping the rest of the list", async () => {
    const operations = createApprovalQueueOperations({
      baseUrl: "/api",
      fetchImpl: alone(() => jsonResponse({ rows: [{ id: "bad-1", toolName: 42 }, makeRawRow({ id: "req-2" })] })),
    });

    const { entries } = await operations.listApprovalRequests();

    expect(entries[1]).toEqual({ kind: "malformed", row: { id: "bad-1", raw: { id: "bad-1", toolName: 42 } } });
    expect(entries[0]).toMatchObject({ kind: "ok", row: { id: "req-2" } });
  });

  it("extracts a null id when a malformed row's id itself isn't a string", async () => {
    const operations = createApprovalQueueOperations({
      baseUrl: "/api",
      fetchImpl: alone(() => jsonResponse({ rows: [{ id: 123 }] })),
    });

    const { entries } = await operations.listApprovalRequests();

    expect(entries).toEqual([{ kind: "malformed", row: { id: null, raw: { id: 123 } } }]);
  });

  it("resolves an empty list when the body has an empty rows array", async () => {
    const operations = createApprovalQueueOperations({
      baseUrl: "/api",
      fetchImpl: alone(() => jsonResponse({ rows: [] })),
    });

    await expect(operations.listApprovalRequests()).resolves.toEqual({ entries: [], failedProjects: [] });
  });

  it("rejects with a retryable error, not a TypeError, when the body is null", async () => {
    const operations = createApprovalQueueOperations({
      baseUrl: "/api",
      fetchImpl: alone(() => jsonResponse(null)),
    });

    const error = await operations.listApprovalRequests().catch((caught: unknown) => caught);

    expect(error).not.toBeInstanceOf(TypeError);
    expect(toOperationError(error)).toMatchObject({ kind: "retryable" });
  });

  it("rejects with a retryable error, not a TypeError, when rows is not an array", async () => {
    const operations = createApprovalQueueOperations({
      baseUrl: "/api",
      fetchImpl: alone(() => jsonResponse({ rows: "nope" })),
    });

    const error = await operations.listApprovalRequests().catch((caught: unknown) => caught);

    expect(error).not.toBeInstanceOf(TypeError);
    expect(toOperationError(error)).toMatchObject({ kind: "retryable" });
  });

  it("sends a decision as a PATCH and validates the response", async () => {
    const calls: Array<{ url: string; method?: string; body: unknown }> = [];
    const operations = createApprovalQueueOperations({
      baseUrl: "/api",
      fetchImpl: async (input, init) => {
        calls.push({ url: String(input), method: init?.method, body: JSON.parse(String(init?.body)) });
        return jsonResponse({
          id: "req-1",
          status: "approved",
          decidedAt: "2026-09-01T12:05:00.000Z",
          decidedBy: "user-1",
        });
      },
    });

    const result = await operations.decideApprovalRequest({
      approvalRequestId: "req-1",
      spaceId: null,
      decision: "approved",
    });

    expect(calls[0]).toEqual({
      url: "/api/approval-requests/req-1",
      method: "PATCH",
      body: { decision: "approved" },
    });
    expect(result).toEqual({
      id: "req-1",
      status: "approved",
      decidedAt: "2026-09-01T12:05:00.000Z",
      decidedBy: "user-1",
    });
  });

  it("classifies a forbidden or missing resource as unavailable and a server error as retryable", async () => {
    const withStatus = (status: number) =>
      createApprovalQueueOperations({
        baseUrl: "/api",
        fetchImpl: alone(() => jsonResponse({}, status)),
      }).listApprovalRequests();

    await expect(withStatus(403)).rejects.toMatchObject({ kind: "unavailable" });
    await expect(withStatus(500)).rejects.toMatchObject({ kind: "retryable" });
  });

  it("classifies a transport failure as retryable", async () => {
    const operations = createApprovalQueueOperations({
      baseUrl: "/api",
      fetchImpl: async () => {
        throw new TypeError("Failed to fetch");
      },
    });

    await expect(operations.listApprovalRequests()).rejects.toBeInstanceOf(OperationError);
    await expect(operations.listApprovalRequests()).rejects.toMatchObject({ kind: "retryable" });
  });

  const at = (day: string) => `2026-09-${day}T12:00:00.000Z`;
  const rows = (...list: Array<[string, string]>) =>
    jsonResponse({ rows: list.map(([id, day]) => makeRawRow({ id, requestedAt: at(day), projectName: "Stale" })) });

  it("lists the person's and their owned shared projects' requests in one order, each with its space", async () => {
    const { fetchImpl, calls } = byUrl({
      "/api/spaces": () =>
        jsonResponse({
          spaces: [sharedProject("s1", "Garden"), sharedProject("s2", "Trip"), sharedProject("s3", "Guest", "editor")],
        }),
      "/api/approval-requests": () => rows(["mine", "03"]),
      "/api/spaces/s1/api/approval-requests": () => rows(["garden", "01"], ["garden-late", "05"]),
      "/api/spaces/s2/api/approval-requests": () => rows(["trip", "02"]),
    });

    const { entries, failedProjects } = await createApprovalQueueOperations({
      baseUrl: "/api",
      fetchImpl,
    }).listApprovalRequests();

    expect(
      entries.map((entry) => (entry.kind === "ok" ? [entry.row.id, entry.row.spaceId, entry.row.projectName] : entry)),
    ).toEqual([
      ["garden", "s1", "Garden"],
      ["trip", "s2", "Trip"],
      ["mine", null, "Stale"],
      ["garden-late", "s1", "Garden"],
    ]);
    expect(failedProjects).toEqual([]);
    expect(calls).not.toContain("/api/spaces/s3/api/approval-requests");
  });

  it("names a shared project that fails and lists the others", async () => {
    const { fetchImpl } = byUrl({
      "/api/spaces": () => jsonResponse({ spaces: [sharedProject("s1", "Garden"), sharedProject("s2", "Trip")] }),
      "/api/approval-requests": () => rows(["mine", "03"]),
      "/api/spaces/s1/api/approval-requests": () => jsonResponse({}, 500),
      "/api/spaces/s2/api/approval-requests": () => rows(["trip", "02"]),
    });

    const { entries, failedProjects } = await createApprovalQueueOperations({
      baseUrl: "/api",
      fetchImpl,
    }).listApprovalRequests();

    expect(entries.map((entry) => entry.row.id)).toEqual(["trip", "mine"]);
    expect(failedProjects).toEqual(["Garden"]);
  });

  it.each([
    ["the person's own requests", "/api/approval-requests"],
    ["their shared projects", "/api/spaces"],
  ])("fails when %s cannot be read", async (_label, failing) => {
    const { fetchImpl } = byUrl({
      "/api/spaces": () => jsonResponse({ spaces: [] }),
      "/api/approval-requests": () => rows(["mine", "03"]),
      [failing]: () => jsonResponse({}, 500),
    });

    await expect(
      createApprovalQueueOperations({ baseUrl: "/api", fetchImpl }).listApprovalRequests(),
    ).rejects.toMatchObject({ kind: "retryable" });
  });

  it("sends the decision of a shared project's request to its space", async () => {
    const url = "/api/spaces/s1/api/approval-requests/req-1";
    const { fetchImpl, calls } = byUrl({
      [url]: () => jsonResponse({ id: "req-1", status: "approved", decidedAt: at("03"), decidedBy: "user-1" }),
    });

    await createApprovalQueueOperations({ baseUrl: "/api", fetchImpl }).decideApprovalRequest({
      approvalRequestId: "req-1",
      spaceId: "s1",
      decision: "approved",
    });

    expect(calls).toEqual([url]);
  });
});
