import { hash, verify } from "@node-rs/argon2";
import { logger } from "./logger.js";

/** The library defaults are already Argon2id at OWASP-recommended cost; do not override them. */
export async function hashPassword(password: string): Promise<string> {
  return hash(password);
}

/** A hash that cannot be verified is logged and does not verify; never throws. */
export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch (error) {
    logger.warn(
      { errorName: error instanceof Error ? error.name : typeof error },
      "Password verification failed to run; treated as a mismatch",
    );
    return false;
  }
}
