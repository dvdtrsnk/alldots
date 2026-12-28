import Combine
import Foundation

/// Where this device keeps the person's appearance and layout preferences, which the screens read and write through
/// `@AppStorage`. The shared layer keeps them on the server and copies them to and from these keys.
public enum AppPreferenceKeys {

    public static let colorScheme = "appearanceColorScheme"
    public static let calendarHourHeight = "calendarHourHeight"
    public static let calendarMonthRowHeight = "calendarMonthRowHeight"
    public static let sempBubbleSide = "semp.bubble.side"
    public static let sempBubbleY = "semp.bubble.y"

    static let all = [colorScheme, calendarHourHeight, calendarMonthRowHeight, sempBubbleSide, sempBubbleY]
}

/// Tells every stream it made each time one of the preference keys of `defaults` holds another value than at the
/// last change. The user defaults announce every write of any key, so the values are compared.
@MainActor
final class AppPreferenceChanges {

    // MARK: - Properties
    private let defaults: UserDefaults
    private var last: [String]
    private var observer: AnyCancellable?
    private var continuations: [UUID: AsyncStream<Void>.Continuation] = [:]

    // MARK: - Init
    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        last = Self.snapshot(of: defaults)
        observer = NotificationCenter.default.publisher(for: UserDefaults.didChangeNotification, object: defaults)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                MainActor.assumeIsolated { self?.check() }
            }
    }

    isolated deinit {
        continuations.values.forEach { $0.finish() }
    }

    // MARK: - Methods
    /// A stream of its own, told of every change from now on; it is forgotten once its iteration ends.
    func stream() -> AsyncStream<Void> {
        let (stream, continuation) = AsyncStream<Void>.makeStream()
        let id = UUID()
        continuations[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in self?.continuations[id] = nil }
        }
        return stream
    }

    // MARK: - Private
    private func check() {
        let now = Self.snapshot(of: defaults)
        guard now != last else { return }
        last = now
        continuations.values.forEach { $0.yield() }
    }

    private static func snapshot(of defaults: UserDefaults) -> [String] {
        AppPreferenceKeys.all.map { String(describing: defaults.object(forKey: $0)) }
    }
}
