import Foundation

/// An app module the person switches on or off in Settings.
public enum AppModuleKey: Equatable, Hashable, Sendable, CaseIterable {

    case books
    case movies
    case recipes
    case transcripts
    case finance
    case habits
    case appBlocking
}

public enum AppModulesSettingsPhase: Equatable, Sendable {

    case loading
    case content
    case error
}

/// One app module and whether the person has it switched on.
public struct AppModuleSwitch: Equatable, Sendable {

    public let key: AppModuleKey
    public var enabled: Bool

    public init(key: AppModuleKey, enabled: Bool) {
        self.key = key
        self.enabled = enabled
    }
}

/// The app modules in the order the server lists them; `failure` is why they could not be loaded.
public struct AppModulesSettingsState: Equatable, Sendable {

    public var phase: AppModulesSettingsPhase
    public var failure: FailureKind?
    public var modules: [AppModuleSwitch]
    /// Whether a switch is being written.
    public var saving: Bool

    public init(
        phase: AppModulesSettingsPhase = .loading,
        failure: FailureKind? = nil,
        modules: [AppModuleSwitch] = [],
        saving: Bool = false
    ) {
        self.phase = phase
        self.failure = failure
        self.modules = modules
        self.saving = saving
    }
}

public enum AppModulesSettingsAction: Equatable, Sendable {

    case retry
    case toggle(AppModuleKey, enabled: Bool)
}

/// What the app modules settings ask the screen for.
public enum AppModulesSettingsEffect: Equatable, Sendable {

    /// A change the server refused or could not take was taken back; the failure is nil when it was unexpected.
    case failed(FailureKind?)
}

public typealias AppModulesSettingsScreenModel =
    ScreenModel<AppModulesSettingsState, AppModulesSettingsAction, AppModulesSettingsEffect>

/// App modules settings model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedAppModulesSettingsScreenModel =
    ScriptedScreenModel<AppModulesSettingsState, AppModulesSettingsAction, AppModulesSettingsEffect>
