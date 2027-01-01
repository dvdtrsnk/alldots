import { register } from "node:module";
import type { Call } from "../sharedProjectWorld.js";

/**
 * One turn of a person's Semp chat in a process of `alldots-agents`, for a test of another service. Runs from `dist`;
 * the parent sends the person and the calls of the model and gets the rows each call listed.
 */
register(
  new URL("../../../../alldots-transcribe/src/__tests__/fixtures/workspaceDistResolver.mjs", import.meta.url),
  import.meta.url,
);
register(new URL("../../../src/__tests__/fixtures/liveVoiceWorkerResolver.mjs", import.meta.url), import.meta.url);
register(new URL("../../../src/__tests__/fixtures/sempChatWorkerResolver.mjs", import.meta.url), import.meta.url);
const { createPool, loadFullModuleRegistry } = await import("@alldots/data");
const { chat, rowsOf } = await import("../sharedProjectWorld.js");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isCall = (value: unknown): value is Call =>
  isRecord(value) && typeof value.name === "string" && isRecord(value.args);

function parseRequest(value: unknown): { person: { userId: string; tenantId: string }; calls: Call[] } {
  if (isRecord(value) && isRecord(value.person) && Array.isArray(value.calls) && value.calls.every(isCall)) {
    const { userId, tenantId } = value.person;
    if (typeof userId === "string" && typeof tenantId === "string") {
      return { person: { userId, tenantId }, calls: value.calls };
    }
  }
  throw new Error("Invalid Semp chat request");
}

const databaseUrl = process.env.SEMP_CHAT_DATABASE_URL;
if (!databaseUrl || !process.send) throw new Error("Invalid Semp chat worker configuration");

const message = new Promise<unknown>((resolve) => process.once("message", resolve));
process.send({ ready: true });
const { person, calls } = parseRequest(await message);
const pool = createPool(databaseUrl);
try {
  const { results } = await chat(pool, await loadFullModuleRegistry(), person, calls);
  process.send({ rows: results.map(rowsOf) });
} finally {
  await pool.end();
  process.disconnect();
}
