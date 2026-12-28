import Foundation

/// What the wake settings do to a sleep alarm: nothing, ask for a code that none is stored for, or ring until one of
/// the codes is scanned.
public enum WakeMode: Equatable, Sendable {

    case off
    case needsCode
    case active
}

/// Why the wake settings are not what the person asked for.
public enum WakeSettingsFailure: Equatable, Sendable {

    case emptyCode
    case notAuthorized
    case limitReached
    case readFailed
    case saveFailed
    case deviceFailed
}

public struct WakeSettingsState: Equatable, Sendable {

    public var requiresCode: Bool
    public var codes: [String]
    public var mode: WakeMode
    public var failure: WakeSettingsFailure?
    /// Whether `load` read the settings from the server since the screen opened.
    public var isLoaded: Bool
    /// A change is being written, or the alarms are brought in step with it.
    public var saving: Bool

    public init(
        requiresCode: Bool = false,
        codes: [String] = [],
        mode: WakeMode = .off,
        failure: WakeSettingsFailure? = nil,
        isLoaded: Bool = false,
        saving: Bool = false
    ) {
        self.requiresCode = requiresCode
        self.codes = codes
        self.mode = mode
        self.failure = failure
        self.isLoaded = isLoaded
        self.saving = saving
    }
}

public enum WakeSettingsAction: Equatable, Sendable {

    /// Reads the settings from the server, on a device whose alarms are not kept in step; a change before it answered
    /// would write this device's old copy.
    case load
    case setRequiresCode(Bool)
    case addCode(String)
    case removeCode(String)
    case dismissFailure
}

public typealias WakeSettingsScreenModel = ScreenModel<WakeSettingsState, WakeSettingsAction, Never>

/// Wake settings screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedWakeSettingsScreenModel = ScriptedScreenModel<WakeSettingsState, WakeSettingsAction, Never>
