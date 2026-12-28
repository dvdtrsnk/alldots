import Foundation

/// The backend deployment the app signs in to.
public enum ServerEnvironment: Equatable, Sendable, CaseIterable {

    case production
    case development
    /// The backend of one thread's preview; only a preview build offers it.
    case preview
}

/// The debug menu's choice of deployment: `selected` is the one the next sign-in goes to, or the one being switched to
/// while `isSwitching`.
public struct ServerEnvironmentState: Equatable, Sendable {

    public let selected: ServerEnvironment
    public let isSwitching: Bool

    public init(selected: ServerEnvironment, isSwitching: Bool) {
        self.selected = selected
        self.isSwitching = isSwitching
    }
}

public enum ServerEnvironmentAction: Equatable, Sendable {

    /// Picks `environment`; another one than the current signs the session out first.
    case select(ServerEnvironment)
}

/// The server environment screen model raises no effects.
public typealias ServerEnvironmentScreenModel = ScreenModel<ServerEnvironmentState, ServerEnvironmentAction, Never>

/// Server environment screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedServerEnvironmentScreenModel =
    ScriptedScreenModel<ServerEnvironmentState, ServerEnvironmentAction, Never>
