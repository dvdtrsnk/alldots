import type { Pool, PoolClient } from "pg";
import { ValidationError } from "../errors.js";
import {
  revokePushSubscriptionForUser,
  upsertApnsSubscription,
  upsertWebPushSubscription,
} from "./pushSubscriptionsStore.js";
import {
  APNS_ENVIRONMENTS,
  PUSH_CHANNELS,
  type ApnsEnvironment,
  type PushChannel,
  type PushSubscriptionRow,
} from "./types.js";
import { validateWebPushEndpoint } from "./webPushEndpointValidation.js";

const ENDPOINT_MAX_BYTES = 2048;
const FIELD_MAX_BYTES = 512;
/** The device token is spliced into the APNs request path, so it holds no path or control characters. */
const DEVICE_TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;

/** A non-empty string Postgres can store in a text column and that fits under the btree row limit of its index. */
function storableString(value: unknown, field: string, maxBytes: number): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ValidationError(`'${field}' must be a non-empty string`, { field });
  }
  if (value.includes("\u0000")) {
    throw new ValidationError(`'${field}' must not contain NUL characters`, { field });
  }
  if (Buffer.byteLength(value, "utf8") > maxBytes) {
    throw new ValidationError(`'${field}' must be at most ${maxBytes} bytes`, { field });
  }
  return value;
}

function deviceTokenString(value: unknown): string {
  const token = storableString(value, "deviceToken", FIELD_MAX_BYTES);
  if (!DEVICE_TOKEN_PATTERN.test(token)) {
    throw new ValidationError("'deviceToken' must contain only letters, digits, '-' and '_'", { field: "deviceToken" });
  }
  return token;
}

export interface RegisterPushSubscriptionInput {
  userId: string;
  sessionId: string | null;
  channel: unknown;
  platform: unknown;
  endpoint?: unknown;
  p256dh?: unknown;
  authSecret?: unknown;
  deviceToken?: unknown;
  apnsEnvironment?: unknown;
}

function isPushChannel(value: unknown): value is PushChannel {
  return typeof value === "string" && (PUSH_CHANNELS as readonly string[]).includes(value);
}

function isApnsEnvironment(value: unknown): value is ApnsEnvironment {
  return typeof value === "string" && (APNS_ENVIRONMENTS as readonly string[]).includes(value);
}

/** Mirrors the schema's CHECKs up front so a malformed request is a specific 400, not a constraint 500. */
export async function registerPushSubscription(
  client: Pool | PoolClient,
  input: RegisterPushSubscriptionInput,
): Promise<PushSubscriptionRow> {
  if (!isPushChannel(input.channel)) {
    throw new ValidationError(`'channel' must be one of: ${PUSH_CHANNELS.join(", ")}`);
  }

  if (input.channel === "web_push") {
    if (input.platform !== "web") {
      throw new ValidationError("'platform' must be 'web' for the 'web_push' channel");
    }
    if (input.deviceToken !== undefined || input.apnsEnvironment !== undefined) {
      throw new ValidationError("'deviceToken'/'apnsEnvironment' are not valid for the 'web_push' channel");
    }
    return upsertWebPushSubscription(client, {
      userId: input.userId,
      sessionId: input.sessionId,
      endpoint: validateWebPushEndpoint(storableString(input.endpoint, "endpoint", ENDPOINT_MAX_BYTES)),
      p256dh: storableString(input.p256dh, "p256dh", FIELD_MAX_BYTES),
      authSecret: storableString(input.authSecret, "authSecret", FIELD_MAX_BYTES),
    });
  }

  const platform = input.platform;
  if (platform !== "ios" && platform !== "macos") {
    throw new ValidationError("'platform' must be 'ios' or 'macos' for the 'apns' channel");
  }
  if (input.endpoint !== undefined || input.p256dh !== undefined || input.authSecret !== undefined) {
    throw new ValidationError("'endpoint'/'p256dh'/'authSecret' are not valid for the 'apns' channel");
  }
  if (!isApnsEnvironment(input.apnsEnvironment)) {
    throw new ValidationError(`'apnsEnvironment' must be one of: ${APNS_ENVIRONMENTS.join(", ")}`);
  }
  return upsertApnsSubscription(client, {
    userId: input.userId,
    sessionId: input.sessionId,
    platform,
    deviceToken: deviceTokenString(input.deviceToken),
    apnsEnvironment: input.apnsEnvironment,
  });
}

/** `false` for unknown and foreign ids alike. */
export async function revokePushSubscription(client: Pool | PoolClient, userId: string, id: string): Promise<boolean> {
  return revokePushSubscriptionForUser(client, id, userId);
}
