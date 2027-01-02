/**
 * Tests of verify and kmp-framework that need no real toolchain: the JDK range both accept, which belongs to the
 * pinned Gradle version, the SwiftLint version verify requires, the commands verify's apple step runs, and the Gradle
 * task, heap and embed folder kmp-framework picks for each Xcode SDK and configuration. Each test runs a copy of the
 * script in a scratch mobile directory with fake `java`, `swiftlint`, `tuist`, `xcodebuild`, `xcrun` and `gradlew`
 * executables, so neither Gradle, Xcode nor SwiftLint runs: the scratch directory has no Gradle project, a fake that
 * is not told to succeed fails, and the fakes that succeed record what they were asked to do. Only kmp-framework's
 * lookup without JAVA_HOME asks this Mac's /usr/libexec/java_home.
 */
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
const MOBILE = path.resolve(SCRIPTS, "..");
const WRAPPER_PROPERTIES = "gradle/wrapper/gradle-wrapper.properties";
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const onMac = process.platform === "darwin";
const onAppleSilicon = onMac && process.arch === "arm64";

const temporaryDirectories = [];
after(() => {
  for (const dir of temporaryDirectories) rmSync(dir, { recursive: true, force: true });
});

function scratch() {
  const dir = mkdtempSync(path.join(tmpdir(), "mobile-toolchain-"));
  temporaryDirectories.push(dir);
  return dir;
}

function write(file, text, executable = false) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  if (executable) chmodSync(file, 0o755);
}

/** A directory with `bin/java` that reports `version` the way a JDK does, on stderr. */
function fakeJdk(version) {
  const home = path.join(scratch(), `jdk-${version}`);
  write(path.join(home, "bin/java"), `#!/bin/sh\necho 'openjdk version "${version}" 2026-01-20' >&2\n`, true);
  return home;
}

/** A scratch mobile directory holding a copy of `scripts` and the real Gradle wrapper properties. */
function mobileWith(...scripts) {
  const root = path.join(scratch(), "mobile");
  mkdirSync(path.join(root, "scripts"), { recursive: true });
  for (const script of scripts) {
    copyFileSync(path.join(SCRIPTS, script), path.join(root, "scripts", script));
    chmodSync(path.join(root, "scripts", script), 0o755);
  }
  write(path.join(root, WRAPPER_PROPERTIES), readFileSync(path.join(MOBILE, WRAPPER_PROPERTIES), "utf8"));
  return root;
}

function run(file, args, env) {
  const result = spawnSync(file, args, { encoding: "utf8", env });
  return { status: result.status, output: result.stdout + result.stderr };
}

/** The lines verify prints under "Missing:" for a prerequisite that failed. */
function missingLines(output) {
  return output.split("\n").filter((line) => /^ {3}- /.test(line));
}

describe("verify: the JDK range", () => {
  const verifyAndroid = (javaHome, root = mobileWith("verify")) =>
    run(path.join(root, "scripts/verify"), ["android"], {
      PATH: SYSTEM_PATH,
      HOME: scratch(),
      JAVA_HOME: javaHome,
      ANDROID_HOME: scratch(),
    });

  for (const version of ["17.0.21", "21.0.13", "23.0.2"]) {
    it(`accepts JDK ${version}`, () => {
      const { output } = verifyAndroid(fakeJdk(version));
      assert.deepEqual(missingLines(output), [], output);
      assert.match(output, new RegExp(`PASS \\(JDK ${version.replaceAll(".", "\\.")} \\(JAVA_HOME\\)`), output);
    });
  }

  for (const version of ["27", "24", "16.0.2", "1.8.0_402"]) {
    it(`rejects JDK ${version} up front, naming the range and the Gradle version`, () => {
      const { status, output } = verifyAndroid(fakeJdk(version));
      assert.equal(status, 1, output);
      const missing = missingLines(output);
      assert.equal(missing.length, 1, output);
      assert.match(missing[0], new RegExp(`is Java ${version.replaceAll(".", "\\.")}; the build runs on JDK 17 to 23 only .*Gradle 8\\.13`));
      assert.match(output, /NOT RUN +gradle assemble \+ unit tests \+ lint/);
    });
  }

  it("fails when the wrapper pins another Gradle than the one the range is for", () => {
    const root = mobileWith("verify");
    const file = path.join(root, WRAPPER_PROPERTIES);
    const text = readFileSync(file, "utf8");
    assert.ok(text.includes("gradle-8.13-bin.zip"), `${WRAPPER_PROPERTIES} no longer pins Gradle 8.13; update this test`);
    writeFileSync(file, text.replace("gradle-8.13-bin.zip", "gradle-8.14-bin.zip"));
    const { status, output } = verifyAndroid(fakeJdk("21.0.13"), root);
    assert.equal(status, 1, output);
    assert.match(missingLines(output).join("\n"), /pins Gradle 8\.14, but the JDK range 17 to 23 is the one for Gradle 8\.13/);
  });
});

