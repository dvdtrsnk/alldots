import http, { type IncomingMessage, type Server, type ServerResponse } from "node:http";
import https from "node:https";
import net from "node:net";
import webpush, { WebPushError } from "web-push";
import { afterEach, describe, expect, it, vi } from "vitest";
import { allowLoopbackOutboundForTests } from "../../net/outboundAddressPolicy.js";
import { webPushTarget } from "../../testSupport/webPushSubscription.js";
import { sendWebPushDismiss, sendWebPushNotification } from "../webPushAdapter.js";
import type { NotificationPushPayload } from "../pushSenders.js";

/** A source without durable identity, so no collapse key. */
const NO_IDENTITY_SOURCE = {
  sourceTable: "project_heartbeats",
  sourceId: "heartbeat-1",
  kind: "heartbeat_error",
} as const;

const ENV_KEYS = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"] as const;
const originalEnv: Record<string, string | undefined> = {};
for (const key of ENV_KEYS) originalEnv[key] = process.env[key];

const vapid = webpush.generateVAPIDKeys();
const config = { publicKey: vapid.publicKey, privateKey: vapid.privateKey, subject: "mailto:ops@example.test" };

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

interface PushService {
  readonly requests: Array<{
    method: string | undefined;
    url: string | undefined;
    headers: IncomingMessage["headers"];
  }>;
  readonly closedResponses: Promise<void>;
}

/**
 * Serves the push service's replies over plain HTTP and routes the adapter's `https.request` to it, because a real
 * TLS server would need a certificate the adapter's agent does not trust.
 */
async function startPushService(respond: (res: ServerResponse) => void): Promise<PushService> {
  const requests: PushService["requests"] = [];
  let resolveClosed: () => void = () => undefined;
  const closedResponses = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  const server: Server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    res.on("close", resolveClosed);
    req.resume();
    respond(res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("push service has no port");
  const { port } = address;
  vi.spyOn(https, "request").mockImplementation((url, options, callback) => {
    const { pathname, search } = new URL(url);
    return http.request(
      { host: "127.0.0.1", port, path: `${pathname}${search}`, method: options.method, headers: options.headers },
      callback,
    );
  });
  return { requests, closedResponses };
}

function replyWithStatus(statusCode: number): (res: ServerResponse) => void {
  return (res) => {
    res.writeHead(statusCode);
    res.end();
  };
}

describe("sendWebPushNotification", () => {
  const target = webPushTarget("https://push.example/web-1");
  const payload = { notificationId: "notif-1", ...NO_IDENTITY_SOURCE, title: "Title", body: null, linkHref: null };

  it("resolves not-configured naming VAPID_PUBLIC_KEY when VAPID_* is unset, without building a request", async () => {
    for (const key of ENV_KEYS) delete process.env[key];
    const generateSpy = vi.spyOn(webpush, "generateRequestDetails");

    const result = await sendWebPushNotification(target, payload);

    expect(result).toEqual({ outcome: "not-configured", reason: expect.stringMatching(/VAPID_PUBLIC_KEY/) });
    expect(generateSpy).not.toHaveBeenCalled();
  });

  it("posts one encrypted, VAPID-signed message to the endpoint and resolves delivered on a 2xx", async () => {
    const service = await startPushService(replyWithStatus(201));

    const result = await sendWebPushNotification(target, payload, config);

    expect(result).toEqual({ outcome: "delivered" });
    expect(service.requests).toHaveLength(1);
    expect(service.requests[0]).toMatchObject({
      method: "POST",
      url: "/web-1",
      headers: { "content-encoding": "aes128gcm", authorization: expect.stringMatching(/^vapid /) },
    });
  });

  it.each([
    { status: 404, outcome: "permanent-failure" },
    { status: 410, outcome: "permanent-failure" },
    { status: 429, outcome: "transient-failure" },
    { status: 503, outcome: "transient-failure" },
  ])("maps a $status answer to $outcome with the WebPushError the caller stores", async ({ status, outcome }) => {
    await startPushService(replyWithStatus(status));

    const result = await sendWebPushNotification(target, payload, config);

    expect(result).toEqual({ outcome, error: expect.any(WebPushError) });
    if (result.outcome === "delivered" || result.outcome === "not-configured") throw new Error("expected a failure");
    expect(result.error).toMatchObject({ statusCode: status });
    expect(String(result.error)).toBe("WebPushError: Received unexpected response code");
  });

  it("gives up on a push service that accepts the connection and never answers, and closes the connection", async () => {
    const restoreLoopbackPolicy = allowLoopbackOutboundForTests();
    cleanups.push(restoreLoopbackPolicy);
    const sockets: net.Socket[] = [];
    let resolveConnected: () => void = () => undefined;
    const connected = new Promise<void>((resolve) => {
      resolveConnected = resolve;
    });
    const silentServer = net.createServer((socket) => {
      sockets.push(socket);
      // Read, so the client's close is noticed.
      socket.resume();
      resolveConnected();
    });
    await new Promise<void>((resolve) => silentServer.listen(0, "127.0.0.1", resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          for (const socket of sockets) socket.destroy();
          silentServer.close(() => resolve());
        }),
    );
    const address = silentServer.address();
    if (typeof address !== "object" || address === null) throw new Error("silent server has no port");

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const sending = sendWebPushNotification(webPushTarget(`https://127.0.0.1:${address.port}/hang`), payload, config);
    await connected;
    await vi.advanceTimersByTimeAsync(10_000);

    const result = await sending;
    expect(result).toEqual({
      outcome: "transient-failure",
      error: expect.objectContaining({ message: expect.stringMatching(/timed out/) }),
    });
    const socket = sockets[0];
    if (socket === undefined) throw new Error("the silent server saw no connection");
    vi.useRealTimers();
    await vi.waitFor(() => expect(socket.destroyed).toBe(true));
  });

  it("gives up on a response body that grows past the cap and closes that response", async () => {
    const chunk = Buffer.alloc(16 * 1024, "x");
    const service = await startPushService((res) => {
      res.writeHead(200);
      const feed = setInterval(() => {
        if (res.destroyed) clearInterval(feed);
        else res.write(chunk);
      }, 1);
      res.on("close", () => clearInterval(feed));
    });

    const result = await sendWebPushNotification(target, payload, config);

    expect(result).toEqual({
      outcome: "transient-failure",
      error: expect.objectContaining({ message: expect.stringMatching(/exceeded/) }),
    });
    await service.closedResponses;
  });
});

