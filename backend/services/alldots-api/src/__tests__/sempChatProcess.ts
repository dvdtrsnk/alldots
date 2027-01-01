import { fork, spawnSync } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const backend = resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const blockRoot = resolve(backend, "../shared/block-model");
const agents = join(backend, "services/alldots-agents");
const worker = join(agents, "dist/__tests__/fixtures/sempChatWorker.js");

const answer = z.union([
  z.strictObject({ ready: z.literal(true) }),
  z.strictObject({ rows: z.array(z.array(z.record(z.string(), z.unknown()))) }),
]);

export interface SempChatProcess {
  /** One turn of a new chat of the person in which the model makes `calls`; the rows each call listed. */
  chat(
    person: { userId: string; tenantId: string },
    calls: { name: string; args: Record<string, unknown> }[],
  ): Promise<Record<string, unknown>[][]>;
  close(): Promise<void>;
}

/** Runs chats in the process of `alldots-agents`, whose build must be current: this service imports none of its code. */
export async function sempChatProcess(databaseUrl: string): Promise<SempChatProcess> {
  const source = join(agents, "src/__tests__/fixtures/sempChatWorker.ts");
  if ((await stat(worker)).mtimeMs < (await stat(source)).mtimeMs) throw new Error("Stale Semp chat worker build");
  const blockModel = await mkdtemp(join(blockRoot, "node_modules/.batch09-"));
  const close = () => rm(blockModel, { recursive: true, force: true });
  const flags = ["--noEmit", "false", "--declaration", "false", "--incremental", "false", "--outDir", blockModel];
  const compiled = spawnSync(
    process.execPath,
    [join(backend, "node_modules/typescript/bin/tsc"), "-p", join(blockRoot, "tsconfig.json"), ...flags],
    { cwd: backend, timeout: 60_000, encoding: "utf8" },
  );
  if (compiled.status !== 0) {
    await close();
    throw new Error(`The block model does not build: ${compiled.stdout}`, { cause: compiled.error });
  }

  return {
    close,
    chat: (person, calls) =>
      new Promise((resolveRows, reject) => {
        const child = fork(worker, {
          cwd: backend,
          env: {
            ...process.env,
            BATCH09_BLOCK_MODEL_ENTRY: join(blockModel, "index.js"),
            SEMP_CHAT_DATABASE_URL: databaseUrl,
          },
          execArgv: [],
          stdio: ["ignore", "ignore", "pipe", "ipc"],
          timeout: 120_000,
        });
        let errors = "";
        let rows: Record<string, unknown>[][] | undefined;
        child.stderr?.on("data", (chunk: Buffer) => (errors = `${errors}${chunk.toString()}`.slice(-10_000)));
        child.on("message", (message) => {
          const parsed = answer.safeParse(message);
          if (!parsed.success) reject(new Error("Unexpected answer of the Semp chat worker", { cause: parsed.error }));
          else if ("rows" in parsed.data) rows = parsed.data.rows;
          else child.send({ person: { userId: person.userId, tenantId: person.tenantId }, calls });
        });
        child.once("error", reject);
        child.once("close", (code, signal) => {
          if (code === 0 && rows) resolveRows(rows);
          else reject(new Error(`The Semp chat worker ended with ${signal ?? code}: ${errors}`));
        });
      }),
  };
}
