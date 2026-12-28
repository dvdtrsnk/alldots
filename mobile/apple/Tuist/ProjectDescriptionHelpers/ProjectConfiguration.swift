import ProjectDescription

/// Identity, version, minimum OS versions and architectures of the Apple app. The identity, version and minimum
/// values are also in mobile/gradle/project.properties (appleBundleId, frameworkName, versionName, versionCode,
/// iosMinimum, macosMinimum), which the Kotlin framework is built from; both files must agree.
public enum ProjectConfiguration {
    /// Product, workspace and display name of both apps, and the target and scheme of the iPhone and iPad app.
    public static let appName = "Alldots"
    /// Target, module and scheme of the Mac app, whose product is `appName` too.
    public static let macAppTarget = "AlldotsMac"
    static let appTargets = [appName, macAppTarget]
    public static let appleBundleId = "app.alldots"
    public static let frameworkName = "SharedSDK"
    public static let versionName = "0.1.0"
    public static let versionCode = "1"
    public static let iosMinimum = "27.0"
    public static let macosMinimum = "26.0"
    /// `ARCHS` of every Tuist project and of the Swift packages. It must match the slices of the Kotlin framework:
    /// the Kotlin Apple targets of mobile/shared/umbrella/build.gradle.kts (iosArm64, iosSimulatorArm64,
    /// macosArm64) and the architecture check in mobile/scripts/kmp-framework, which rejects any other value.
    public static let architectures = "arm64"

    /// Which build of the app is generated: `TUIST_ALLDOTS_VARIANT=dev tuist generate` makes the dev build, anything
    /// else the production one.
    public static let variant: AppVariant =
        Environment.alldotsVariant.getString(default: "prod") == "dev" ? .dev : .prod
}

/// The two builds of the iPhone app and of the Mac app. Production is the App Store and TestFlight build on
/// `api.alldots.app`; dev is the build installed by hand on `api-dev.alldots.app`, with its own bundle id so that both
/// live on one device.
public enum AppVariant {
    case prod
    case dev

    /// The value of `AlldotsVariant` in the Info.plist, which `BuildVariant` of the app reads.
    public var key: String { self == .dev ? "dev" : "prod" }
    public var bundleId: String { self == .dev ? "\(ProjectConfiguration.appleBundleId).dev" : ProjectConfiguration.appleBundleId }
    public var displayName: String { self == .dev ? "\(ProjectConfiguration.appName) Dev" : ProjectConfiguration.appName }
    /// The app icon: `AppIcon.icon` for production, and `AppIconDev` (the light mark) for the dev build, to tell the two
    /// apart: a set of the iPhone app's `Assets.xcassets` and the Mac app's `AppIconDev.icon`.
    public var iconName: String { self == .dev ? "AppIconDev" : "AppIcon" }
    /// The `ServerEnvironment.key` the app signs in to until another one is chosen; empty means production.
    public var defaultServerEnvironment: String { self == .dev ? "development" : "" }
}