describe("sendWebPushNotification body", () => {
  const target = webPushTarget("https://push.example/web-2");

  /** Sends through a stubbed push service and returns the JSON payload the adapter encrypted. */
  async function sendAndReadPayload(payload: NotificationPushPayload): Promise<unknown> {
    await startPushService(replyWithStatus(201));
    const generateSpy = vi.spyOn(webpush, "generateRequestDetails");

    const result = await sendWebPushNotification(target, payload, config);

    expect(result).toEqual({ outcome: "delivered" });
    expect(generateSpy).toHaveBeenCalledTimes(1);
    const sentPayload: unknown = generateSpy.mock.calls[0]?.[1];
    if (typeof sentPayload !== "string") throw new Error("expected the adapter to send a string payload");
    return JSON.parse(sentPayload);
  }

  it("sends body beside title when the notification has a body", async () => {
    const sent = await sendAndReadPayload({
      notificationId: "notif-5",
      ...NO_IDENTITY_SOURCE,
      title: "Semp needs approval",
      body: 'Call the tool "search_web" on the MCP server "Search". This action is irreversible.',
      linkHref: "?page=approvals&user=u1",
    });

    expect(sent).toEqual({
      title: "Semp needs approval",
      body: 'Call the tool "search_web" on the MCP server "Search". This action is irreversible.',
      linkHref: "?page=approvals&user=u1",
      notificationId: "notif-5",
      tag: "notif-5",
    });
  });

  it("omits the body key, not a null body, when the notification has none", async () => {
    const sent = await sendAndReadPayload({
      notificationId: "notif-6",
      ...NO_IDENTITY_SOURCE,
      title: "Title",
      body: null,
      linkHref: null,
    });

    expect(sent).toEqual({ title: "Title", linkHref: null, notificationId: "notif-6", tag: "notif-6" });
    expect(sent).not.toHaveProperty("body");
  });

  it("omits APNs interruption level from the delivered Web Push payload", async () => {
    const sent = await sendAndReadPayload({
      notificationId: "notif-7",
      ...NO_IDENTITY_SOURCE,
      title: "Title",
      body: "Body",
      linkHref: "?page=approvals",
      interruptionLevel: "time-sensitive",
    });

    expect(sent).toEqual({
      title: "Title",
      body: "Body",
      linkHref: "?page=approvals",
      notificationId: "notif-7",
      tag: "notif-7",
    });
    expect(sent).not.toHaveProperty("interruptionLevel");
  });

  it("leaves the APNs category and the request id of an approval out of the delivered Web Push payload", async () => {
    const sent = await sendAndReadPayload({
      notificationId: "notif-9",
      title: "Semp needs approval",
      body: "Body",
      linkHref: "?page=approvals",
      interruptionLevel: "time-sensitive",
      sourceTable: "approval_requests",
      sourceId: "5d2f0d6e-2f4b-4a0c-9a43-0d1d3a8d7a10",
      kind: "approval_pending",
      apns: { category: "APPROVAL_REQUEST", approvalRequestId: "5d2f0d6e-2f4b-4a0c-9a43-0d1d3a8d7a10" },
    });

    expect(sent).toEqual({
      title: "Semp needs approval",
      body: "Body",
      linkHref: "?page=approvals",
      notificationId: "notif-9",
      tag: "notif-9",
    });
  });

  it("leaves the APNs category and the invitation id of a calendar invitation out of the delivered Web Push payload", async () => {
    const sent = await sendAndReadPayload({
      notificationId: "notif-10",
      title: "Olga invites you: Sprint review",
      body: null,
      linkHref: null,
      interruptionLevel: "active",
      sourceTable: "items",
      sourceId: "0c0e3bb4-2d4c-4f43-8c7b-6b5f4f1d3f10",
      kind: "calendar_invitation",
      apns: { category: "CALENDAR_INVITATION", data: { invitation_id: "0c0e3bb4-2d4c-4f43-8c7b-6b5f4f1d3f10" } },
    });

    expect(sent).toEqual({
      title: "Olga invites you: Sprint review",
      linkHref: null,
      notificationId: "notif-10",
      tag: "notif-10",
    });
  });

  it("tags the visible message with the notification id, so a later dismiss can name the same id", async () => {
    const sent = await sendAndReadPayload({
      notificationId: "notif-8",
      ...NO_IDENTITY_SOURCE,
      title: "Title",
      body: null,
      linkHref: null,
    });

    expect(sent).toMatchObject({ notificationId: "notif-8", tag: "notif-8" });
  });
});

