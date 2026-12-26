#!/usr/bin/env node
/**
 * Checks only what a mobile change touches: the tests of the changed modules, the builds those changes can break and
 * the lint of the changed files, instead of the whole `verify` pipeline. A change to the build itself (Gradle, Tuist,
 * the scripts, the lint configuration) cannot be narrowed, so it runs `scripts/verify` with every step.
 *
 *   mobile/scripts/check-changed.mjs [--base <rev>] [--ios-simulator <UDID>] [--android-serial <serial>] [--dry-run]
 *
 * The change is everything between the merge base of `--base` (default `origin/develop`) and the working tree,
 * uncommitted and untracked files included, so it can run while a change is being made. Each command runs with a time
 * limit (`CHECK_CHANGED_TIMEOUT_MINUTES`, default 20): a command that passes it is stopped and fails, so one stalled
 * test runner never holds the check. The first failing command stops the run; the summary lists every command as PASS,
 * FAIL or NOT RUN. Device commands run only on the simulator or emulator passed in, which must already be booted.
 * `--dry-run` prints the plan and runs nothing. Exit status: 0 when every command that ran passed, 1 when one failed, 2
 * for a usage error.
 */

import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { startUiTestServer, testRunnerEnvironment } from "./ui-test-server.mjs";

const MOBILE = join(dirname(fileURLToPath(import.meta.url)), "..");
const APPLE = join(MOBILE, "apple");
const REPOSITORY_PREFIX = "mobile/";
/** The core modules both apps link. */
const SHARED_BY_BOTH_APPS = new Set(["CoreKit", "DesignSystem", "Dependencies", "ItemMoves"]);

/** `ALLDOTS_MAC_DERIVED_DATA`, or a directory of the checkout's own outside it; `mac-tests` says why and does the same. */
export function macDerivedData(environment = process.env) {
  return environment.ALLDOTS_MAC_DERIVED_DATA || join(homedir(), "Library/Caches/alldots/mac-derived-data", checksum(APPLE));
}

/** What `cksum` of a line prints first, as `verify` and `mac-tests` name a checkout. */
function checksum(line) {
  return execFileSync("cksum", { input: `${line}\n`, encoding: "utf8" }).split(" ")[0];
}

/** Paths, relative to `mobile/`, that the build itself reads: a change to one runs the whole pipeline. */
const FULL_PIPELINE = [
  "scripts/",
  "gradle/",
  "build-logic/",
  "config/",
  "build.gradle.kts",
  "settings.gradle.kts",
  "gradle.properties",
  "gradlew",
  "gradlew.bat",
  "apple/Tuist/",
  "apple/Tuist.swift",
  "apple/Workspace.swift",
  "apple/.swiftlint.yml",
  "apple/.tuist-version",
];

/** The Gradle projects under `shared/` and `android/`, longest directory first, read from `settings.gradle.kts`. */
export function gradleProjects(settings) {
  const projects = [...settings.matchAll(/"(:(?:shared|android)(?::[\w-]+)+)"/g)].map((match) => match[1]);
  return projects
    .map((project) => ({ project, directory: `${project.slice(1).replaceAll(":", "/")}/` }))
    .sort((a, b) => b.directory.length - a.directory.length);
}

/** The Apple module a path under `apple/Modules/` belongs to, with the test bundle that tests it, or `null`. */
export function appleModule(path) {
  const match = /^apple\/Modules\/(Core|Features|Mac)\/(\w+)\//.exec(path);
  if (!match) return null;
  // `mac` modules belong to the Mac app alone; the core modules to both apps.
  const [, kind, name] = match;
  const target = kind === "Features" ? `${name}Feature` : name;
  return { directory: `apple/Modules/${kind}/${name}/`, target, tests: `${target}Tests`, feature: kind === "Features", mac: kind === "Mac" };
}

/**
 * What a change needs, from its paths relative to `mobile/`: `full` with the paths that force it, or the Gradle tasks,
 * the Apple test bundles and the other work the changed modules need. `appleTestsExist(module)` says whether a module
 * has a `Tests/` folder; `exists(path)` whether a changed path is still there (a deleted file is not linted, though its
 * module is still tested); `macSources` are the files of the iPhone app that the Mac app compiles too.
 */
