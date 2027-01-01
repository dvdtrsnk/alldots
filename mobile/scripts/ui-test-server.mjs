#!/usr/bin/env node
/**
 * A throwaway backend for the Apple UI tests: a Postgres and the API of the built `backend/`, on free loopback ports,
 * in a new temporary directory, with one owner who has shared one project, holds projects of their own and has one card
 * in the Inbox.
 *
 *   mobile/scripts/ui-test-server.mjs [--backend <directory>]
 *
 * It prints one JSON line `{"serverUrl", "email", "password", "sharedProjectName"}` on standard output once the server answers
 * and keeps running. It stops, with the API, the Postgres and the temporary directory removed, on SIGINT, SIGTERM or
 * SIGHUP and once the process that started it is gone, so that a parent that died takes it along. Everything else it
 * says goes to standard error. The temporary directory is the only place it writes; the backend must have been built
 * (`pnpm install --frozen-lockfile && pnpm run build` in `backend/`). Exit status: 0 after a requested stop, 1 when the
 * server could not start, 2 for a usage error.
 */

import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const MOBILE = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BACKEND = join(MOBILE, "..", "backend");
const SHARED_PROJECT_NAME = "UI test shared project";
/** Invited to the shared project and never registered, so the invitation keeps waiting. */
const GUEST_EMAIL = "guest@alldots.test";
const TASK_TITLE = "UI test task";
const EVENT_TITLE = "UI test event";
const INBOX_CARD_NAME = "UI test Inbox card";
/** Before any day a flow opens, so that the captured item shows in no Journal a flow looks at. */
const INBOX_ITEM_DATE = "2026-01-05";
/**
 * The projects of the owner's own tenant, which the all-projects list shows, each with the one tag that puts it in its
 * section of that list: three sections in this order, the first holding two projects, so that the project tree and the
 * section flows find projects without a project below them to move, a section that keeps a project when another leaves
 * it, and a section to drop on. The first has a subpage in its notes, for the flow that opens it.
 */
export const OWN_PROJECTS = [
  { name: "UI test own project one", tag: "UI test tag one", subpage: "UI test subpage" },
  { name: "UI test own project two", tag: "UI test tag one" },
  { name: "UI test own project three", tag: "UI test tag two" },
  { name: "UI test own project four", tag: "UI test tag three" },
];
const HTTP_TIMEOUT_MS = 30_000;
const HEALTH_TIMEOUT_MS = 90_000;
const CARD_TIMEOUT_MS = 30_000;
const SHARE_TIMEOUT_MS = 60_000;

const run = promisify(execFile);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (message) => process.stderr.write(`ui-test-server: ${message}\n`);

/** The options of the command line: `{ backend }` (an absolute path), or throws an `Error` naming what is wrong. */
export function parseArguments(argv, defaultBackend = DEFAULT_BACKEND) {
  const options = { backend: resolve(defaultBackend) };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument !== "--backend") throw new Error(`unknown argument ${JSON.stringify(argument)}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error("--backend needs a directory");
    options.backend = resolve(value);
    index += 1;
  }
  return options;
}

/** The files of a built backend this script runs, from `backend`, and which of them `exists` does not find. */
export function buildFiles(backend, platform = process.platform, architecture = process.arch) {
  const data = join(backend, "packages", "data", "dist", "db");
  return {
    postgresPackages: join(backend, "node_modules", ".pnpm"),
    postgresPrefix: `@embedded-postgres+${platform}-${architecture}@`,
    migrate: join(data, "runMigrationsCli.js"),
    seed: join(data, "runSeedCli.js"),
    verifyTenancy: join(data, "verifyTenancyCli.js"),
    api: join(backend, "services", "alldots-api", "dist", "serve.js"),
  };
}

/** The directory of the Postgres binaries the backend installs, or `null` when it installed none for this machine. */
export function findPostgresBin(backend, listDirectory = readdirSync, platform = process.platform, architecture = process.arch) {
  const files = buildFiles(backend, platform, architecture);
  let entries;
  try {
    entries = listDirectory(files.postgresPackages);
  } catch {
    return null;
  }
  const match = entries.find((name) => name.startsWith(files.postgresPrefix));
  if (!match) return null;
  return join(files.postgresPackages, match, "node_modules", "@embedded-postgres", `${platform}-${architecture}`, "native", "bin");
}

/** An error message naming what a backend lacks, or `null` when everything the server needs is there. */
export function missingBuild(backend, exists = existsSync, listDirectory = readdirSync) {
  const files = buildFiles(backend);
  const missing = [files.migrate, files.seed, files.verifyTenancy, files.api].filter((file) => !exists(file));
  if (findPostgresBin(backend, listDirectory) === null) missing.push(`${files.postgresPackages} (the embedded Postgres)`);
  if (missing.length === 0) return null;
  return `${backend} is not built: ${missing.join(", ")} missing; run \`pnpm install --frozen-lockfile && pnpm run build\` in ${backend}`;
}

