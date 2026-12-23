import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { appleModule, commandsFor, gradleProjects, macAppSources, macDerivedData, planFor } from "./check-changed.mjs";

const projects = gradleProjects(readFileSync(new URL("../settings.gradle.kts", import.meta.url), "utf8"));
const context = { projects, appleTestsExist: () => true, exists: () => true };
const names = (paths, devices = { iosSimulator: "SIM", androidSerial: "EMU" }) =>
  commandsFor(planFor(paths, context), devices).map((command) => command.argv.join(" "));

test("the Gradle projects come from settings, longest directory first", () => {
  assert.deepEqual(
    projects.map(({ project }) => project).sort(),
    [":android:app", ":android:core:ui", ":android:feature:home", ":android:feature:settings", ":shared:core", ":shared:data", ":shared:domain", ":shared:presentation", ":shared:umbrella"],
  );
  assert.ok(projects.findIndex(({ project }) => project === ":android:feature:home") < projects.findIndex(({ project }) => project === ":android:app"));
});

test("an Apple path names its module and test bundle", () => {
  assert.deepEqual(appleModule("apple/Modules/Features/Journal/Sources/A.swift"), { directory: "apple/Modules/Features/Journal/", target: "JournalFeature", tests: "JournalFeatureTests", feature: true, mac: false });
  assert.deepEqual(appleModule("apple/Modules/Core/DesignSystem/Sources/B.swift"), { directory: "apple/Modules/Core/DesignSystem/", target: "DesignSystem", tests: "DesignSystemTests", feature: false, mac: false });
  assert.deepEqual(appleModule("apple/Modules/Mac/MacTasks/Sources/C.swift"), { directory: "apple/Modules/Mac/MacTasks/", target: "MacTasks", tests: "MacTasksTests", feature: false, mac: true });
  assert.equal(appleModule("apple/Projects/App/Sources/App.swift"), null);
});

for (const path of ["scripts/verify", "gradle/libs.versions.toml", "build-logic/src/main/kotlin/x.kts", "settings.gradle.kts", "apple/Tuist/Package.swift", "apple/Modules/Features/Journal/Project.swift", "apple/.swiftlint.yml"]) {
  test(`${path} runs the whole pipeline`, () => {
    assert.deepEqual(planFor([path], context).full, [path]);
    assert.deepEqual(names([path]), ["scripts/verify --ios-simulator SIM --android-serial EMU"]);
  });
}

test("a feature's Swift runs its lint, its tests, the iOS build and the UI tests, nothing of Android", () => {
  const commands = names(["apple/Modules/Features/Journal/Sources/Layers/JournalScreen.swift"]);
  assert.ok(commands.some((command) => command.startsWith("swiftlint lint --strict --quiet Modules/Features/Journal/")));
  assert.ok(commands.some((command) => command.includes("-only-testing:JournalFeatureTests") && command.includes("id=SIM")));
  assert.ok(commands.some((command) => command.includes("generic/platform=iOS Simulator")));
  assert.ok(commands.some((command) => command.includes("-scheme AlldotsUITests")));
  assert.ok(!commands.some((command) => command.includes("gradlew")));
  assert.ok(!commands.some((command) => command.includes("platform=macOS")));
});

test("a deleted Swift file is not linted, and its module is still tested", () => {
  const plan = planFor(["apple/Modules/Features/Journal/Sources/Gone.swift"], { ...context, exists: () => false });
  const commands = commandsFor(plan, { iosSimulator: "SIM" }).map((command) => command.argv.join(" "));
  assert.ok(!commands.some((command) => command.startsWith("swiftlint")));
  assert.ok(commands.some((command) => command.includes("-only-testing:JournalFeatureTests")));
});

test("a core module's tests run without the UI tests", () => {
  const commands = names(["apple/Modules/Core/DesignSystem/Sources/PaperBackground.swift"]);
  assert.ok(commands.some((command) => command.includes("-only-testing:DesignSystemTests")));
  assert.ok(!commands.some((command) => command.includes("AlldotsUITests")));
});

