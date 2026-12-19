import Foundation

/// Turning the Sleep Focus off when the alarm stops: the app opens a bundled shortcut by its name through the
/// Shortcuts URL scheme. The shortcut turns the Focus off and ends by opening the app again. The request is kept in
/// the device's defaults, because the alarm's Stop button runs in the app's process before its scene is on screen;
/// the scene takes it when it becomes active.
public final class SleepModeOff: @unchecked Sendable {

    /// The name of the bundled shortcut. It is not translated: the URL finds the shortcut by this exact name.
    public static let shortcutName = "Alldots Sleep Mode Off"
    /// How old a request may be and still run: a stop long ago is not acted on when the app opens later.
    public static let maxAge: TimeInterval = 15 * 60

    private let defaults: UserDefaults
    /// Keeps the read of a request and its removal one step, so two callers cannot both take the same request.
    private let lock = NSLock()
    private let enabledKey = "sleepModeOffEnabled"
    private let requestKey = "sleepModeOffRequestedAt"

    public static let standard = SleepModeOff()

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    /// Whether the person wants the Sleep Focus turned off when the alarm stops.
    public var isEnabled: Bool {
        get { defaults.bool(forKey: enabledKey) }
        set { defaults.set(newValue, forKey: enabledKey) }
    }

    /// Forgets the switch and a request that waits, so the next person's alarm does not run the shortcut of the one
    /// who signed out.
    public func reset() {
        lock.withLock {
            defaults.removeObject(forKey: enabledKey)
            defaults.removeObject(forKey: requestKey)
        }
    }

    /// Notes that the alarm stopped; answers whether the shortcut is to run, which it is only when the person turned
    /// it on.
    @discardableResult
    public func request(at now: Date = Date()) -> Bool {
        guard isEnabled else { return false }
        lock.withLock { defaults.set(now.timeIntervalSince1970, forKey: requestKey) }
        return true
    }

    /// Takes the request, once: answers whether a recent one waited and forgets it either way.
    public func takeRequest(at now: Date = Date()) -> Bool {
        lock.withLock {
            defer { defaults.removeObject(forKey: requestKey) }
            guard isEnabled, let requested = defaults.object(forKey: requestKey) as? Double else { return false }
            let age = now.timeIntervalSince1970 - requested
            return age >= 0 && age <= Self.maxAge
        }
    }

    /// The URL that runs the shortcut.
    public static var url: URL? {
        var components = URLComponents()
        components.scheme = "shortcuts"
        components.host = "run-shortcut"
        components.queryItems = [URLQueryItem(name: "name", value: shortcutName)]
        return components.url
    }
}