export function planFor(paths, { projects, appleTestsExist, exists, macSources = new Set() }) {
  const full = paths.filter(
    (path) => FULL_PIPELINE.some((prefix) => (prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix)) || path.endsWith("/Project.swift"),
  );
  if (full.length > 0) return { full };

  const plan = {
    full: [],
    sharedTests: new Set(),
    androidTests: new Set(),
    androidLint: new Set(),
    androidDevice: false,
    detekt: false,
    apple: false,
    appleTests: new Set(),
    swiftFiles: [],
    mac: false,
    macTests: new Set(),
    uiTests: false,
  };
  for (const path of paths) {
    // Documentation and review rules are read by people and the review bot, not by a build or a test.
    if (path.startsWith("docs/") || path.includes("review-rules/") || path.endsWith(".md")) continue;
    if (path.startsWith("shared/")) {
      const owner = projects.find(({ directory }) => path.startsWith(directory));
      if (owner) plan.sharedTests.add(`${owner.project}:jvmTest`);
      // The shared ViewModels and their exported API: both apps compile against them, and CoreKit maps them.
      plan.detekt = true;
      plan.androidLint.add(":android:app");
      plan.apple = true;
      plan.appleTests.add("CoreKitTests");
      plan.mac = true;
    } else if (path.startsWith("android/")) {
      const owner = projects.find(({ directory }) => path.startsWith(directory));
      if (owner) {
        plan.androidTests.add(`${owner.project}:testDebugUnitTest`);
        plan.androidLint.add(owner.project);
        if (owner.project === ":android:app" || owner.project.startsWith(":android:feature:")) plan.androidDevice = true;
      }
      plan.detekt = true;
    } else if (path.startsWith("apple/Modules/Mac/") || path.startsWith("apple/Projects/MacApp/")) {
      plan.mac = true;
      if (path.endsWith(".swift") && exists(path)) plan.swiftFiles.push(path);
      const module = appleModule(path);
      if (!module) plan.macTests.add("AlldotsMacTests");
      else if (appleTestsExist(module)) plan.macTests.add(module.tests);
    } else if (path.startsWith("apple/")) {
      plan.apple = true;
      if (path.endsWith(".swift") && exists(path)) plan.swiftFiles.push(path);
      const module = appleModule(path);
      if (module) {
        if (appleTestsExist(module)) plan.appleTests.add(module.tests);
        if (SHARED_BY_BOTH_APPS.has(module.target)) {
          plan.mac = true;
          if (appleTestsExist(module)) plan.macTests.add(module.tests);
        }
        if (module.feature && path.startsWith(`${module.directory}Sources/`)) plan.uiTests = true;
      } else if (path.startsWith("apple/Projects/App/UITests/")) {
        plan.uiTests = true;
      } else if (path.startsWith("apple/Projects/App/")) {
        plan.appleTests.add("AlldotsTests");
        plan.uiTests = true;
      }
      if ([...macSources].some((source) => path === source || path.startsWith(`${source}/`))) plan.mac = true;
    }
  }
  return plan;
}

/**
 * The commands of a plan, in the order they run, each `{ name, cwd, argv, device }` (`device`: `ios`, `android` or none);
 * `uiServer` marks the command that runs against the test server `ui-test-server.mjs` starts for it.
 */
