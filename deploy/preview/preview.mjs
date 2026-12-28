#!/usr/bin/env node
/**
 * The preview manager of the Mac mini: one backend and one database per bb thread, reachable over the tailnet, so a
 * build on the phone can be tried against the branch under work. See `README.md`.
 *
 *   preview.mjs up --thread <id> --worktree <path> [--no-build]   start or refresh the thread's preview (prints JSON)
 *   preview.mjs list                                              every preview and whether it runs
 *   preview.mjs down --thread <id>                                stop it and drop its database
 *   preview.mjs gc [--hours 6] [--dry-run]                        retire previews of archived or deleted threads
 *   preview.mjs install-gc [--hours 6]                            install the hourly launchd job that runs `gc`
 *
 * Secrets (database passwords, setup tokens) live in `registry.json` in the state directory, mode 0600, and are never
 * printed except the preview user's own sign-in, which the build needs.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildVersion,
  freePort,
  labelFor,
  parseTitlePrefix,
  renamedTitle,
  selectExpired,
  slugFromTitle,
} from "./lib.mjs";

const STATE_DIR =
  process.env.ALLDOTS_PREVIEW_STATE_DIR ?? path.join(homedir(), "Library", "Application Support", "alldots-preview");
const REGISTRY = path.join(STATE_DIR, "registry.json");
const LOCK_DIR = path.join(STATE_DIR, "registry.lock");
const PG_BIN = path.join(STATE_DIR, "pgbin", "bin");
const PG_DATA = path.join(STATE_DIR, "pgdata");
const PG_PORT = 54329;
const PORT_MIN = 4100;
const PORT_MAX = 4199;
/**
 * The tailnet's access rules let the phone reach the Mini only on a few ports, so every preview shares the HTTPS port
 * 443 and is told apart by a path, which `tailscale serve` strips before it reaches the backend.
 */
const SERVE_PORT = 443;
const MOUNT_PREFIX = "/alldots-preview";
const TAILSCALE = process.env.TAILSCALE_BIN ?? "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const BB = process.env.BB_CLI ?? "bb";
const GC_LABEL = "cz.alldots.preview-gc";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (message) => process.stderr.write(`preview: ${message}\n`);