/** The one line the server prints when it is ready. */
export function readyLine({ serverUrl, email, password }) {
  return `${JSON.stringify({ serverUrl, email, password, sharedProjectName: SHARED_PROJECT_NAME })}\n`;
}

/** Runs `fn` with a new directory under `parent`, and removes the directory afterwards, also when `fn` throws. */
export async function withTemporaryDirectory(parent, fn) {
  const directory = await mkdtemp(join(parent, "alldots-ui-test-"));
  try {
    return await fn(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * One function that runs each of `steps` once, in order, however often it is called, and that finishes after every step
 * ran even when one of them failed. It resolves to the steps' errors.
 */
export function createShutdown(steps) {
  let running = null;
  return () => {
    running ??= (async () => {
      const errors = [];
      for (const step of steps) {
        try {
          await step();
        } catch (error) {
          errors.push(error);
        }
      }
      return errors;
    })();
    return running;
  };
}

/** The environment that hands the server's values to the UI tests: `xcodebuild` passes `TEST_RUNNER_<NAME>` on as `<NAME>`. */
export function testRunnerEnvironment({ serverUrl, email, password, sharedProjectName }) {
  return {
    TEST_RUNNER_ALLDOTS_UI_TEST_SERVER_URL: serverUrl,
    TEST_RUNNER_ALLDOTS_UI_TEST_EMAIL: email,
    TEST_RUNNER_ALLDOTS_UI_TEST_PASSWORD: password,
    TEST_RUNNER_ALLDOTS_UI_TEST_SHARED_PROJECT_NAME: sharedProjectName,
  };
}

/**
 * Runs this script as a child process, waits for its ready line and answers `{ values, stop }`; `stop()` sends the
 * child SIGTERM, which stops it cleanly, and resolves once it has gone. Rejects with the child's own message when it
 * ends first or says nothing within `timeoutMs`.
 */
export function startUiTestServer({ script = fileURLToPath(import.meta.url), args = [], timeoutMs = 300_000 } = {}) {
  return new Promise((resolveStart, reject) => {
    const child = spawn(process.execPath, [script, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let messages = "";
    let settled = false;
    const ended = new Promise((done) => child.once("close", done));
    const stop = async () => {
      child.kill("SIGTERM");
      const killer = setTimeout(() => child.kill("SIGKILL"), 30_000);
      await ended;
      clearTimeout(killer);
    };
    const settle = (fail, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (fail) stop().then(() => reject(value), () => reject(value));
      else resolveStart(value);
    };
    const timer = setTimeout(() => settle(true, new Error(`the test server printed nothing within ${timeoutMs / 1000} s\n${messages.trimEnd()}`)), timeoutMs);
    child.stderr.on("data", (chunk) => {
      messages += chunk;
    });
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const line = output.split("\n", 1)[0];
      if (!output.includes("\n")) return;
      try {
        settle(false, { values: JSON.parse(line), stop });
      } catch {
        settle(true, new Error(`the test server printed a line that is not JSON: ${line}`));
      }
    });
    child.once("error", (error) => settle(true, error));
    child.once("close", (code) => settle(true, new Error(`the test server ended with exit ${code} before it was ready\n${messages.trimEnd()}`)));
  });
}

/** A free port on the loopback. */
async function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

/** A request to the API, answering the parsed JSON body; a refusal throws with the status and the body. */
async function request(serverUrl, method, path, { token, body } = {}) {
  const headers = { accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${serverUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text.slice(0, 500)}`);
  return text.length === 0 ? null : JSON.parse(text);
}

async function waitForHealth(serverUrl, exited) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (exited()) throw new Error("the API stopped before it answered");
    try {
      const response = await fetch(`${serverUrl}/healthz`, { signal: AbortSignal.timeout(3000) });
      if (response.ok) return;
    } catch {
      // Not up yet.
    }
    await sleep(500);
  }
  throw new Error(`the API did not answer /healthz within ${HEALTH_TIMEOUT_MS / 1000} s`);
}

/** `text` with every occurrence of each secret replaced, for output that may reach a shared log. */
export function redact(text, secrets) {
  return secrets.reduce((result, secret) => (secret ? result.split(secret).join("<redacted>") : result), text);
}

function tail(file, lines = 30) {
  try {
    return readFileSync(file, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
  } catch {
    return "";
  }
}

/** Starts Postgres in `directory`; answers its port, the superuser's password and the function that stops it. */
async function startPostgres(backend, directory) {
  const bin = findPostgresBin(backend);
  const data = join(directory, "pgdata");
  const password = randomBytes(18).toString("hex");
  const port = await freePort();
  const passwordFile = join(directory, "pgpass");
  writeFileSync(passwordFile, password, { mode: 0o600 });
  const env = { ...process.env, LC_ALL: "en_US.UTF-8" };
  await run(join(bin, "initdb"), ["-D", data, "-U", "postgres", "--pwfile", passwordFile, "--auth=scram-sha-256", "--encoding=UTF8"], { env });
  rmSync(passwordFile, { force: true });
  const flags = [
    `-p ${port}`,
    "-h 127.0.0.1",
    "-c unix_socket_directories=",
    "-c max_connections=100",
    "-c max_locks_per_transaction=2048",
    "-c fsync=off",
    "-c synchronous_commit=off",
    "-c full_page_writes=off",
  ].join(" ");
  const logFile = join(directory, "postgres.log");
  await run(join(bin, "pg_ctl"), ["-D", data, "-l", logFile, "-o", flags, "-w", "start"], { env });
  const stop = () => run(join(bin, "pg_ctl"), ["-D", data, "-m", "immediate", "-w", "stop"], { env });
  return { port, password, stop, logFile };
}

/** `ALTER ROLE` takes no bind parameter, so Postgres itself quotes the role and the password into the statement. */
async function setRolePassword(client, role, password) {
  const { rows } = await client.query("SELECT format('ALTER ROLE %I PASSWORD %L', $1::text, $2::text) AS statement", [role, password]);
  await client.query(rows[0].statement);
}

/** Creates the database, migrates and seeds it, sets the passwords of the runtime roles. */
async function prepareDatabase(backend, postgres, passwords) {
  const require = createRequire(join(backend, "services", "alldots-api", "package.json"));
  const { Client } = require("pg");
  const url = (user, password, database) => `postgresql://${user}:${password}@127.0.0.1:${postgres.port}/${database}`;
  const database = "alldots_ui_test";
  const files = buildFiles(backend);
  const admin = new Client({ connectionString: url("postgres", postgres.password, "postgres") });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${database}`);
  } finally {
    await admin.end();
  }
  const owner = url("postgres", postgres.password, database);
  const env = { ...process.env, DATABASE_URL: owner };
  await run(process.execPath, [files.migrate], { cwd: backend, env });
  const roles = new Client({ connectionString: owner });
  await roles.connect();
  try {
    await setRolePassword(roles, "alldots_data", passwords.data);
    await setRolePassword(roles, "alldots_side", passwords.side);
  } finally {
    await roles.end();
  }
  await run(process.execPath, [files.seed], { cwd: backend, env });
  await run(process.execPath, [files.verifyTenancy], { cwd: backend, env });
  return url("alldots_data", passwords.data, database);
}

/** Starts the API; answers the child and whether it already ended. */
function startApi(backend, directory, port, databaseUrl, setupToken) {
  const files = buildFiles(backend);
  const logFile = join(directory, "api.log");
  const aiGatewayToken = randomBytes(24).toString("hex");
  const credentialsKey = randomBytes(32).toString("base64");
  const out = openSync(logFile, "a");
  const child = spawn(process.execPath, [files.api], {
    cwd: backend,
    stdio: ["ignore", out, out],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: "production",
      ALLDOTS_TENANT_SCOPE: "strict",
      ALLDOTS_API_DATABASE_URL: databaseUrl,
      SETUP_TOKEN: setupToken,
      PORT: String(port),
      LISTEN_HOST: "127.0.0.1",
      APP_BASE_URL: `http://127.0.0.1:${port}`,
      APP_VERSION: "ui-test",
      FILES_STORAGE_DIR: join(directory, "files"),
      MAIL_ATTACHMENTS_DIR: join(directory, "mail-attachments"),
      AI_GATEWAY_INTERNAL_TOKEN: aiGatewayToken,
      CREDENTIALS_MASTER_KEY: credentialsKey,
    },
  });
  closeSync(out);
  let ended = false;
  child.once("exit", () => {
    ended = true;
  });
  const stop = async () => {
    if (ended) return;
    child.kill("SIGTERM");
    for (let waited = 0; !ended && waited < 10_000; waited += 100) await sleep(100);
    if (!ended) child.kill("SIGKILL");
  };
  return { child, stop, logFile, hasEnded: () => ended, secrets: [databaseUrl, setupToken, aiGatewayToken, credentialsKey] };
}

/** The owner, signed in, the shared project with its task and event, and the Inbox card, all made through the API. */
async function createOwnerAndContent(serverUrl, setupToken, owner) {
  await request(serverUrl, "POST", "/api/setup", {
    token: setupToken,
    body: { email: owner.email, password: owner.password, displayName: "UI test" },
  });
  const login = await request(serverUrl, "POST", "/api/auth/login", {
    body: { email: owner.email, password: owner.password, platform: "ios", deviceId: randomUUID(), deviceName: "UI test", deviceKind: "iphone" },
  });
  const shared = await shareProject(serverUrl, login.token);
  await createSpaceContent(serverUrl, login.token, shared, login.user.id);
  await createOwnProjects(serverUrl, login.token);
  await createInboxCard(serverUrl, login.token);
}

/**
 * One Inbox card that proposes a task and may go into the shared project. The server has no model that would propose one: an item
 * without text gets a card that asks for clarification without a model, and the revision gives that card its proposal.
 */
export async function createInboxCard(serverUrl, token, send = request, { timeoutMs = CARD_TIMEOUT_MS, pollMs = 200 } = {}) {
  const { databases } = await send(serverUrl, "GET", "/api/databases", { token });
  const inbox = databases.find((database) => database.ownerModuleId === "inbox");
  const tasks = databases.find((database) => database.key === "tasks");
  if (!inbox || !tasks) throw new Error("the owner has no Inbox or no tasks database");
  await send(serverUrl, "POST", `/api/databases/${inbox.id}/items`, {
    token,
    body: { properties: { text: "", date: INBOX_ITEM_DATE, time: "09:00" } },
  });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { cards } = await send(serverUrl, "GET", "/api/inbox/cards", { token });
    if (cards.length > 0) {
      const [card] = cards;
      await send(serverUrl, "POST", `/api/proposals/${card.cardId}/revise`, {
        token,
        body: {
          entityKind: "database",
          target: tasks.id,
          properties: { name: INBOX_CARD_NAME, status: "notDone" },
          message: "Seeded for the UI tests",
          ifVersion: card.version,
        },
      });
      return;
    }
    if (Date.now() >= deadline) throw new Error(`the Inbox item got no card within ${timeoutMs / 1000} s`);
    await sleep(pollMs);
  }
}

