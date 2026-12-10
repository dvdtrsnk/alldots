import { createECDH, randomBytes } from "node:crypto";
import type { WebPushTarget } from "../push/pushSenders.js";

/** A target with real subscription keys, which the Web Push payload encryption requires. */
export function webPushTarget(endpoint: string): WebPushTarget {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint,
    p256dh: ecdh.getPublicKey().toString("base64url"),
    authSecret: randomBytes(16).toString("base64url"),
  };
}
