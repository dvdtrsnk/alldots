import Foundation

/// The build the app is, from `AlldotsVariant` of its Info.plist: `prod` for the App Store and TestFlight build, `dev`
/// for the build installed over RoamRun.
enum BuildVariant: Equatable {
    case prod
    case dev

    init(infoDictionary: [String: Any]?) {
        self = infoDictionary?["AlldotsVariant"] as? String == "dev" ? .dev : .prod
    }

    static let current = BuildVariant(infoDictionary: Bundle.main.infoDictionary)
}

/// Whether the debug menu is reachable. The dev build always shows it; the production build hides it until the version
/// label of the profile sheet is tapped `tapsToUnlock` times in a row, and then keeps it shown, also after a restart.
@MainActor
final class DebugMenuAccess: ObservableObject {

    // MARK: - Constants
    static let tapsToUnlock = 7
    static let unlockedKey = "app.alldots.debugMenuUnlocked"

    // MARK: - State
    @Published private(set) var isAvailable: Bool
    private var taps = 0

    // MARK: - Dependencies
    private let defaults: UserDefaults

    // MARK: - Init
    init(variant: BuildVariant = .current, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        isAvailable = variant == .dev || defaults.bool(forKey: Self.unlockedKey)
    }

    // MARK: - Actions
    /// Counts one tap of the version label; the `tapsToUnlock`-th unlocks the menu.
    func registerVersionTap() {
        guard !isAvailable else { return }
        taps += 1
        guard taps >= Self.tapsToUnlock else { return }
        taps = 0
        defaults.set(true, forKey: Self.unlockedKey)
        isAvailable = true
    }
}
