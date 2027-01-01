import Foundation
@preconcurrency internal import SharedSDK

/// What a pause before opening another app asks of the server, answered without a screen: the App Intents and the
/// scene's pause chip call it, and every call answers a value rather than throwing.
@MainActor
public protocol AppPauseBackend: AnyObject {

    /// Whether the App blocking app module is on for the person signed in; false when nobody is or it cannot be read.
    func isEnabled() async -> Bool
    /// The landing page, the wait and whether the way on is open during it; the defaults when they cannot be read.
    func pauseSettings() async -> AppBlockingSettings
    /// Records that a pause before opening `appName`, whose stable key is `appKey`, began on `day` (`yyyy-MM-dd`) and
    /// answers its id, or nil when it could not be recorded.
    func startPause(appName: String, appKey: String, day: String) async -> String?
    /// Whether the person was let through to the app `appKey` within the return window the settings hold, as the
    /// server's recorded pauses say; false when the window is off and when the check cannot be made.
    func wasOpenedRecently(appKey: String) async -> Bool
    /// Records how long the pause `pauseId` lasted and whether the app was opened after it; whether the server holds
    /// it.
    func endPause(pauseId: String, waitedSeconds: Int, openedTarget: Bool) async -> Bool
}

/// The Kotlin `AppBlockingSDK` for the app's system entry points: a `HomeSDK` of its own over the Keychain session of
/// the windows, with no window, no warm-up and no sync socket, as an App Intent in a process the system started has
/// no scene to take one from (docs/adr/2026-11-27-apple-system-entry-points-run-in-the-app-over-a-headless-sdk.md).
/// The app uses the one instance of the process, `shared`; the SDK is made on the first call.
@MainActor
public final class SharedAppBlockingPauses: AppPauseBackend {

    // MARK: - Shared
    public static let shared = SharedAppBlockingPauses()

    // MARK: - Dependencies
    private let makeSDK: @MainActor () -> SharedSDK.AppBlockingSDK
    private var made: SharedSDK.AppBlockingSDK?

    // MARK: - Init
    private convenience init() {
        self.init {
            SharedSDK.HomeSDK(
                sessionStorage: KeychainSessionStorage(),
                device: DeviceIdentity.current(),
                microphone: SharedSDK.Microphone(device: SharedSDK.UnavailableAudioRecorder()),
                player: SharedSDK.UnavailableAudioPlayer(),
                pushSubscriptions: SharedSDK.InMemoryPushSubscriptionStorage(),
                cacheDirectory: nil,
                dataDirectory: nil,
                wake: nil,
                sleepAlarms: nil,
                debugAlarms: nil,
                serverEnvironments: DefaultsServerEnvironmentStorage(),
                previewServerUrl: PreviewConfiguration.current.map { built in
                    { @Sendable in (PreviewConfiguration.reachable ?? built).serverURL }
                },
                // It has no directories to clear, so the next refusal in a window ends the session.
                endsRefusedSession: false
            ).appBlocking
        }
    }

    /// Over the SDK `makeSDK` returns, made on the first call; CoreKitTests pass one over a session in memory.
    init(makeSDK: @escaping @MainActor () -> SharedSDK.AppBlockingSDK) {
        self.makeSDK = makeSDK
    }

    // MARK: - Protocol conformance
    public func isEnabled() async -> Bool {
        guard let enabled = try? await sdk.isEnabled() else { return false }
        return enabled.boolValue
    }

    public func pauseSettings() async -> AppBlockingSettings {
        guard let settings = try? await sdk.pauseSettings() else { return AppBlockingSettings() }
        return SharedAppBlockingSettingsScreenModel.settings(settings)
    }

    public func startPause(appName: String, appKey: String, day: String) async -> String? {
        guard let id = try? await sdk.startPause(appName: appName, appKey: appKey, day: day) else { return nil }
        return id
    }

    public func wasOpenedRecently(appKey: String) async -> Bool {
        guard let recent = try? await sdk.wasOpenedRecently(appKey: appKey) else { return false }
        return recent.boolValue
    }

    public func endPause(pauseId: String, waitedSeconds: Int, openedTarget: Bool) async -> Bool {
        guard let recorded = try? await sdk.endPause(
            pauseId: pauseId,
            waitedSeconds: Int32(clamping: waitedSeconds),
            openedTarget: openedTarget
        ) else { return false }
        return recorded.boolValue
    }
}

// MARK: - Private
private extension SharedAppBlockingPauses {

    var sdk: SharedSDK.AppBlockingSDK {
        if let made { return made }
        let sdk = makeSDK()
        made = sdk
        return sdk
    }
}

// MARK: - Choices
/// The durations the settings offer: the wait of a pause in seconds, the return window in minutes (0 is off).
public enum AppBlockingRules {

    public static var waitChoices: [Int] {
        SharedSDK.AppBlockingRules.shared.waitChoices.map(\.intValue)
    }

    public static var returnChoices: [Int] {
        SharedSDK.AppBlockingRules.shared.returnChoices.map(\.intValue)
    }
}