export function commandsFor(plan, { iosSimulator, androidSerial }) {
  if (plan.full.length > 0) {
    const argv = ["scripts/verify"];
    if (iosSimulator) argv.push("--ios-simulator", iosSimulator);
    if (androidSerial) argv.push("--android-serial", androidSerial);
    return [{ name: "full pipeline (the build itself changed)", cwd: MOBILE, argv, device: null }];
  }
  const commands = [{ name: "architecture rules", cwd: MOBILE, argv: ["node", "scripts/architecture.mjs"], device: null }];
  const gradleTasks = [
    ...plan.sharedTests,
    ...plan.androidTests,
    ...[...plan.androidLint].map((project) => `${project}:lintDebug`),
    ...(plan.detekt ? ["detektAll", "-PdetektAutoFix=false"] : []),
  ];
  if (gradleTasks.length > 0) {
    commands.push({ name: `gradle ${gradleTasks.filter((task) => !task.startsWith("-P")).join(" ")}`, cwd: MOBILE, argv: ["./gradlew", ...gradleTasks], device: null });
  }
  if (plan.androidDevice) {
    commands.push({ name: "Android instrumented tests", cwd: MOBILE, argv: ["./gradlew", ":android:app:connectedDebugAndroidTest"], device: "android", env: { ANDROID_SERIAL: androidSerial ?? "" } });
  }
  if (plan.apple || plan.mac) {
    if (plan.swiftFiles.length > 0) {
      commands.push({ name: "swiftlint on the changed Swift files", cwd: APPLE, argv: ["swiftlint", "lint", "--strict", "--quiet", ...plan.swiftFiles.map((path) => relative("apple", path))], device: null });
    }
    commands.push({ name: "tuist install + generate", cwd: APPLE, argv: ["sh", "-c", "tuist install && tuist generate --no-open"], device: null });
  }
  const derived = ["-workspace", "Alldots.xcworkspace", "-derivedDataPath", "build/DerivedData"];
  if (plan.apple) {
    if (plan.appleTests.size > 0) {
      commands.push({
        name: `Apple tests ${[...plan.appleTests].join(" ")}`,
        cwd: APPLE,
        argv: ["xcodebuild", "test", ...derived, "-scheme", "Alldots", "-destination", `id=${iosSimulator ?? ""}`, ...[...plan.appleTests].map((tests) => `-only-testing:${tests}`)],
        device: "ios",
      });
    }
    commands.push({ name: "iOS Simulator build", cwd: APPLE, argv: ["xcodebuild", "build", ...derived, "-scheme", "Alldots", "-destination", "generic/platform=iOS Simulator", "CODE_SIGNING_ALLOWED=NO"], device: null });
    if (plan.uiTests) {
      commands.push({ name: "Apple UI tests", cwd: APPLE, argv: ["xcodebuild", "test", ...derived, "-scheme", "AlldotsUITests", "-destination", `id=${iosSimulator ?? ""}`], device: "ios", uiServer: true });
    }
  }
  if (plan.mac) {
    if (plan.macTests.size > 0) {
      commands.push({ name: `Mac tests ${[...plan.macTests].join(" ")}`, cwd: APPLE, argv: ["../scripts/mac-tests", "--derived-data", macDerivedData(), ...plan.macTests], device: null });
    } else {
      commands.push({ name: "Mac build", cwd: APPLE, argv: ["xcodebuild", "build", "-workspace", "Alldots.xcworkspace", "-derivedDataPath", macDerivedData(), "-scheme", "AlldotsMac", "-destination", "platform=macOS,arch=arm64", "CODE_SIGNING_ALLOWED=NO"], device: null });
    }
  }
  return commands;
}

/** The files and folders of the iPhone app that the manifest of the Mac app takes, relative to `mobile/`. */
export function macAppSources(manifest) {
  return new Set([...manifest.matchAll(/"\.\.\/App\/([\w/+.-]+)"/g)].map((match) => `apple/Projects/App/${match[1]}`));
}

