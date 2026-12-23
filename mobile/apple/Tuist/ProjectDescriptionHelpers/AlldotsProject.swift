import ProjectDescription

/// Targets and settings shared by every Apple project. The iPhone and iPad app and the Mac app are targets of their
/// own over the shared core modules, and each target names its `Platform`; every one builds natively (not Mac
/// Catalyst), for `ProjectConfiguration.architectures` only, because the Kotlin framework has no other slices. Tuist
/// sets the runpaths of each SDK itself (`Frameworks/` in an iOS bundle, `Contents/Frameworks/` in a macOS bundle).
public enum AlldotsProject {

    /// What a target is built for.
    public enum Platform {

        /// The iPhone and iPad app: `Projects/App`, `Modules/Features/*` and `Modules/Core/NoteEditor`.
        case iOS
        /// The Mac app: `Projects/MacApp` and `Modules/Mac/*`.
        case mac
        /// The core modules both apps build on.
        case all

        public var destinations: Destinations {
            switch self {
            case .iOS: [.iPhone, .iPad]
            case .mac: [.mac]
            case .all: [.iPhone, .iPad, .mac]
            }
        }

        public var deploymentTargets: DeploymentTargets {
            switch self {
            case .iOS: .iOS(ProjectConfiguration.iosMinimum)
            case .mac: .macOS(ProjectConfiguration.macosMinimum)
            case .all: .multiplatform(iOS: ProjectConfiguration.iosMinimum, macOS: ProjectConfiguration.macosMinimum)
            }
        }
    }

    /// Settings of a project at `Modules/<Group>/<Name>`. A module that imports CoreKit, directly or through another
    /// module, loads the Swift module of the Kotlin framework and needs its search path.
    public static func moduleSettings(loadsKotlinFramework: Bool) -> Settings {
        projectSettings(mobileRoot: "$(SRCROOT)/../../../..", loadsKotlinFramework: loadsKotlinFramework)
    }

    /// Settings of the app projects at `Projects/App` and `Projects/MacApp`.
    public static let appSettings = projectSettings(mobileRoot: "$(SRCROOT)/../../..", loadsKotlinFramework: true)

    /// A dynamic framework with its sources in `Sources/`.
    public static func framework(
        _ name: String,
        platform: Platform = .iOS,
        dependencies: [TargetDependency] = [],
        resources: ResourceFileElements? = nil,
        scripts: [TargetScript] = [],
        settings: SettingsDictionary = [:]
    ) -> Target {
        .target(
            name: name,
            destinations: platform.destinations,
            product: .framework,
            bundleId: "\(ProjectConfiguration.appleBundleId).\(name)",
            deploymentTargets: platform.deploymentTargets,
            infoPlist: .default,
            sources: ["Sources/**"],
            resources: resources,
            scripts: scripts,
            dependencies: dependencies,
            settings: .settings(base: settings)
        )
    }

    /// A unit test bundle with its sources in `Tests/`. It runs inside the app, which embeds the Kotlin framework
    /// that every module importing CoreKit loads: on iOS the `Alldots` target, on macOS `AlldotsMac`, whose product has
    /// the same name; the host executable's path differs between the two. Only an app's own tests link against the app executable (`BUNDLE_LOADER`). A module's tests link only the module: its
    /// project has no dependency on the app, so they may link before the app is built.
    public static func tests(
        _ name: String,
        for target: String,
        platform: Platform = .iOS,
        dependencies: [TargetDependency] = [],
        resources: ResourceFileElements? = nil
    ) -> Target {
        .target(
            name: name,
            destinations: platform.destinations,
            product: .unitTests,
            bundleId: "\(ProjectConfiguration.appleBundleId).\(name)",
            deploymentTargets: platform.deploymentTargets,
            infoPlist: .default,
            sources: ["Tests/**"],
            resources: resources,
            dependencies: [.target(name: target)] + dependencies,
            settings: .settings(base: appHost(linksAgainstApp: ProjectConfiguration.appTargets.contains(target)))
        )
    }
}

