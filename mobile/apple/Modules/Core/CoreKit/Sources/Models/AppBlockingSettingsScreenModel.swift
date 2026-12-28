import Foundation

/// The screen the app opens on while the person pauses before opening another app.
public enum AppBlockingLandingPage: Equatable, Hashable, Sendable, CaseIterable {

    case overview
    case calendar
    case journal
}

/// What the person chose for App blocking: the page to land on, how many seconds a pause lasts and for how many
/// minutes after being let through to an app opening it again skips the pause (0 is off), and whether the way on to the
/// app is open during the wait or only once it is over.
public struct AppBlockingSettings: Equatable, Sendable {

    public var landingPage: AppBlockingLandingPage
    public var waitSeconds: Int
    public var returnMinutes: Int
    public var allowSkip: Bool

    public init(
        landingPage: AppBlockingLandingPage = .overview,
        waitSeconds: Int = 15,
        returnMinutes: Int = 0,
        allowSkip: Bool = true
    ) {
        self.landingPage = landingPage
        self.waitSeconds = waitSeconds
        self.returnMinutes = returnMinutes
        self.allowSkip = allowSkip
    }
}

/// What the recorded pauses add up to: every pause, those after which the app was never opened, and the seconds those
/// waited.
public struct AppBlockingStats: Equatable, Sendable {

    public let pauses: Int
    public let resisted: Int
    public let resistedSeconds: Int

    public init(pauses: Int, resisted: Int, resistedSeconds: Int) {
        self.pauses = pauses
        self.resisted = resisted
        self.resistedSeconds = resistedSeconds
    }
}

public enum AppBlockingSettingsPhase: Equatable, Sendable {

    case loading
    case ready
    case failed
}

/// `settings` is what the screen shows, which is the person's latest choice while it is written; `stats` is nil while
/// the pauses could not be read; `saveFailed` says the last choice was not written and `settings` is what the server
/// holds again.
public struct AppBlockingSettingsState: Equatable, Sendable {

    public var phase: AppBlockingSettingsPhase
    public var settings: AppBlockingSettings
    public var stats: AppBlockingStats?
    public var saveFailed: Bool
    public var failure: FailureKind?
    /// Whether a choice is being written.
    public var saving: Bool

    public init(
        phase: AppBlockingSettingsPhase = .loading,
        settings: AppBlockingSettings = AppBlockingSettings(),
        stats: AppBlockingStats? = nil,
        saveFailed: Bool = false,
        failure: FailureKind? = nil,
        saving: Bool = false
    ) {
        self.phase = phase
        self.settings = settings
        self.stats = stats
        self.saveFailed = saveFailed
        self.failure = failure
        self.saving = saving
    }
}

public enum AppBlockingSettingsAction: Equatable, Sendable {

    case setLandingPage(AppBlockingLandingPage)
    case setWaitSeconds(Int)
    case setReturnMinutes(Int)
    case setAllowSkip(Bool)
    case retry
}

/// The App blocking app module was switched off.
public enum AppBlockingSettingsEffect: Equatable, Sendable {

    case close
}

public typealias AppBlockingSettingsScreenModel =
    ScreenModel<AppBlockingSettingsState, AppBlockingSettingsAction, AppBlockingSettingsEffect>

/// App blocking settings model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedAppBlockingSettingsScreenModel =
    ScriptedScreenModel<AppBlockingSettingsState, AppBlockingSettingsAction, AppBlockingSettingsEffect>
