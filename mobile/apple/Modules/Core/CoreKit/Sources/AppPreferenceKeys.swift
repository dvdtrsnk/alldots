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

/// Yields each time one of the preference keys of `defaults` holds another value than at the last yield. The user
/// defaults announce every write of any key, so the values are compared.
@MainActor
final class AppPreferenceChanges {

    // MARK: - Properties
    let stream: AsyncStream<Void>
    private let continuation: AsyncStream<Void>.Continuation
    private let defaults: UserDefaults
    private var last: [String]
    private var observer: AnyCancellable?

    // MARK: - Init
    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        last = Self.snapshot(of: defaults)
        (stream, continuation) = AsyncStream<Void>.makeStream()
        observer = NotificationCenter.default.publisher(for: UserDefaults.didChangeNotification, object: defaults)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                MainActor.assumeIsolated { self?.check() }
            }
    }

    isolated deinit {
        continuation.finish()
    }

    // MARK: - Private
    private func check() {
        let now = Self.snapshot(of: defaults)
        guard now != last else { return }
        last = now
        continuation.yield()
    }

    private static func snapshot(of defaults: UserDefaults) -> [String] {
        AppPreferenceKeys.all.map { String(describing: defaults.object(forKey: $0)) }
    }
}