describe("verify: the SwiftLint pin", () => {
  /** Runs `verify apple` with fake Apple tools and a .swiftlint.yml of `config`; `swiftlint` reports `version`. */
  const verifyApple = (config, version) => {
    const root = mobileWith("verify");
    if (config !== null) write(path.join(root, "apple/.swiftlint.yml"), config);
    write(path.join(root, "apple/.tuist-version"), "4.213.0\n");
    const bin = path.join(scratch(), "bin");
    write(path.join(bin, "xcodebuild"), '#!/bin/sh\n[ "$1" = -version ] && { echo "Xcode 26.0"; echo "Build version 17A1"; exit 0; }\nexit 1\n', true);
    write(path.join(bin, "tuist"), '#!/bin/sh\n[ "$1" = version ] && { echo 4.213.0; exit 0; }\nexit 1\n', true);
    if (version !== null) write(path.join(bin, "swiftlint"), `#!/bin/sh\n[ "$1" = version ] && { echo ${version}; exit 0; }\nexit 3\n`, true);
    return run(path.join(root, "scripts/verify"), ["apple"], {
      PATH: `${bin}:${SYSTEM_PATH}`,
      HOME: scratch(),
      JAVA_HOME: fakeJdk("21.0.13"),
    });
  };
  const swiftlintLines = (output) => missingLines(output).filter((line) => /swiftlint/i.test(line));

  it("accepts the version .swiftlint.yml pins, also quoted and with a comment", () => {
    for (const config of ["swiftlint_version: 0.65.1\n", "included:\n  - Sources\nswiftlint_version: \"0.65.1\" # the pin\n"]) {
      const { output } = verifyApple(config, "0.65.1");
      assert.deepEqual(swiftlintLines(output), [], output);
      if (onMac && process.arch === "arm64") assert.match(output, /PASS \(.*SwiftLint 0\.65\.1/, output);
    }
  });

  it("fails another SwiftLint version, before swiftlint lint runs", () => {
    const { status, output } = verifyApple("swiftlint_version: 0.65.1\n", "0.64.0");
    assert.equal(status, 1, output);
    assert.deepEqual(swiftlintLines(output), ["   - swiftlint is 0.64.0, but mobile/apple/.swiftlint.yml pins 0.65.1 (swiftlint_version)"]);
    assert.match(output, /NOT RUN +swiftlint lint --strict/);
  });

  it("fails a configuration without swiftlint_version, or without one exact version", () => {
    let { output } = verifyApple("included:\n  - Sources\n", "0.65.1");
    assert.deepEqual(swiftlintLines(output), ["   - mobile/apple/.swiftlint.yml has no swiftlint_version, the SwiftLint version this repository pins"]);
    ({ output } = verifyApple(null, "0.65.1"));
    assert.match(swiftlintLines(output).join("\n"), /has no swiftlint_version/);
    ({ output } = verifyApple("swiftlint_version: '>= 0.65.0'\n", "0.65.1"));
    assert.deepEqual(swiftlintLines(output), ["   - swiftlint_version in mobile/apple/.swiftlint.yml is '>= 0.65.0', which is not one exact version"]);
  });

  it("fails when swiftlint is not on PATH, naming the pinned version", () => {
    const { output } = verifyApple("swiftlint_version: 0.65.1\n", null);
    assert.deepEqual(swiftlintLines(output), ["   - swiftlint is not on PATH; install SwiftLint 0.65.1, the version mobile/apple/.swiftlint.yml pins"]);
  });
});

describe("verify: the apple step's commands", { skip: !onAppleSilicon && "verify's apple step runs on Apple silicon only" }, () => {
  const UDID = "0A1B2C3D-0000-4000-8000-00000000A1B2";
  const END = "<end of call>";
  /** The testing environment of a test target as build-for-testing writes it into the macOS xctestrun. */
  const TESTING_ENVIRONMENT = {
    DYLD_FRAMEWORK_PATH: "__TESTROOT__/Debug:__SHAREDFRAMEWORKS__",
    DYLD_LIBRARY_PATH: "__TESTROOT__/Debug:__PLATFORMS__/MacOSX.platform/Developer/usr/lib",
    __XPC_DYLD_FRAMEWORK_PATH: "__TESTROOT__/Debug",
    __XPC_DYLD_LIBRARY_PATH: "__TESTROOT__/Debug",
    XCODE_SCHEME_NAME: "Alldots",
  };
  const environmentXml = Object.entries(TESTING_ENVIRONMENT)
    .map(([key, value]) => `<key>${key}</key><string>${value}</string>`)
    .join("");
  const targetXml = (argumentsXml) =>
    `<dict>${argumentsXml}<key>TestingEnvironmentVariables</key><dict>${environmentXml}</dict></dict>`;
  const XCTESTRUN = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CoreKitTests</key>${targetXml("<key>CommandLineArguments</key><array><string>-AppleLocale</string><string>en_US</string></array>")}<key>AlldotsTests</key>${targetXml("")}<key>__xctestrun_metadata__</key><dict><key>FormatVersion</key><integer>1</integer></dict></dict></plist>`;
  /**
   * Runs `verify apple` plus `args` with fake Apple tools that succeed. The fake xcodebuild records each call's
   * arguments; a test writes a result bundle whose summary reports one passed test, `uiTestsPassed` for the UI test
   * scheme and `macTestsPassed` for the macOS tests. Returns the output and every recorded xcodebuild call but `-version`, as an argument list.
   */
  const verifyApple = (args = [], { uiTestsPassed = 1, macTestsPassed = 1, serverFails = false } = {}) => {
    const root = mobileWith("verify", "mac-tests");
    write(path.join(root, "apple/.swiftlint.yml"), "swiftlint_version: 0.65.1\n");
    write(path.join(root, "apple/.tuist-version"), "4.213.0\n");
    const bin = path.join(scratch(), "bin");
    const calls = path.join(scratch(), "xcodebuild-calls");
    const macDerivedData = path.join(scratch(), "mac-derived-data");
    write(
      path.join(bin, "xcodebuild"),
      `#!/bin/sh
[ "$1" = -version ] && { echo "Xcode 26.0"; echo "Build version 17A1"; exit 0; }
printf '%s\\n' "$@" '${END}' >>"$CALLS"
action=$1
while [ $# -gt 1 ]; do
    case $1 in
        -scheme) scheme=$2 ;; -resultBundlePath) bundle=$2 ;; -derivedDataPath) derived=$2 ;; -destination) destination=$2 ;;
    esac
    shift
