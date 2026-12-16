import Foundation

/// How one run of the preferences sync ended.
public enum AppPreferencesSyncResult: Equatable, Sendable {

    /// The device and the server agree on the preferences.
    case synced
    /// The server could not be reached or refused; the device keeps its copy and the next run tries again.
    case failed
}

/// What the app does to keep the person's appearance and layout preferences on the server and in step on every device,
/// decided in the shared layer: the fields changed on this device are written, every other field takes the server's
/// value. A run that did not finish, because the task awaiting it was cancelled, answers nil.
@MainActor
public protocol AppPreferencesService: AnyObject {

    /// Writes what the person changed on this device and takes the server's value for the rest.
    @discardableResult
    func syncAppPreferences() async -> AppPreferencesSyncResult?

    /// Nobody is signed in: forgets this device's copy of the person who was.
    func forgetAppPreferences() async

    /// A stream of its own for each call, which yields each time the device's copy changes. It ends when the
    /// iterating task is cancelled.
    func appPreferenceChanges() -> AsyncStream<Void>
}