/** The projects of `OWN_PROJECTS` in the owner's own tenant with their subpages, each tagged with its tag, made first. */
export async function createOwnProjects(serverUrl, token, send = request) {
  const catalog = await send(serverUrl, "GET", "/api/databases", { token });
  const projects = catalog.databases.find((database) => database.key === "projects");
  if (!projects) throw new Error("the owner has no projects database");
  const { properties } = await send(serverUrl, "GET", `/api/properties?databaseId=${projects.id}`, { token });
  const tags = properties.find((property) => property.key === "tags");
  if (!tags) throw new Error("the projects database has no tags property");
  const tagKeys = new Map();
  for (const { tag } of OWN_PROJECTS) {
    if (tagKeys.has(tag)) continue;
    const option = await send(serverUrl, "POST", `/api/properties/${tags.id}/options`, { token, body: { label: tag } });
    tagKeys.set(tag, option.key);
  }
  for (const { name, tag, subpage } of OWN_PROJECTS) {
    const project = await send(serverUrl, "POST", `/api/databases/${projects.id}/items`, {
      token,
      body: { properties: { name, status: "inProgress", tags: [tagKeys.get(tag)] } },
    });
    if (subpage) await send(serverUrl, "POST", `/api/items/${project.id}/page/subpages`, { token, body: { title: subpage } });
  }
}