function fail(message) {
  process.stderr.write(`preview: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const parsed = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      parsed._.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) parsed[key] = true;
    else {
      parsed[key] = next;
      i += 1;
    }
  }
  return parsed;
}

function required(args, name) {
  const value = args[name];
  if (typeof value !== "string" || value.length === 0) fail(`--${name} is required`);
  return value;
}

// ---------------------------------------------------------------------------------------------------------------
// State

function emptyRegistry() {
  return { nextLabel: 1, config: null, entries: {} };
}

function loadRegistry() {
  if (!existsSync(REGISTRY)) return emptyRegistry();
  return JSON.parse(readFileSync(REGISTRY, "utf8"));
}

function saveRegistry(registry) {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(REGISTRY, `${JSON.stringify(registry, null, 2)}\n`, { mode: 0o600 });
  chmodSync(REGISTRY, 0o600);
}

/** One manager at a time: a lock directory holding the pid of its owner, taken over when that process is gone. */
async function withLock(fn) {
  mkdirSync(STATE_DIR, { recursive: true });
  const deadline = Date.now() + 15 * 60_000;
  for (;;) {
    try {
      mkdirSync(LOCK_DIR);
      writeFileSync(path.join(LOCK_DIR, "pid"), String(process.pid));
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const owner = Number(readFileSync(path.join(LOCK_DIR, "pid"), "utf8").trim() || "0");
      if (!owner || !isRunning(owner)) {
        rmSync(LOCK_DIR, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) fail(`the lock is held by pid ${owner} for over 15 minutes`);
      await sleep(1000);
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(LOCK_DIR, { recursive: true, force: true });
  }
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function run(command, args, options = {}) {
  // The default 1 MB output cap would cut `bb thread list` of a long history short and read as "bb did not answer".
  return spawnSync(command, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...options });
}

function runOrFail(command, args, options = {}) {
  const result = run(command, args, options);
  if (result.status !== 0) {
    const tail = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim().split("\n").slice(-20).join("\n");
    fail(`${command} ${args.join(" ")} failed (${result.status}):\n${tail}`);
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------------------
// Postgres: one persistent cluster for every preview

function findEmbeddedPostgres(worktree) {
  const pnpmDir = path.join(worktree, "backend", "node_modules", ".pnpm");
  const match = readdirSync(pnpmDir).find((name) => name.startsWith("@embedded-postgres+darwin-arm64@"));
  if (!match) fail(`no embedded postgres in ${pnpmDir}; run pnpm install in ${worktree}/backend`);
  return path.join(pnpmDir, match, "node_modules", "@embedded-postgres", "darwin-arm64", "native");
}

function pgCtl(args) {
  return run(path.join(PG_BIN, "pg_ctl"), ["-D", PG_DATA, ...args], { env: { ...process.env, LC_ALL: "en_US.UTF-8" } });
}

/** Copies the postgres binaries out of the worktree (it may be deleted), creates the cluster and starts it. */
function ensureCluster(worktree, registry) {
  if (!existsSync(PG_BIN)) {
    log("copying the postgres binaries");
    mkdirSync(path.join(STATE_DIR, "pgbin"), { recursive: true });
    cpSync(findEmbeddedPostgres(worktree), path.join(STATE_DIR, "pgbin"), { recursive: true, verbatimSymlinks: true });
  }
  if (!registry.config) {
    registry.config = {
      adminPassword: randomBytes(18).toString("hex"),
      dataPassword: randomBytes(18).toString("hex"),
      sidePassword: randomBytes(18).toString("hex"),
      masterKey: randomBytes(32).toString("base64"),
    };
    saveRegistry(registry);
  }
  if (!existsSync(path.join(PG_DATA, "PG_VERSION"))) {
    log("creating the postgres cluster");
    const pwFile = path.join(STATE_DIR, "pgpass.tmp");
    writeFileSync(pwFile, registry.config.adminPassword, { mode: 0o600 });
    try {
      runOrFail(path.join(PG_BIN, "initdb"), [
        "-D",
        PG_DATA,
        "-U",
        "postgres",
        "--pwfile",
        pwFile,
        "--auth=scram-sha-256",
        "--encoding=UTF8",
      ]);
    } finally {
      rmSync(pwFile, { force: true });
    }
  }
  if (pgCtl(["status"]).status !== 0) {
    log("starting the postgres cluster");
    mkdirSync(path.join(STATE_DIR, "logs"), { recursive: true });
    runOrFail(path.join(PG_BIN, "pg_ctl"), [
      "-D",
      PG_DATA,
      "-l",
      path.join(STATE_DIR, "logs", "postgres.log"),
      "-o",
      `-p ${PG_PORT} -h 127.0.0.1 -c max_connections=300 -c max_locks_per_transaction=2048 -c fsync=off -c synchronous_commit=off`,
      "-w",
      "start",
    ]);
  }
}

/** A `pg` client from the worktree's own install; the manager has no dependencies of its own. */
async function adminClient(worktree, registry, database = "postgres") {
  const require = createRequire(path.join(worktree, "backend", "services", "alldots-api", "package.json"));
  const { Client } = require("pg");
  const client = new Client({
    host: "127.0.0.1",
    port: PG_PORT,
    user: "postgres",
    password: registry.config.adminPassword,
    database,
  });
  await client.connect();
  return client;
}

function databaseUrl(user, password, database) {
  return `postgresql://${user}:${password}@127.0.0.1:${PG_PORT}/${database}`;
}

const quoteIdent = (name) => `"${name.replace(/"/g, '""')}"`;

async function dropDatabase(worktree, registry, database) {
  const client = await adminClient(worktree, registry);
  try {
    await client.query(`DROP DATABASE IF EXISTS ${quoteIdent(database)} WITH (FORCE)`);
  } finally {
    await client.end();
  }
}

async function databaseExists(worktree, registry, database) {
  const client = await adminClient(worktree, registry);
  try {
    const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
    return rowCount === 1;
  } finally {
    await client.end();
  }
}

/** The files that decide what a database is made of: the baseline migrations, the seed and the module manifests. */
function schemaSources(worktree) {
  const src = path.join(worktree, "backend", "packages", "data", "src");
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "__tests__" && entry.name !== "node_modules") walk(file);
      } else if (isSchemaSource(path.relative(src, file))) {
        found.push(file);
      }
    }
  };
  walk(src);
  return found;
}