describe("sendWebPushDismiss", () => {
  const target = webPushTarget("https://push.example/web-4");

  it("sends exactly the message { dismiss: [ids] }", async () => {
    await startPushService(replyWithStatus(201));
    const generateSpy = vi.spyOn(webpush, "generateRequestDetails");

    const result = await sendWebPushDismiss(target, ["notif-9", "notif-10"], config);

    expect(result).toEqual({ outcome: "delivered" });
    expect(generateSpy).toHaveBeenCalledTimes(1);
    expect(generateSpy.mock.calls[0]?.[1]).toBe('{"dismiss":["notif-9","notif-10"]}');
  });

  it("maps a 410 answer to permanent-failure and a 503 answer to transient-failure", async () => {
    await startPushService(replyWithStatus(410));
    expect(await sendWebPushDismiss(target, ["notif-11"], config)).toMatchObject({ outcome: "permanent-failure" });
    vi.restoreAllMocks();

    await startPushService(replyWithStatus(503));
    expect(await sendWebPushDismiss(target, ["notif-11"], config)).toMatchObject({ outcome: "transient-failure" });
  });

  it("resolves not-configured when VAPID_* is unset, without building a request", async () => {
    for (const key of ENV_KEYS) delete process.env[key];
    const generateSpy = vi.spyOn(webpush, "generateRequestDetails");

    const result = await sendWebPushDismiss(target, ["notif-12"]);

    expect(result).toEqual({ outcome: "not-configured", reason: expect.stringMatching(/VAPID_PUBLIC_KEY/) });
    expect(generateSpy).not.toHaveBeenCalled();
  });
});
