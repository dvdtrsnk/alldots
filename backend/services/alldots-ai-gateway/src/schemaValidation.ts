import { Ajv2020 } from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv";

/**
 * Bounded so a huge schema cannot burn CPU, and no remote `$ref` so a caller's schema never causes an
 * outbound fetch (only `#/...` refs are needed).
 */
export const MAX_RESPONSE_SCHEMA_BYTES = 64 * 1024;

const MAX_RESPONSE_SCHEMA_DEPTH = 64;

export class InvalidResponseSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidResponseSchemaError";
  }
}

function assertNoRemoteRef(node: unknown, path: string, depth = 0): void {
  if (depth > MAX_RESPONSE_SCHEMA_DEPTH) {
    throw new InvalidResponseSchemaError("responseSchema is nested too deeply");
  }
  if (Array.isArray(node)) {
    node.forEach((item, index) => assertNoRemoteRef(item, `${path}/${index}`, depth + 1));
    return;
  }
  if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === "$ref" && typeof value === "string" && !value.startsWith("#")) {
        throw new InvalidResponseSchemaError(`responseSchema contains a remote $ref at ${path}/${key}`);
      }
      assertNoRemoteRef(value, `${path}/${key}`, depth + 1);
    }
  }
}

/** Draft 2020-12. Any failure is an `InvalidResponseSchemaError` (`400 validation_failed`). */
export function compileResponseSchema(schema: unknown): ValidateFunction {
  if (schema === null || typeof schema !== "object") {
    throw new InvalidResponseSchemaError("responseSchema must be a JSON object");
  }

  assertNoRemoteRef(schema, "#");

  const serializedSize = Buffer.byteLength(JSON.stringify(schema), "utf8");
  if (serializedSize > MAX_RESPONSE_SCHEMA_BYTES) {
    throw new InvalidResponseSchemaError(
      `responseSchema exceeds the maximum size of ${MAX_RESPONSE_SCHEMA_BYTES} bytes`,
    );
  }

  try {
    // A fresh Ajv per compile: a shared instance caches every compiled schema forever and rejects a repeated `$id`.
    const ajv = new Ajv2020({ strict: false });
    return ajv.compile(schema);
  } catch (err) {
    throw new InvalidResponseSchemaError(
      `responseSchema is not a valid Draft 2020-12 JSON Schema: ${err instanceof Error ? err.message : "unknown error"}`,
    );
  }
}