function isSchemaSource(relative) {
  if (relative.startsWith(`db${path.sep}migrations${path.sep}`)) return true;
  if (relative.startsWith(`seed${path.sep}`)) return relative.endsWith(".ts") || relative.endsWith(".json");
  return relative.endsWith("Manifest.ts") || (relative.includes(`${path.sep}i18n${path.sep}`) && relative.endsWith(".json"));
}

/**
 * A digest of what a database is made from: when it changes the database was made from other migrations, another seed
 * or other module manifests, and a seeded database is never brought up to date, so the preview makes it again.
 */
function baselineDigest(worktree) {
  const src = path.join(worktree, "backend", "packages", "data", "src");
  const hash = createHash("sha256");
  for (const file of schemaSources(worktree)) {
    hash.update(path.relative(src, file));
    hash.update(readFileSync(file));
  }
  return hash.digest("hex");
}

// ---------------------------------------------------------------------------------------------------------------
// bb and tailscale

function bbJson(args) {
  const result = run(BB, [...args, "--json"]);
  if (result.status !== 0) return null;
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

function threadTitle(threadId) {
  const threads = bbJson(["thread", "list", "--thread", threadId, "--include-archived", "--include-hidden"]);
  const title = Array.isArray(threads) ? threads[0]?.title : null;
  return typeof title === "string" && title.length > 0 ? title : null;
}

/**
 * What `bb` knows about exactly these threads: archive time by thread id and the ids that are not archived. Asked by id,
 * never from a full listing, which a long history cuts at its limit and would make a live thread look deleted. `null`
 * if `bb` did not answer.
 */
function threadLookup(ids) {
  const archivedAt = new Map();
  const live = new Set();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const args = ["thread", "list", "--include-archived", "--include-hidden", "--limit", "200"];
    for (const id of chunk) args.push("--thread", id);
    const threads = bbJson(args);
    if (!Array.isArray(threads)) return null;
    for (const thread of threads) {
      if (typeof thread?.id !== "string") continue;
      if (typeof thread.archivedAt === "string") archivedAt.set(thread.id, thread.archivedAt);
      else live.add(thread.id);
    }
  }
  return { archivedAt, live };
}

function tailnetHost() {
  const status = run(TAILSCALE, ["status", "--json"]);
  if (status.status !== 0) fail("tailscale status failed; is Tailscale running?");
  const name = JSON.parse(status.stdout)?.Self?.DNSName;
  if (typeof name !== "string") fail("tailscale reports no DNS name for this machine");
  return name.replace(/\.$/, "");
}

function serveStatus() {
  return run(TAILSCALE, ["serve", "status"]).stdout ?? "";
}

function mountPathFor(label) {
  return `${MOUNT_PREFIX}/${label.toLowerCase()}`;
}

function serveOn(mountPath, localPort) {
  const target = `http://127.0.0.1:${localPort}`;
  if (
    serveStatus()
      .split("\n")
      .some((line) => line.includes(`${mountPath} `) && line.includes(target))
  )
    return;
  runOrFail(TAILSCALE, ["serve", "--bg", `--https=${SERVE_PORT}`, `--set-path=${mountPath}`, target]);
}

function serveOff(mountPath) {
  if (
    !serveStatus()
      .split("\n")
      .some((line) => line.includes(`${mountPath} `))
  )
    return;
  run(TAILSCALE, ["serve", `--https=${SERVE_PORT}`, `--set-path=${mountPath}`, "off"]);
}

/** Removes the per-port publication earlier versions used. */
function serveOffLegacy(httpsPort) {
  if (!httpsPort || !serveStatus().includes(`:${httpsPort} `)) return;
  run(TAILSCALE, ["serve", `--https=${httpsPort}`, "off"]);
}

