import Foundation
@preconcurrency internal import SharedSDK

/// The shared layer's `AppPreferencesStorage` in the user defaults: what the screens show is read from and written to
/// the keys their `@AppStorage` uses (`AppPreferenceKeys`), and what the device last agreed on with the server is JSON
/// under one more key. A key that was never written counts as the preference's default, and a value that cannot be
/// read counts as nothing agreed. Every call comes on the main thread.
@MainActor
final class DefaultsAppPreferencesStorage: NSObject {

    // MARK: - Properties
    private let defaults: UserDefaults
    private let agreedKey: String

    // MARK: - Init
    init(defaults: UserDefaults = .standard, agreedKey: String = "app.alldots.appPreferences.agreed") {
        self.defaults = defaults
        self.agreedKey = agreedKey
    }
}

// MARK: - Stored values
extension DefaultsAppPreferencesStorage {

    struct Stored: Codable, Equatable {
        var colorScheme: String
        var calendarHourHeight: Double?
        var calendarMonthRowHeight: Double?
        var sempBubbleSide: String
        var sempBubbleY: Double?
    }
}

// MARK: - Protocol conformance
extension DefaultsAppPreferencesStorage: @preconcurrency SharedSDK.AppPreferencesStorage {

    func load() -> SharedSDK.DeviceAppPreferences {
        let agreed = defaults.data(forKey: agreedKey).flatMap { try? JSONDecoder().decode(Stored.self, from: $0) }
        return SharedSDK.DeviceAppPreferences(
            shown: Self.preferences(of: shown()),
            agreed: Self.preferences(of: agreed ?? Self.defaultValues)
        )
    }

    func save(preferences: SharedSDK.DeviceAppPreferences) {
        write(Self.stored(preferences.shown))
        if let agreed = try? JSONEncoder().encode(Self.stored(preferences.agreed)) {
            defaults.set(agreed, forKey: agreedKey)
        }
    }

    func clear() {
        for key in AppPreferenceKeys.all { defaults.removeObject(forKey: key) }
        defaults.removeObject(forKey: agreedKey)
    }
}

// MARK: - Private
private extension DefaultsAppPreferencesStorage {

    static let defaultValues = Stored(
        colorScheme: "system",
        calendarHourHeight: nil,
        calendarMonthRowHeight: nil,
        sempBubbleSide: "right",
        sempBubbleY: nil
    )

    func shown() -> Stored {
        Stored(
            colorScheme: defaults.string(forKey: AppPreferenceKeys.colorScheme) ?? Self.defaultValues.colorScheme,
            calendarHourHeight: number(AppPreferenceKeys.calendarHourHeight),
            calendarMonthRowHeight: number(AppPreferenceKeys.calendarMonthRowHeight),
            sempBubbleSide: defaults.string(forKey: AppPreferenceKeys.sempBubbleSide)
                ?? Self.defaultValues.sempBubbleSide,
            sempBubbleY: number(AppPreferenceKeys.sempBubbleY).flatMap { $0 < 0 ? nil : $0 }
        )
    }

    func number(_ key: String) -> Double? {
        (defaults.object(forKey: key) as? NSNumber)?.doubleValue
    }

    /// Writes only the keys whose value differs, so a run that changes nothing writes nothing.
    func write(_ stored: Stored) {
        guard stored != shown() else { return }
        defaults.set(stored.colorScheme, forKey: AppPreferenceKeys.colorScheme)
        put(stored.calendarHourHeight, forKey: AppPreferenceKeys.calendarHourHeight)
        put(stored.calendarMonthRowHeight, forKey: AppPreferenceKeys.calendarMonthRowHeight)
        defaults.set(stored.sempBubbleSide, forKey: AppPreferenceKeys.sempBubbleSide)
        put(stored.sempBubbleY, forKey: AppPreferenceKeys.sempBubbleY)
    }

    func put(_ value: Double?, forKey key: String) {
        if let value {
            defaults.set(value, forKey: key)
        } else {
            defaults.removeObject(forKey: key)
        }
    }

    static func preferences(of stored: Stored) -> SharedSDK.AppPreferences {
        SharedSDK.AppPreferences(
            colorScheme: colorScheme(named: stored.colorScheme),
            calendarHourHeight: stored.calendarHourHeight.map(KotlinDouble.init),
            calendarMonthRowHeight: stored.calendarMonthRowHeight.map(KotlinDouble.init),
            sempBubbleSide: stored.sempBubbleSide == "left" ? .left : .right,
            sempBubbleY: stored.sempBubbleY.map(KotlinDouble.init)
        )
    }

    static func stored(_ preferences: SharedSDK.AppPreferences) -> Stored {
        Stored(
            colorScheme: name(of: preferences.colorScheme),
            calendarHourHeight: preferences.calendarHourHeight?.doubleValue,
            calendarMonthRowHeight: preferences.calendarMonthRowHeight?.doubleValue,
            sempBubbleSide: name(of: preferences.sempBubbleSide),
            sempBubbleY: preferences.sempBubbleY?.doubleValue
        )
    }

    static func colorScheme(named name: String) -> SharedSDK.AppColorScheme {
        switch name {
        case "light": .light
        case "dark": .dark
        default: .system
        }
    }

    static func name(of scheme: SharedSDK.AppColorScheme) -> String {
        switch scheme {
        case .light: "light"
        case .dark: "dark"
        case .system: "system"
        }
    }

    static func name(of side: SharedSDK.SempBubbleSide) -> String {
        switch side {
        case .left: "left"
        case .right: "right"
        }
    }
}