/**
 * One project of the owner shared with a guest, once the server has moved it into its space: `{ spaceId, projectId }`.
 * A share that fails or does not finish in time throws with the state it was left in and the error code of its failure.
 */
export async function shareProject(serverUrl, token, send = request, { timeoutMs = SHARE_TIMEOUT_MS, pollMs = 250 } = {}) {
  const { databases } = await send(serverUrl, "GET", "/api/databases", { token });
  const projects = databases.find((database) => database.key === "projects");
  if (!projects) throw new Error("the owner has no projects database");
  const project = await send(serverUrl, "POST", `/api/databases/${projects.id}/items`, {
    token,
    body: { properties: { name: SHARED_PROJECT_NAME, status: "inProgress" } },
  });
  const path = `/api/projects/${project.id}/sharing`;
  await send(serverUrl, "POST", path, {
    token,
    body: { invitations: [{ email: GUEST_EMAIL, role: "editor" }], calendarWriteThrough: true },
  });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { sharing } = await send(serverUrl, "GET", path, { token });
    if (sharing.state === "shared") return { spaceId: sharing.spaceId, projectId: project.id };
    const left = `state ${sharing.state}, error ${sharing.failure?.errorCode ?? "none"}`;
    if (sharing.state === "failed") throw new Error(`the project could not be shared: ${left}`);
    if (Date.now() >= deadline) throw new Error(`the project was not shared within ${timeoutMs / 1000} s: ${left}`);
    await sleep(pollMs);
  }
}