// ---------------------------------------------------------------------------------------------------------------
// Backend process

async function waitForHealth(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(3000) });
      if (response.ok) return true;
    } catch {
      // not up yet
    }
    await sleep(1000);
  }
  return false;
}

function stopBackend(entry) {
  if (!entry.pid || !isRunning(entry.pid)) return;
  try {
    process.kill(entry.pid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && isRunning(entry.pid)) run("sleep", ["0.3"]);
  if (isRunning(entry.pid)) process.kill(entry.pid, "SIGKILL");
}

function startBackend(registry, entry, worktree) {
  const backend = path.join(worktree, "backend");
  const logsDir = path.join(STATE_DIR, "logs");
  mkdirSync(logsDir, { recursive: true });
  const filesDir = path.join(STATE_DIR, "files", entry.threadId);
  mkdirSync(path.join(filesDir, "files"), { recursive: true });
  mkdirSync(path.join(filesDir, "mail-attachments"), { recursive: true });
  const out = openSync(path.join(logsDir, `${entry.label}.log`), "a");
  const child = spawn(process.execPath, [path.join(backend, "services", "alldots-api", "dist", "serve.js")], {
    cwd: backend,
    detached: true,
    stdio: ["ignore", out, out],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: "production",
      ALLDOTS_TENANT_SCOPE: "strict",
      ALLDOTS_API_DATABASE_URL: databaseUrl("alldots_data", registry.config.dataPassword, entry.database),
      SETUP_TOKEN: entry.setupToken,
      PORT: String(entry.port),
      LISTEN_HOST: "127.0.0.1",
      TRUST_PROXY: "1",
      APP_BASE_URL: entry.url,
      APP_VERSION: `preview-${entry.label}`,
      FILES_STORAGE_DIR: path.join(filesDir, "files"),
      MAIL_ATTACHMENTS_DIR: path.join(filesDir, "mail-attachments"),
      AI_GATEWAY_INTERNAL_TOKEN: entry.gatewayToken,
      CREDENTIALS_MASTER_KEY: registry.config.masterKey,
    },
  });
  child.unref();
  closeSync(out);
  entry.pid = child.pid;
}