done
if [ "$action" = build-for-testing ] && [ "$destination" = platform=macOS,arch=arm64 ]; then
    mkdir -p "$derived/Build/Products"
    cat >"$derived/Build/Products/\${scheme}_macosx27.2-arm64.xctestrun" <<'PLIST'
${XCTESTRUN}
PLIST
fi
[ "$action" = test ] || [ "$action" = test-without-building ] || exit 0
{ echo "tests $scheme"; } >>"$SERVER_EVENTS"
env | grep '^TEST_RUNNER_' | sort >"$CALLS.$scheme.env"
passed=1
[ "$scheme" = AlldotsUITests ] && passed=$UI_TESTS_PASSED
[ "$action" = test-without-building ] && passed=$MAC_TESTS_PASSED
mkdir -p "$bundle" && printf '{"passedTests":%s,"failedTests":0}' "$passed" >"$bundle/summary.json"
`,
      true,
    );
    write(
      path.join(bin, "xcrun"),
      `#!/bin/sh
if [ "$1" = simctl ]; then echo "    iPhone 17 (${UDID}) (Booted)"; exit 0; fi
if [ "$1" = xcresulttool ]; then
    while [ $# -gt 1 ]; do [ "$1" = --path ] && bundle=$2; shift; done
    exec cat "$bundle/summary.json"
fi
exit 1
`,
      true,
    );
    write(path.join(bin, "tuist"), '#!/bin/sh\n[ "$1" = version ] && echo 4.213.0\nexit 0\n', true);
    write(path.join(bin, "swiftlint"), '#!/bin/sh\n[ "$1" = version ] && echo 0.65.1\nexit 0\n', true);
    // A stand-in for the test server: it prints the ready line, records when it starts and stops, and stops on
    // SIGTERM, as the real one does.
    write(
      path.join(root, "scripts/ui-test-server.mjs"),
      `import { appendFileSync } from "node:fs";
const events = process.env.SERVER_EVENTS;
if (process.env.SERVER_FAILS) { process.stderr.write("ui-test-server: the backend is not built\\n"); process.exit(1); }
appendFileSync(events, "start\\n");
process.stdout.write(JSON.stringify({ serverUrl: "http://127.0.0.1:4100", email: "ui@alldots.test", password: "pw", sharedProjectName: "UI test shared project" }) + "\\n");
setInterval(() => {}, 1000);
process.on("SIGTERM", () => { appendFileSync(events, "stop\\n"); process.exit(0); });
`,
    );
    const events = path.join(scratch(), "server-events");
    writeFileSync(events, "");
    const result = run(path.join(root, "scripts/verify"), ["apple", ...args], {
      PATH: `${bin}:${path.dirname(process.execPath)}:${SYSTEM_PATH}`,
      HOME: scratch(),
      JAVA_HOME: fakeJdk("21.0.13"),
      CALLS: calls,
      ALLDOTS_MAC_DERIVED_DATA: macDerivedData,
      UI_TESTS_PASSED: String(uiTestsPassed),
      MAC_TESTS_PASSED: String(macTestsPassed),
      SERVER_EVENTS: events,
      ...(serverFails ? { SERVER_FAILS: "1" } : {}),
    });
    const recorded = existsSync(calls) ? readFileSync(calls, "utf8") : "";
    const xcodebuild = recorded
      .split(`${END}\n`)
      .filter(Boolean)
      .map((call) => call.replace(/\n$/, "").split("\n"));
    const serverEvents = readFileSync(events, "utf8").trim().split("\n").filter(Boolean);
    const runnerEnvironment = (scheme) => {
      const file = `${calls}.${scheme}.env`;
      return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : null;
    };
    return { ...result, root, macDerivedData, xcodebuild, serverEvents, runnerEnvironment };
  };

  /** A call as "<action> <scheme> <configuration or -> <destination>", plus "unsigned" for CODE_SIGNING_ALLOWED=NO. */
  const shown = (call) => {
    const value = (flag) => (call.includes(flag) ? call[call.indexOf(flag) + 1] : "-");
    const unsigned = call.includes("CODE_SIGNING_ALLOWED=NO") ? " unsigned" : "";
    return `${call[0]} ${value("-scheme")} ${value("-configuration")} ${value("-destination")}${unsigned}`;
  };

  const BUILDS = ["Debug", "Release"].flatMap((configuration) =>
    ["iOS Simulator", "iOS", "macOS"].map((platform) => `build ${platform === "macOS" ? "AlldotsMac" : "Alldots"} ${configuration} generic/platform=${platform} unsigned`),
  );

  /** The iPhone app's unit tests and its UI tests (a scheme of their own) are both built without a device. */
  const IOS_TEST_BUILDS = ["Alldots", "AlldotsUITests"].map((scheme) => `build-for-testing ${scheme} - generic/platform=iOS Simulator unsigned`);

  /** On macOS the tests are built, then run from a copy of their xctestrun. */
  const MACOS_TESTS = ["build-for-testing AlldotsMac - platform=macOS,arch=arm64", "test-without-building - - platform=macOS,arch=arm64"];

  it("builds Debug and Release for the iOS Simulator, an iOS device and macOS, then the iOS unit and UI tests, then tests on macOS", () => {
    const { status, output, root, macDerivedData, xcodebuild } = verifyApple();
    assert.equal(status, 0, output);
    assert.deepEqual(xcodebuild.map(shown), [...BUILDS, ...IOS_TEST_BUILDS, ...MACOS_TESTS], output);
    for (const call of xcodebuild.filter((call) => call[0] !== "test-without-building")) {
      assert.equal(call[call.indexOf("-workspace") + 1], "Alldots.xcworkspace", call.join(" "));
      const derivedData = call.includes("AlldotsMac") ? macDerivedData : path.join(root, "apple/build/DerivedData");
      assert.equal(call[call.indexOf("-derivedDataPath") + 1], derivedData, call.join(" "));
    }
    for (const configuration of ["Debug", "Release"]) {
      assert.match(output, new RegExp(`^  PASS +build ${configuration}, iOS device +\\d+s`, "m"), output);
    }
  });

  it("runs the macOS tests from a copy of their xctestrun that loads no framework from the build products directory and does not symbolicate in the test host", () => {
    const { status, output, macDerivedData, xcodebuild } = verifyApple();
    assert.equal(status, 0, output);
    const products = path.join(macDerivedData, "Build/Products");
    const copy = path.join(products, "AlldotsMac_macosx-bundled.xctestrun");
    const run = xcodebuild.find((call) => call[0] === "test-without-building");
    assert.equal(run[run.indexOf("-xctestrun") + 1], copy, run.join(" "));
    const converted = spawnSync("plutil", ["-convert", "json", "-o", "-", copy], { encoding: "utf8" });
    assert.equal(converted.status, 0, converted.stderr);
    const xctestrun = JSON.parse(converted.stdout);
    for (const target of ["CoreKitTests", "AlldotsTests"]) {
      assert.deepEqual(
        xctestrun[target].TestingEnvironmentVariables,
        {
          DYLD_FRAMEWORK_PATH: "__SHAREDFRAMEWORKS__",
          DYLD_LIBRARY_PATH: "__PLATFORMS__/MacOSX.platform/Developer/usr/lib",
          XCODE_SCHEME_NAME: "Alldots",
        },
        target,
      );
    }
    const symbolication = ["-XCTDisableAggressiveSymbolication", "YES"];
    assert.deepEqual(xctestrun.CoreKitTests.CommandLineArguments, ["-AppleLocale", "en_US", ...symbolication]);
    assert.deepEqual(xctestrun.AlldotsTests.CommandLineArguments, symbolication);
    assert.deepEqual(xctestrun.__xctestrun_metadata__, { FormatVersion: 1 });
  });

  it("lists the tests and the UI tests on an iOS simulator as NOT RUN without --ios-simulator, naming the flag", () => {
    const { output } = verifyApple();
    assert.match(output, /^  NOT RUN +test on an iOS simulator +pass --ios-simulator <UDID> to run it$/m, output);
    assert.match(output, /^  NOT RUN +UI tests on an iOS simulator +pass --ios-simulator <UDID> to run it; AlldotsUITests runs on iOS only$/m, output);
  });

  it("runs the Alldots tests and then the AlldotsUITests scheme on the simulator --ios-simulator names", () => {
    const { status, output, xcodebuild } = verifyApple(["--ios-simulator", UDID]);
    assert.equal(status, 0, output);
    assert.deepEqual(
      xcodebuild.map(shown),
      [...BUILDS, ...IOS_TEST_BUILDS, ...MACOS_TESTS, `test Alldots - id=${UDID}`, `test AlldotsUITests - id=${UDID}`],
      output,
    );
    assert.match(output, new RegExp(`^  PASS +UI tests on iOS simulator ${UDID} +\\d+s +1 tests passed$`, "m"), output);
    assert.doesNotMatch(output, /NOT RUN/, output);
  });

  it("runs the UI tests between the start and the stop of a test server, whose values they get as TEST_RUNNER_ variables", () => {
    const { status, output, serverEvents, runnerEnvironment } = verifyApple(["--ios-simulator", UDID]);
    assert.equal(status, 0, output);
    // The server is started for the UI tests only: the tests on macOS (whose run names no scheme) and on the simulator
    // run before it and without its values.
    assert.deepEqual(serverEvents, ["tests ", "tests Alldots", "start", "tests AlldotsUITests", "stop"], output);
    assert.deepEqual(runnerEnvironment("Alldots"), [], output);
    assert.deepEqual(
      runnerEnvironment("AlldotsUITests"),
      [
        "TEST_RUNNER_ALLDOTS_UI_TEST_EMAIL=ui@alldots.test",
        "TEST_RUNNER_ALLDOTS_UI_TEST_PASSWORD=pw",
        "TEST_RUNNER_ALLDOTS_UI_TEST_SERVER_URL=http://127.0.0.1:4100",
        "TEST_RUNNER_ALLDOTS_UI_TEST_SHARED_PROJECT_NAME=UI test shared project",
      ],
      output,
    );
  });

  it("stops the test server also when the UI tests fail", () => {
    const { status, serverEvents, output } = verifyApple(["--ios-simulator", UDID], { uiTestsPassed: 0 });
    assert.equal(status, 1, output);
    assert.deepEqual(serverEvents.slice(-3), ["start", "tests AlldotsUITests", "stop"], output);
  });

  it("fails the UI tests with the server's message, and runs none, when the test server does not start", () => {
    const { status, output, serverEvents, runnerEnvironment } = verifyApple(["--ios-simulator", UDID], { serverFails: true });
    assert.equal(status, 1, output);
    assert.match(output, new RegExp(`^  FAIL +UI tests on iOS simulator ${UDID} `, "m"), output);
    assert.match(output, /the test server did not start:/, output);
    assert.match(output, /ui-test-server: the backend is not built/, output);
    assert.equal(serverEvents.includes("tests AlldotsUITests"), false, output);
    assert.equal(runnerEnvironment("AlldotsUITests"), null, output);
  });

  it("fails the macOS tests when none of them passed, as with a name that matches nothing", () => {
    const { status, output } = verifyApple([], { macTestsPassed: 0 });
    assert.equal(status, 1, output);
    assert.match(output, /^  FAIL +test on macOS /m, output);
    assert.match(output, /mac-tests: no test ran/, output);
  });

  it("fails the UI tests when their result bundle reports no passed test", () => {
    const { status, output } = verifyApple(["--ios-simulator", UDID], { uiTestsPassed: 0 });
    assert.equal(status, 1, output);
    assert.match(output, new RegExp(`^  FAIL +UI tests on iOS simulator ${UDID} `, "m"), output);
    assert.match(output, /a test run must pass at least one test and fail none/, output);
  });
});

describe("kmp-framework: the SDK and the configuration", { skip: !onMac && "kmp-framework runs on macOS only" }, () => {
  /** Runs kmp-framework in `mode` as an Xcode build phase would; the fake gradlew prints each argument in brackets. */
  const phase = (mode, env) => {
    const root = mobileWith("kmp-framework");
    write(path.join(root, "gradlew"), '#!/bin/sh\nprintf "gradlew"\nprintf " [%s]" "$@"\necho\n', true);
    return run(path.join(root, "scripts/kmp-framework"), [mode], {
      CONFIGURATION: "Debug",
      ARCHS: "arm64",
      TARGET_BUILD_DIR: scratch(),
      BUILT_PRODUCTS_DIR: scratch(),
      HOME: scratch(),
      PATH: SYSTEM_PATH,
      JAVA_HOME: fakeJdk("21.0.13"),
      ...env,
    });
  };
  const lines = (output) => output.trim().split("\n");
  /** What the fake gradlew prints for `task`: a Release build also hands Gradle its larger heap, as one argument. */
  const gradleCall = (configuration, task) =>
    `gradlew ${configuration === "Release" ? "[-Dorg.gradle.jvmargs=-Xmx4g -Dfile.encoding=UTF-8] " : ""}[${task}] [--no-daemon]`;
  const SDKS = [
    { sdk: "iphoneos27.1", target: "IosArm64", core: "CoreKit.framework/Frameworks", app: "Alldots.app/Frameworks" },
    { sdk: "iphonesimulator27.1", target: "IosSimulatorArm64", core: "CoreKit.framework/Frameworks", app: "Alldots.app/Frameworks" },
    { sdk: "macosx27.0", target: "MacosArm64", core: "CoreKit.framework/Versions/A/Frameworks", app: "Alldots.app/Contents/Frameworks" },
  ];

  for (const { sdk, target, core } of SDKS) {
    for (const configuration of ["Debug", "Release"]) {
      it(`--build-only runs exactly assemble${configuration}AppleFrameworkForXcode${target} for ${sdk}, ${configuration}`, () => {
        const { status, output } = phase("--build-only", {
          SDK_NAME: sdk,
          CONFIGURATION: configuration,
          FRAMEWORKS_FOLDER_PATH: core,
          WRAPPER_EXTENSION: "framework",
        });
        assert.equal(status, 0, output);
        assert.deepEqual(lines(output), [gradleCall(configuration, `:shared:umbrella:assemble${configuration}AppleFrameworkForXcode${target}`)]);
      });
    }
  }

  for (const { sdk, app } of SDKS) {
    it(`--embed runs embedAndSignAppleFrameworkForXcode for the app's ${app} on ${sdk}`, () => {
      for (const configuration of ["Debug", "Release"]) {
        const { status, output } = phase("--embed", {
          SDK_NAME: sdk,
          CONFIGURATION: configuration,
          FRAMEWORKS_FOLDER_PATH: app,
          WRAPPER_EXTENSION: "app",
        });
        assert.equal(status, 0, output);
        assert.deepEqual(lines(output), [gradleCall(configuration, ":shared:umbrella:embedAndSignAppleFrameworkForXcode")]);
      }
    });
  }

  it("--embed refuses the other platform's frameworks folder and a target that is no app, without running Gradle", () => {
    const refused = [
      { SDK_NAME: "iphoneos27.1", FRAMEWORKS_FOLDER_PATH: "Alldots.app/Contents/Frameworks", WRAPPER_EXTENSION: "app" },
      { SDK_NAME: "iphonesimulator27.1", FRAMEWORKS_FOLDER_PATH: "Alldots.app/Contents/Frameworks", WRAPPER_EXTENSION: "app" },
      { SDK_NAME: "macosx27.0", FRAMEWORKS_FOLDER_PATH: "Alldots.app/Frameworks", WRAPPER_EXTENSION: "app" },
      { SDK_NAME: "iphoneos27.1", FRAMEWORKS_FOLDER_PATH: "CoreKit.framework/Frameworks", WRAPPER_EXTENSION: "framework" },
      { SDK_NAME: "macosx27.0", FRAMEWORKS_FOLDER_PATH: "Alldots.app/Contents/Frameworks" },
    ];
    for (const env of refused) {
      const { status, output } = phase("--embed", env);
      assert.equal(status, 2, `${JSON.stringify(env)}\n${output}`);
      assert.deepEqual(lines(output), [
        `error: kmp-framework: only the application target embeds the Kotlin framework (got FRAMEWORKS_FOLDER_PATH '${env.FRAMEWORKS_FOLDER_PATH}')`,
      ]);
    }
  });

  it("fails an SDK, a configuration or architectures it builds no framework for, without running Gradle", () => {
    const cases = [
      [{ SDK_NAME: "appletvos27.0" }, "unsupported SDK 'appletvos27.0'; supported are iphoneos, iphonesimulator and macosx"],
      [{ SDK_NAME: "xrsimulator27.0" }, "unsupported SDK 'xrsimulator27.0'; supported are iphoneos, iphonesimulator and macosx"],
      [{ SDK_NAME: "iphoneos27.1", CONFIGURATION: "Profile" }, "unsupported configuration 'Profile'; only Debug and Release exist"],
      [{ SDK_NAME: "iphoneos27.1", ARCHS: "arm64 x86_64" }, "unsupported architectures 'arm64 x86_64'; the Kotlin framework is built for arm64 only"],
    ];
    for (const [env, message] of cases) {
      const { status, output } = phase("--build-only", { FRAMEWORKS_FOLDER_PATH: "CoreKit.framework/Frameworks", ...env });
      assert.equal(status, 2, output);
      assert.deepEqual(lines(output), [`error: kmp-framework: ${message}`]);
    }
  });
});

