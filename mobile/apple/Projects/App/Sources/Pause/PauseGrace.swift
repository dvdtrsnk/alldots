import Foundation

/// The few seconds after a pause let the person through to an app, in which the pause before that same app is skipped
/// once: opening the app is what starts the automation again, so without it the app would pause before every opening it
/// was let through. It is per app, so letting the person through to one app pauses the next one, and the run that finds
/// it open uses it up, so opening the app again afterwards pauses again. It is held in the memory of the process and
/// nowhere else, so a process that ended forgets it and the next opening pauses again.
@MainActor
final class PauseGrace {

    // MARK: - Shared
    static let shared = PauseGrace()

    // MARK: - Dependencies
    private let window: TimeInterval
    private let now: @MainActor () -> Date
    private var closesAt: [String: Date] = [:]

    // MARK: - Init
    init(window: TimeInterval = 8, now: @escaping @MainActor () -> Date = { Date() }) {
        self.window = window
        self.now = now
    }

    // MARK: - Methods
    /// Whether the window of `appName` is open, without using it up.
    func isOpen(for appName: String) -> Bool {
        guard let closesAt = closesAt[AppBlockingCatalog.normalize(appName)] else { return false }
        return now() < closesAt
    }

    /// Answers whether the pause before `appName` is skipped now, and uses the window up: only the run the opening
    /// started again is skipped.
    func take(for appName: String) -> Bool {
        let key = AppBlockingCatalog.normalize(appName)
        defer { closesAt[key] = nil }
        guard let closesAt = closesAt[key] else { return false }
        return now() < closesAt
    }

    /// Starts the window of `appName` now; one that is open starts again.
    func open(for appName: String) {
        let current = now()
        closesAt = closesAt.filter { current < $0.value }
        closesAt[AppBlockingCatalog.normalize(appName)] = current.addingTimeInterval(window)
    }
}