async function bootstrapUser(entry) {
  const response = await fetch(`http://127.0.0.1:${entry.port}/api/setup`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${entry.setupToken}` },
    body: JSON.stringify({ email: entry.email, password: entry.password, displayName: `Preview ${entry.label}` }),
    signal: AbortSignal.timeout(30_000),
  });
  // 404 is the answer once any user exists: the database already has its preview user.
  if (!response.ok && response.status !== 404) fail(`POST /api/setup answered ${response.status}`);
}

// ---------------------------------------------------------------------------------------------------------------
// Commands

async function up(args) {
  const threadId = required(args, "thread");
  const worktree = path.resolve(required(args, "worktree"));
  if (!existsSync(path.join(worktree, "backend", "package.json"))) fail(`${worktree} has no backend/`);

  return withLock(async () => {
    const registry = loadRegistry();
    ensureCluster(worktree, registry);

    if (args["no-build"] !== true) {
      log("building the backend");
      const buildLog = path.join(STATE_DIR, "logs", `build-${threadId}.log`);
      mkdirSync(path.dirname(buildLog), { recursive: true });
      for (const command of [
        ["install", "--frozen-lockfile"],
        ["run", "build"],
      ]) {
        const result = run("pnpm", command, { cwd: path.join(worktree, "backend") });
        writeFileSync(buildLog, `${result.stdout ?? ""}${result.stderr ?? ""}`, { flag: "a" });
        if (result.status !== 0) fail(`pnpm ${command.join(" ")} failed; see ${buildLog}`);
      }
    }

    let entry = registry.entries[threadId];
    if (!entry) {
      const title = threadTitle(threadId);
      const existing = title ? parseTitlePrefix(title) : null;
      let label;
      let slug;
      if (existing) {
        ({ label, slug } = existing);
        registry.nextLabel = Math.max(registry.nextLabel, Number(label.slice(1)) + 1);
      } else {
        label = labelFor(registry.nextLabel);
        registry.nextLabel += 1;
        slug = slugFromTitle(title ?? "preview");
        if (title) run(BB, ["thread", "update", threadId, "--title", renamedTitle(label, slug, title)]);
      }
      const port = freePort(
        Object.values(registry.entries).map((e) => e.port),
        PORT_MIN,
        PORT_MAX,
      );
      entry = {
        threadId,
        label,
        slug,
        version: buildVersion(label, slug),
        iteration: 0,
        port,
        database: `preview_${label.toLowerCase()}`,
        email: `preview-${label.toLowerCase()}@alldots.test`,
        password: randomBytes(12).toString("hex"),
        setupToken: randomBytes(24).toString("hex"),
        gatewayToken: randomBytes(24).toString("hex"),
        pid: null,
        digest: null,
        worktree,
        createdAt: new Date().toISOString(),
      };
      registry.entries[threadId] = entry;
      saveRegistry(registry);
    }
    entry.worktree = worktree;
    entry.mountPath = mountPathFor(entry.label);
    entry.url = `https://${tailnetHost()}${entry.mountPath}`;
    serveOffLegacy(entry.httpsPort);
    delete entry.httpsPort;

    const digest = baselineDigest(worktree);
    const databaseReady = await databaseExists(worktree, registry, entry.database);
    if (!databaseReady || entry.digest !== digest) {
      log(databaseReady ? "the schema changed; recreating the database" : "creating the database");
      stopBackend(entry);
      entry.pid = null;
      await dropDatabase(worktree, registry, entry.database);
      const client = await adminClient(worktree, registry);
      try {
        await client.query(`CREATE DATABASE ${quoteIdent(entry.database)}`);
      } finally {
        await client.end();
      }
      const owner = databaseUrl("postgres", registry.config.adminPassword, entry.database);
      const backend = path.join(worktree, "backend");
      const cli = (name) => path.join(backend, "packages", "data", "dist", "db", name);
      const env = { ...process.env, DATABASE_URL: owner };
      runOrFail(process.execPath, [cli("runMigrationsCli.js")], { cwd: backend, env });
      const roles = await adminClient(worktree, registry, entry.database);
      try {
        await roles.query(`ALTER ROLE alldots_data PASSWORD '${registry.config.dataPassword}'`);
        await roles.query(`ALTER ROLE alldots_side PASSWORD '${registry.config.sidePassword}'`);
      } finally {
        await roles.end();
      }
      runOrFail(process.execPath, [cli("runSeedCli.js")], { cwd: backend, env });
      runOrFail(process.execPath, [cli("verifyTenancyCli.js")], { cwd: backend, env });
      entry.digest = digest;
      entry.userCreated = false;
    }

    stopBackend(entry);
    startBackend(registry, entry, worktree);
    saveRegistry(registry);
    if (!(await waitForHealth(entry.port, 90_000))) {
      fail(`the backend did not become healthy; see ${path.join(STATE_DIR, "logs", `${entry.label}.log`)}`);
    }
    await bootstrapUser(entry);
    entry.userCreated = true;
    serveOn(entry.mountPath, entry.port);
    entry.lastUpAt = new Date().toISOString();
    saveRegistry(registry);

    process.stdout.write(`${JSON.stringify(describe(entry))}\n`);
  });
}

function describe(entry) {
  return {
    threadId: entry.threadId,
    label: entry.label,
    slug: entry.slug,
    version: entry.version,
    url: entry.url,
    localUrl: `http://127.0.0.1:${entry.port}`,
    port: entry.port,
    email: entry.email,
    password: entry.password,
    worktree: entry.worktree,
  };
}

/** Records one more build of the thread's preview and prints its iteration number. */
async function iteration(args) {
  const threadId = required(args, "thread");
  return withLock(async () => {
    const registry = loadRegistry();
    const entry = registry.entries[threadId];
    if (!entry) fail(`thread ${threadId} has no preview; run \`up\` first`);
    entry.iteration += 1;
    saveRegistry(registry);
    process.stdout.write(`${JSON.stringify({ ...describe(entry), iteration: entry.iteration })}\n`);
  });
}