describe("kmp-framework: the JDK range", { skip: !onMac && "kmp-framework runs on macOS only" }, () => {
  /** Runs `kmp-framework --build-only` as a macOS Debug build phase would; the fake gradlew prints what it got. */
  const buildPhase = (env) => {
    const root = mobileWith("kmp-framework");
    write(path.join(root, "gradlew"), '#!/bin/sh\necho "gradlew JAVA_HOME=${JAVA_HOME:-} $*"\n', true);
    return run(path.join(root, "scripts/kmp-framework"), ["--build-only"], {
      CONFIGURATION: "Debug",
      SDK_NAME: "macosx26.0",
      ARCHS: "arm64",
      TARGET_BUILD_DIR: scratch(),
      BUILT_PRODUCTS_DIR: scratch(),
      FRAMEWORKS_FOLDER_PATH: "CoreKit.framework/Versions/A/Frameworks",
      HOME: scratch(),
      PATH: SYSTEM_PATH,
      ...env,
    });
  };

  it("runs Gradle with a JAVA_HOME inside the range", () => {
    const home = fakeJdk("21.0.13");
    const { status, output } = buildPhase({ JAVA_HOME: home });
    assert.equal(status, 0, output);
    assert.match(output, new RegExp(`gradlew JAVA_HOME=${home} :shared:umbrella:assembleDebugAppleFrameworkForXcodeMacosArm64 --no-daemon`));
  });

  it("fails a JAVA_HOME outside the range without running Gradle", () => {
    for (const version of ["27", "16.0.2"]) {
      const home = fakeJdk(version);
      const { status, output } = buildPhase({ JAVA_HOME: home });
      assert.equal(status, 2, output);
      assert.match(output, new RegExp(`error: kmp-framework: JAVA_HOME is '${home}', which runs Java ${version.split(".")[0]}; the build runs only on JDK 17 to 23 .*Gradle 8\\.13`));
      assert.doesNotMatch(output, /gradlew/);
    }
  });

  it("never runs Gradle on a java from PATH outside the range when JAVA_HOME is not set", () => {
    // /usr/libexec/java_home answers from this Mac's registered JDKs, so either one of the range runs Gradle, or the
    // script fails; the java 27 on PATH may never run it.
    const bin = path.dirname(path.join(fakeJdk("27"), "bin/java"));
    const { status, output } = buildPhase({ PATH: `${bin}:${SYSTEM_PATH}` });
    if (status === 2) {
      assert.match(output, /java on PATH \(.*\) runs Java 27; set JAVA_HOME to a JDK of that range/);
      assert.doesNotMatch(output, /gradlew/);
      return;
    }
    assert.equal(status, 0, output);
    const javaHome = /gradlew JAVA_HOME=(\S*) /.exec(output)?.[1];
    assert.ok(javaHome, `Gradle ran on the java from PATH, which is Java 27:\n${output}`);
    const version = spawnSync(path.join(javaHome, "bin/java"), ["-version"], { encoding: "utf8" }).stderr;
    const major = Number(/version "(?:1\.)?(\d+)/.exec(version)?.[1]);
    assert.ok(major >= 17 && major <= 23, `java_home chose ${javaHome}, which runs Java ${major}`);
  });
});

describe("the JDK range", () => {
  const values = (script) => {
    const text = readFileSync(path.join(SCRIPTS, script), "utf8");
    return Object.fromEntries(
      ["java_gradle", "minimum_java", "maximum_java"].map((name) => {
        const found = [...text.matchAll(new RegExp(`^${name}=(\\S+)$`, "gm"))];
        assert.equal(found.length, 1, `${script} must assign ${name} exactly once`);
        return [name, found[0][1]];
      }),
    );
  };

  it("is the same in verify and kmp-framework, and is the one for the wrapper's Gradle version", () => {
    const verify = values("verify");
    assert.deepEqual(values("kmp-framework"), verify);
    const wrapper = /^distributionUrl=.*\/gradle-([0-9.]+)-[a-z]+\.zip$/m.exec(readFileSync(path.join(MOBILE, WRAPPER_PROPERTIES), "utf8"));
    assert.equal(wrapper?.[1], verify.java_gradle, "the wrapper pins another Gradle than the one the JDK range is for");
  });
});