function git(args) {
  return execFileSync("git", args, { cwd: MOBILE, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** The paths under `mobile/` that differ from the merge base of `base`, uncommitted and untracked ones included. */
function changedPaths(base) {
  const root = git(["rev-parse", "--show-toplevel"]).trim();
  const mergeBase = git(["merge-base", base, "HEAD"]).trim();
  const tracked = execFileSync("git", ["diff", "--name-only", "--no-renames", mergeBase], { cwd: root, encoding: "utf8" });
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" });
  return [...new Set(`${tracked}\n${untracked}`.split("\n").filter((path) => path.startsWith(REPOSITORY_PREFIX)))]
    .map((path) => path.slice(REPOSITORY_PREFIX.length))
    .sort();
}

function parseArguments(argv) {
  const options = { base: "origin/develop", iosSimulator: null, androidSerial: null, dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) throw new Error(`${argument} needs a value`);
      index += 1;
      return next;
    };
    if (argument === "--base") options.base = value();
    else if (argument === "--ios-simulator") options.iosSimulator = value();
    else if (argument === "--android-serial") options.androidSerial = value();
    else if (argument === "--dry-run") options.dryRun = true;
    else throw new Error(`unknown argument ${JSON.stringify(argument)}`);
  }
  return options;
}

/** Runs `command` with its output in `log`, stopping its whole process group after `timeoutMs`. */
function run(command, log, timeoutMs) {
  return new Promise((resolve) => {
    const output = createWriteStream(log);
    output.write(`$ ${command.argv.join(" ")}   (in ${command.cwd})\n`);
    const child = spawn(command.argv[0], command.argv.slice(1), { cwd: command.cwd, env: { ...process.env, ...command.env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.pipe(output, { end: false });
    child.stderr.pipe(output, { end: false });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // The group already ended.
      }
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      output.end(`\n${error.message}\n`);
      resolve({ passed: false, reason: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      output.end();
      if (timedOut) resolve({ passed: false, reason: `stopped after ${timeoutMs / 60000} min without finishing` });
      else resolve({ passed: code === 0, reason: code === 0 ? "" : `exit ${code}` });
    });
  });
}

/**
 * Runs `command`, which with `uiServer` is given a test server of its own: started before it, its values passed as
 * `TEST_RUNNER_ALLDOTS_UI_TEST_*`, stopped after it whatever its result. A server that does not start fails the command.
 * `start` and `execute` are the server's start and the command's run, replaceable for a test.
 */
export async function runWithServer(command, log, timeoutMs, { start = startUiTestServer, execute = run } = {}) {
  if (!command.uiServer) return execute(command, log, timeoutMs);
  let server;
  try {
    server = await start();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const reason = `the test server did not start: ${message.replace(/\s*\n\s*/g, " | ")}`;
    writeFileSync(log, `$ ${command.argv.join(" ")}   (in ${command.cwd})\n${reason}\n`);
    return { passed: false, reason };
  }
  try {
    return await execute({ ...command, env: { ...command.env, ...testRunnerEnvironment(server.values) } }, log, timeoutMs);
  } finally {
    await server.stop();
  }
}

function tail(file, lines) {
  return readFileSync(file, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
}

async function main() {
  let options;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    console.error(`check-changed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  const paths = changedPaths(options.base);
  const projects = gradleProjects(readFileSync(join(MOBILE, "settings.gradle.kts"), "utf8"));
  const plan = planFor(paths, {
    projects,
    appleTestsExist: (module) => existsSync(join(MOBILE, module.directory, "Tests")),
    exists: (path) => existsSync(join(MOBILE, path)),
    macSources: macAppSources(readFileSync(join(APPLE, "Projects/MacApp/Project.swift"), "utf8")),
  });
  const commands = commandsFor(plan, options);
  console.log(`== ${paths.length} changed path(s) under mobile/ since ${options.base}`);
  if (plan.full.length > 0) console.log(`   the build itself changed: ${plan.full.join(", ")}`);
  for (const command of commands) console.log(`   ${command.name}`);
  if (paths.length === 0 || options.dryRun) return;

  const timeoutMs = Number(process.env.CHECK_CHANGED_TIMEOUT_MINUTES ?? 20) * 60000;
  const logs = join(MOBILE, "build", "check-changed", new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(logs, { recursive: true });
  const results = [];
  let failed = false;
  for (const [index, command] of commands.entries()) {
    const deviceMissing = (command.device === "ios" && !options.iosSimulator) || (command.device === "android" && !options.androidSerial);
    if (failed || deviceMissing) {
      results.push({ command, status: "NOT RUN", detail: failed ? "an earlier command failed" : `pass --${command.device === "ios" ? "ios-simulator <UDID>" : "android-serial <serial>"} to run it` });
      continue;
    }
    const log = join(logs, `${String(index + 1).padStart(2, "0")}.log`);
    console.log(`-> ${command.name}`);
    const started = Date.now();
    const outcome = await runWithServer(command, log, timeoutMs);
    const seconds = Math.round((Date.now() - started) / 1000);
    results.push({ command, status: outcome.passed ? "PASS" : "FAIL", detail: `${seconds}s${outcome.reason ? `, ${outcome.reason}` : ""}, log: ${relative(MOBILE, log)}` });
    if (!outcome.passed) {
      failed = true;
      console.log(tail(log, 40));
    }
  }
  console.log(`\n== check-changed summary (logs in ${relative(MOBILE, logs)})`);
  for (const { command, status, detail } of results) console.log(`${status.padEnd(8)} ${command.name}  (${detail})`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