/** Today's date, as `YYYY-MM-DD`, in the time zone `timeZone`. */
export function dayInTimeZone(timeZone, now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/**
 * One task of the shared project and one all-day event of it, each dated today in the time zone of its space; the task
 * is assigned to the owner and the event is in the space's default calendar.
 */
export async function createSpaceContent(serverUrl, token, { spaceId, projectId }, ownerId, send = request) {
  const { spaces } = await send(serverUrl, "GET", "/api/spaces", { token });
  const space = spaces.find((entry) => entry.id === spaceId);
  if (typeof space?.timezone !== "string") throw new Error("the space of the shared project has no time zone");
  const base = `/api/spaces/${spaceId}`;
  const catalog = await send(serverUrl, "GET", `${base}/api/databases`, { token });
  const databaseOf = (key) => {
    const found = catalog.databases.find((database) => database.key === key);
    if (!found) throw new Error(`the space has no ${key} database`);
    return found.id;
  };
  const relations = [{ propertyKey: "project", targetItemIds: [projectId] }];
  await send(serverUrl, "POST", `${base}/api/databases/${databaseOf("tasks")}/items`, {
    token,
    body: {
      properties: { name: TASK_TITLE, status: "notDone", date: dayInTimeZone(space.timezone), assignees: [ownerId] },
      relations,
    },
  });
  await send(serverUrl, "POST", `${base}/api/databases/${databaseOf("events")}/items`, {
    token,
    body: { properties: { name: EVENT_TITLE, date: dayInTimeZone(space.timezone) }, relations },
  });
}

async function main() {
  let options;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    log(error.message);
    process.exit(2);
  }
  const problem = missingBuild(options.backend);
  if (problem) {
    log(problem);
    process.exit(1);
  }

  const directory = await mkdtemp(join(tmpdir(), "alldots-ui-test-"));
  const stoppers = [];
  const shutdown = createShutdown([
    async () => {
      for (const stop of stoppers.toReversed()) await stop();
    },
    () => rm(directory, { recursive: true, force: true }),
  ]);
  const stopRequested = async () => {
    const errors = await shutdown();
    for (const error of errors) log(`cleanup: ${error.message}`);
    process.exit(errors.length === 0 ? 0 : 1);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stopRequested);
  const parent = process.ppid;
  setInterval(() => {
    if (process.ppid !== parent) void stopRequested();
  }, 1000).unref();

  try {
    const postgres = await startPostgres(options.backend, directory);
    stoppers.push(postgres.stop);
    const passwords = { data: randomBytes(18).toString("hex"), side: randomBytes(18).toString("hex") };
    const databaseUrl = await prepareDatabase(options.backend, postgres, passwords);
    const port = await freePort();
    const setupToken = randomBytes(24).toString("hex");
    const api = startApi(options.backend, directory, port, databaseUrl, setupToken);
    stoppers.push(api.stop);
    const serverUrl = `http://127.0.0.1:${port}`;
    try {
      await waitForHealth(serverUrl, api.hasEnded);
    } catch (error) {
      throw new Error(`${error.message}\n${redact(tail(api.logFile), [...api.secrets, passwords.data, passwords.side])}`);
    }
    const owner = { email: "ui-test@alldots.test", password: randomBytes(12).toString("hex") };
    await createOwnerAndContent(serverUrl, setupToken, owner);
    process.stdout.write(readyLine({ serverUrl, ...owner }));
  } catch (error) {
    log(`could not start: ${error.message}`);
    for (const failure of await shutdown()) log(`cleanup: ${failure.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  await main();
}
