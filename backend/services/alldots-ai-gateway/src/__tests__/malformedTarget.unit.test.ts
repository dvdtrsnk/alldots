import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { createModels } from "@earendil-works/pi-ai";
import { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDispatcher, createUpgradeDispatcher } from "../app.js";
import type { AudioHandlerOptions } from "../audioHandler.js";
import type { CompleteHandlerOptions } from "../completeHandler.js";
import type { PiMessagesHandlerOptions } from "../piMessagesHandler.js";
import type { SttStreamUpgradeHandler } from "../sttStreamHandler.js";
import { GENEROUS_GLOBAL_CAPS } from "./globalCaps.js";

const COMPLETE_OPTIONS: CompleteHandlerOptions = {
  internalToken: "test-internal-token",
  provider: {
    id: "fake-provider",
    supportsJsonSchemaStructuredOutput: true,
    complete: async () => ({ content: {}, inputTokens: 0, outputTokens: 0 }),
  },
  model: "fake-model",
  pricePerMillionInputTokens: 3,
  pricePerMillionOutputTokens: 15,
  globalCaps: GENEROUS_GLOBAL_CAPS,
};

const AUDIO_OPTIONS: AudioHandlerOptions = {
  internalToken: "test-internal-token",
  diarizationProvider: { id: "fake-diarizer", model: "fake-model", diarize: async () => [] },
  transcriptionProvider: {
    id: "fake-transcriber",
    model: "fake-model",
    transcribe: async () => ({ text: "", language: null, segments: [] }),
  },
  pyannotePricePerAudioHour: 1,
  deepInfraPricePerAudioHour: 1,
  globalCaps: GENEROUS_GLOBAL_CAPS,
};

const PI_OPTIONS: PiMessagesHandlerOptions = {
  internalToken: "test-internal-token",
  models: createModels(),
  apiKey: "unused",
  globalCaps: GENEROUS_GLOBAL_CAPS,
  streamFn: () => {
    throw new Error("the pi-messages route is not exercised by this suite");
  },
};

const STT_STUB: SttStreamUpgradeHandler = {
  handleUpgrade: () => {
    throw new Error("the stt route is not exercised by this suite");
  },
  closeAll: async () => undefined,
};

/** Request targets Node's HTTP parser accepts but `new URL` cannot resolve against a base. */
const UNPARSEABLE_TARGETS = ["//", "///", "//[", "//:99999"];

let server: Server;
let pool: Pool;
let port: number;

/** `fetch` and `http.request` normalise the target, so the bytes go out over a raw socket. */
function sendRaw(request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(request));
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", reject);
    socket.on("close", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

beforeEach(async () => {
  pool = new Pool();
  server = createServer(createDispatcher(pool, COMPLETE_OPTIONS, AUDIO_OPTIONS, PI_OPTIONS));
  server.on("upgrade", createUpgradeDispatcher(STT_STUB));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("expected a bound TCP address");
  port = address.port;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});

describe("a request target that is not a URL", () => {
  it.each(UNPARSEABLE_TARGETS)("answers 404 for %s and keeps serving", async (target) => {
    const refused = await sendRaw(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
    const next = await sendRaw("GET /internal/other HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");

    expect(refused).toMatch(/^HTTP\/1\.1 404 /);
    expect(refused).toContain('{"error":"Not found"}');
    expect(next).toMatch(/^HTTP\/1\.1 404 /);
  });

  it.each(UNPARSEABLE_TARGETS)("refuses an upgrade for %s with 404 and keeps serving", async (target) => {
    const refused = await sendRaw(
      `GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
    );
    const next = await sendRaw("GET /internal/other HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");

    expect(refused).toMatch(/^HTTP\/1\.1 404 /);
    expect(next).toMatch(/^HTTP\/1\.1 404 /);
  });
});