async function list() {
  const registry = loadRegistry();
  const rows = Object.values(registry.entries).map((entry) => ({
    thread: entry.threadId,
    label: entry.label,
    version: entry.version,
    iteration: entry.iteration,
    running: Boolean(entry.pid && isRunning(entry.pid)),
    url: entry.url,
  }));
  process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
}

async function retire(registry, entry) {
  log(`retiring ${entry.label} (${entry.threadId})`);
  stopBackend(entry);
  serveOff(entry.mountPath ?? mountPathFor(entry.label));
  serveOffLegacy(entry.httpsPort);
  if (
    existsSync(path.join(PG_BIN, "pg_ctl")) &&
    pgCtl(["status"]).status === 0 &&
    entry.worktree &&
    existsSync(entry.worktree)
  ) {
    await dropDatabase(entry.worktree, registry, entry.database);
  } else if (pgCtl(["status"]).status === 0) {
    // The worktree is gone: any other worktree's `pg` serves, but none is guaranteed; the database is left for the next `up` of this label.
    log(`kept database ${entry.database}: its worktree no longer exists`);
  }
  rmSync(path.join(STATE_DIR, "files", entry.threadId), { recursive: true, force: true });
  delete registry.entries[entry.threadId];
  saveRegistry(registry);
}

async function down(args) {
  const threadId = required(args, "thread");
  return withLock(async () => {
    const registry = loadRegistry();
    const entry = registry.entries[threadId];
    if (!entry) fail(`thread ${threadId} has no preview`);
    await retire(registry, entry);
  });
}

async function gc(args) {
  const hours = Number(typeof args.hours === "string" ? args.hours : "6");
  if (!Number.isFinite(hours) || hours <= 0) fail("--hours must be a positive number");
  return withLock(async () => {
    const registry = loadRegistry();
    const ids = Object.keys(registry.entries);
    if (ids.length === 0) return;
    const lookup = threadLookup(ids);
    if (lookup === null) {
      log("bb did not answer; nothing retired");
      return;
    }
    const expired = selectExpired(ids, lookup, Date.now(), hours * 3_600_000);
    for (const { id, reason } of expired) {
      const entry = registry.entries[id];
      if (args["dry-run"] === true) log(`would retire ${entry.label} (${reason})`);
      else await retire(registry, entry);
    }
    // A preview that should run but does not (the Mini restarted) is started again by the next `up`, never here.
  });
}

function installGc(args) {
  const hours = typeof args.hours === "string" ? args.hours : "6";
  const script = fileURLToPath(import.meta.url);
  const bbPath = run("which", [BB]).stdout.trim() || BB;
  const plist = path.join(homedir(), "Library", "LaunchAgents", `${GC_LABEL}.plist`);
  const logFile = path.join(STATE_DIR, "logs", "gc.log");
  mkdirSync(path.dirname(logFile), { recursive: true });
  const text = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${GC_LABEL}</string>
  <key>ProgramArguments</key><array>
    <string>${process.execPath}</string><string>${script}</string><string>gc</string><string>--hours</string><string>${hours}</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>BB_CLI</key><string>${bbPath}</string>
    <key>HOME</key><string>${homedir()}</string>
  </dict>
  <key>StartInterval</key><integer>3600</integer>
  <key>RunAtLoad</key><false/>
  <key>StandardOutPath</key><string>${logFile}</string>
  <key>StandardErrorPath</key><string>${logFile}</string>
</dict></plist>
`;
  mkdirSync(path.dirname(plist), { recursive: true });
  writeFileSync(plist, text);
  const uid = String(process.getuid());
  run("launchctl", ["bootout", `gui/${uid}/${GC_LABEL}`]);
  runOrFail("launchctl", ["bootstrap", `gui/${uid}`, plist]);
  log(`installed ${plist}; gc runs hourly and retires previews archived for ${hours} hours`);
}

const [command] = process.argv.slice(2);
const args = parseArgs(process.argv.slice(3));
const commands = { up, iteration, list, down, gc, "install-gc": installGc };
if (!command || !(command in commands)) {
  fail(`usage: preview.mjs <${Object.keys(commands).join("|")}> [options]`);
}
await commands[command](args);
