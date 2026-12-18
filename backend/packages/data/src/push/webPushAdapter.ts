import https from "node:https";
import webpush, { WebPushError, type RequestDetails } from "web-push";
import { createLogger } from "@alldots/shared";
import { createOutboundHttp, isOutboundAddressNotAllowed } from "../net/outboundAddressPolicy.js";
import type { NotificationPushPayload, PushSendResult, WebPushTarget } from "./pushSenders.js";

const logger = createLogger("push");

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/** A hung push service must not hold a queue worker slot: one deadline for connect, TLS, request and response. */
const WEB_PUSH_REQUEST_TIMEOUT_MS = 10_000;

/** Only the status is used; a push service's reply body is empty or a short error text. */
const MAX_WEB_PUSH_RESPONSE_BYTES = 64 * 1024;

/** Provisioned by operations; read lazily on first send. */
function getVapidConfigFromEnv(): VapidConfig {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) {
    throw new Error("Web Push delivery requires VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT to be set");
  }
  return { publicKey, privateKey, subject };
}

/**
 * 404/410 is permanent; so is an endpoint resolving to an address the outbound policy denies
 * (SSRF guard). Missing VAPID config is `not-configured`. `tag: notificationId` lets the service
 * worker close the notification when a dismiss names it.
 */
export async function sendWebPushNotification(
  target: WebPushTarget,
  payload: NotificationPushPayload,
  config?: VapidConfig,
): Promise<PushSendResult> {
  return sendWebPushMessage(
    target,
    {
      title: payload.title,
      // Omitted, not null, when the notification has no body.
      ...(payload.body === null ? {} : { body: payload.body }),
      linkHref: payload.linkHref,
      notificationId: payload.notificationId,
      tag: payload.notificationId,
      ...(payload.space === undefined ? {} : { spaceId: payload.space.id, spaceName: payload.space.name }),
    },
    config,
  );
}

export async function sendWebPushDismiss(
  target: WebPushTarget,
  notificationIds: readonly string[],
  config?: VapidConfig,
): Promise<PushSendResult> {
  return sendWebPushMessage(target, { dismiss: notificationIds }, config);
}

/** Rejects with a `WebPushError` for a non-2xx status, and with an `Error` past the deadline or the response cap. */
function postWebPushRequest(details: RequestDetails & { body: Buffer }, agent: https.Agent): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;

    function settle(failure: Error | null): void {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (failure === null) {
        resolve();
      } else {
        request.destroy();
        reject(failure);
      }
    }

    const request = https.request(
      new URL(details.endpoint),
      { method: details.method, headers: details.headers, agent },
      (response) => {
        let receivedBytes = 0;
        response.on("data", (chunk: Buffer) => {
          receivedBytes += chunk.length;
          if (receivedBytes > MAX_WEB_PUSH_RESPONSE_BYTES) {
            settle(new Error(`Web push response exceeded ${MAX_WEB_PUSH_RESPONSE_BYTES} bytes`));
          }
        });
        response.on("error", settle);
        response.on("end", () => {
          const statusCode = response.statusCode ?? 0;
          settle(
            statusCode >= 200 && statusCode <= 299
              ? null
              : new WebPushError("Received unexpected response code", statusCode, {}, "", details.endpoint),
          );
        });
      },
    );
    const timeout = setTimeout(() => {
      settle(new Error(`Web push request timed out after ${WEB_PUSH_REQUEST_TIMEOUT_MS}ms`));
    }, WEB_PUSH_REQUEST_TIMEOUT_MS);
    timeout.unref();

    request.on("error", settle);
    request.end(details.body);
  });
}

async function sendWebPushMessage(
  target: WebPushTarget,
  message: Record<string, unknown>,
  config: VapidConfig | undefined,
): Promise<PushSendResult> {
  let resolvedConfig: VapidConfig;
  try {
    resolvedConfig = config ?? getVapidConfigFromEnv();
  } catch (error) {
    return { outcome: "not-configured", reason: error instanceof Error ? error.message : String(error) };
  }

  const outbound = createOutboundHttp();
  try {
    const details = webpush.generateRequestDetails(
      { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.authSecret } },
      JSON.stringify(message),
      {
        vapidDetails: {
          subject: resolvedConfig.subject,
          publicKey: resolvedConfig.publicKey,
          privateKey: resolvedConfig.privateKey,
        },
      },
    );
    await postWebPushRequest(details, outbound.httpsAgent);
    return { outcome: "delivered" };
  } catch (error) {
    if (error instanceof WebPushError && (error.statusCode === 404 || error.statusCode === 410)) {
      return { outcome: "permanent-failure", error };
    }
    if (isOutboundAddressNotAllowed(error)) {
      return { outcome: "permanent-failure", error };
    }
    return { outcome: "transient-failure", error };
  } finally {
    // The send's outcome is already decided; a failure to tear down the per-send pools must not replace it.
    try {
      await outbound.close();
    } catch (closeError) {
      logger.warn(
        { errorName: closeError instanceof Error ? closeError.name : typeof closeError },
        "web push outbound connection pool close failed",
      );
    }
  }
}