// MARK: - Kotlin framework
extension AlldotsProject {
    /// What a target's `mobile/scripts/kmp-framework` phase does with the Kotlin framework.
    public enum KotlinFrameworkPhase: String {
        /// Builds the framework for the current SDK and configuration into
        /// `mobile/shared/umbrella/build/xcode-frameworks/`, the search path of every target that loads it.
        case build = "--build-only"
        /// Copies the framework into the app bundle and signs it when signing is allowed.
        case embed = "--embed"
    }

    /// A phase that runs Gradle before the target compiles. Gradle decides itself whether the framework is up to
    /// date, so the phase runs on every build.
    public static func kotlinFrameworkScript(_ phase: KotlinFrameworkPhase) -> TargetScript {
        .pre(
            script: "\"$MOBILE_ROOT/scripts/kmp-framework\" \(phase.rawValue)",
            name: phase == .build ? "Build the Kotlin framework" : "Embed the Kotlin framework",
            basedOnDependencyAnalysis: false
        )
    }

    /// Settings of a target with a `kotlinFrameworkScript` phase: Gradle reads and writes the whole Gradle build,
    /// which a sandboxed script cannot.
    public static let kotlinFrameworkScriptSettings: SettingsDictionary = ["ENABLE_USER_SCRIPT_SANDBOXING": "NO"]
}

// MARK: - Local networking
extension AlldotsProject {
    /// A phase of an app target. The one Info.plist is shared by both configurations, so the Debug build gets the
    /// exception for plain HTTP to this machine's loopback, which a test server or a preview backend on it needs, from a
    /// phase that edits the built plist; a Release build keeps the plist its `Project.swift` declares.
    public static let localNetworkingInDebugScript: TargetScript = .post(
        script: """
        [ "$CONFIGURATION" = "Debug" ] || exit 0
        plist="$TARGET_BUILD_DIR/$INFOPLIST_PATH"
        /usr/libexec/PlistBuddy -c "Delete :NSAppTransportSecurity" "$plist" 2>/dev/null || true
        /usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true" "$plist"
        """,
        name: "Allow local networking in Debug",
        inputPaths: ["$(TARGET_BUILD_DIR)/$(INFOPLIST_PATH)"],
        basedOnDependencyAnalysis: false
    )
}

// MARK: - Private
extension AlldotsProject {
    private static func projectSettings(mobileRoot: String, loadsKotlinFramework: Bool) -> Settings {
        var base: SettingsDictionary = [
            "MOBILE_ROOT": .string(mobileRoot),
            "SWIFT_VERSION": "6.0",
            "SWIFT_STRICT_CONCURRENCY": "complete",
            "ARCHS": .string(ProjectConfiguration.architectures),
            "MARKETING_VERSION": .string(ProjectConfiguration.versionName),
            "CURRENT_PROJECT_VERSION": .string(ProjectConfiguration.versionCode),
            "ENABLE_USER_SCRIPT_SANDBOXING": "YES",
        ]
        if loadsKotlinFramework {
            base["FRAMEWORK_SEARCH_PATHS"] = [
                "$(inherited)",
                "$(MOBILE_ROOT)/shared/umbrella/build/xcode-frameworks/$(CONFIGURATION)/$(SDK_NAME)",
            ]
        }
        return .settings(base: base, configurations: [.debug(name: .debug), .release(name: .release)])
    }

    private static func appHost(linksAgainstApp: Bool) -> SettingsDictionary {
        let app = ProjectConfiguration.appName
        return [
            "TEST_HOST": .string("$(BUILT_PRODUCTS_DIR)/\(app).app/\(app)"),
            "TEST_HOST[sdk=macosx*]": .string("$(BUILT_PRODUCTS_DIR)/\(app).app/Contents/MacOS/\(app)"),
            "BUNDLE_LOADER": linksAgainstApp ? "$(TEST_HOST)" : "",
        ]
    }
}