test("a module both apps link also runs its tests on macOS or builds the Mac app, an iPhone module does neither", () => {
  const mac = (path, appleTestsExist = () => true) =>
    commandsFor(planFor([path], { ...context, appleTestsExist }), {})
      .map((command) => command.argv.join(" "))
      .filter((command) => command.includes("mac-tests") || command.includes("AlldotsMac"));
  assert.match(mac("apple/Modules/Core/CoreKit/Sources/A.swift").join(), / CoreKitTests$/);
  assert.match(mac("apple/Modules/Core/DesignSystem/Sources/A.swift").join(), / DesignSystemTests$/);
  assert.match(mac("apple/Modules/Core/Dependencies/Sources/A.swift", () => false).join(), /-scheme AlldotsMac/);
  assert.deepEqual(mac("apple/Modules/Core/NoteEditor/Sources/A.swift"), []);
  assert.deepEqual(mac("apple/Modules/Features/Journal/Sources/A.swift"), []);
});

test("a Mac module runs its lint and its tests on macOS, outside the checkout, and nothing of iOS", () => {
  const commands = names(["apple/Modules/Mac/MacTasks/Sources/A.swift", "apple/Projects/MacApp/Sources/B.swift"]);
  assert.ok(commands.some((command) => command.startsWith("swiftlint lint --strict --quiet Modules/Mac/MacTasks/Sources/A.swift")));
  assert.ok(commands.some((command) => /^\.\.\/scripts\/mac-tests --derived-data \S+ MacTasksTests AlldotsMacTests$/.test(command)));
  assert.ok(!commands.some((command) => command.includes("iOS Simulator") || command.includes("id=SIM")));
});

test("a file of the iPhone app that the Mac app compiles too adds the Mac build", () => {
  const macSources = macAppSources(readFileSync(new URL("../apple/Projects/MacApp/Project.swift", import.meta.url), "utf8"));
  assert.ok(macSources.has("apple/Projects/App/Sources/UndoBridge.swift"));
  const plan = (path) => planFor([path], { ...context, macSources });
  assert.equal(plan("apple/Projects/App/Sources/UndoBridge.swift").mac, true);
  assert.equal(plan("apple/Projects/App/Resources/AppIcon.icon/icon.json").mac, true);
  assert.equal(plan("apple/Projects/App/Sources/AppScene.swift").mac, false);
});

test("shared Kotlin runs its module's JVM tests, detekt, the Android lint, CoreKit's tests and the Mac build", () => {
  const commands = names(["shared/presentation/src/commonMain/kotlin/A.kt"]);
  const gradle = commands.find((command) => command.startsWith("./gradlew"));
  assert.match(gradle, /:shared:presentation:jvmTest/);
  assert.match(gradle, /:android:app:lintDebug/);
  assert.match(gradle, /detektAll -PdetektAutoFix=false/);
  assert.doesNotMatch(gradle, /:shared:data:jvmTest/);
  assert.ok(commands.some((command) => command.includes("-only-testing:CoreKitTests")));
  assert.ok(commands.some((command) => command.startsWith("xcodebuild build") && command.includes("-scheme AlldotsMac")));
  assert.ok(!commands.some((command) => command.includes("AlldotsUITests")));
});

test("an Android feature runs its unit tests, its lint and the instrumented tests, nothing of Apple", () => {
  const commands = names(["android/feature/home/src/main/kotlin/Home.kt"]);
  const gradle = commands.find((command) => command.startsWith("./gradlew :android:feature:home"));
  assert.match(gradle, /:android:feature:home:testDebugUnitTest/);
  assert.match(gradle, /:android:feature:home:lintDebug/);
  assert.ok(commands.includes("./gradlew :android:app:connectedDebugAndroidTest"));
  assert.ok(!commands.some((command) => command.startsWith("xcodebuild")));
});

test("documentation and review rules run only the architecture rules", () => {
  assert.deepEqual(names(["docs/verify.md", "android/review-rules/rules.md"]), ["node scripts/architecture.mjs"]);
});

test("the Mac app builds in the directory ALLDOTS_MAC_DERIVED_DATA names, otherwise in one of the checkout's own", () => {
  assert.equal(macDerivedData({ ALLDOTS_MAC_DERIVED_DATA: "/tmp/mac" }), "/tmp/mac");
  assert.match(macDerivedData({}), /\/Library\/Caches\/alldots\/mac-derived-data\/\d+$/);
});
