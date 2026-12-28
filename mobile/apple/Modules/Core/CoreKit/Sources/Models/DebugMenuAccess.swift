import Foundation

/// The build the app is, from `AlldotsVariant` of its Info.plist: `prod` for the App Store and TestFlight build, `dev`
/// for the build installed by hand.
public enum BuildVariant: Equatable, Sendable {
    case prod
    case dev

    public init(infoDictionary: [String: Any]?) {
        self = infoDictionary?["AlldotsVariant"] as? String == "dev" ? .dev : .prod
    }

    public static let current = BuildVariant(infoDictionary: Bundle.main.infoDictionary)
}

/// Whether the debug menu is reachable. The dev build and a preview build always show it; the production build hides it
/// until the version label (of the iPhone app's profile sheet, of the Mac app's About page) has been tapped
/// `tapsToUnlock` times while it is on screen, and then keeps it shown, also after a restart.
@MainActor
public final class DebugMenuAccess: ObservableObject {

    // MARK: - Constants
    public static let tapsToUnlock = 7
    static let unlockedKey = "app.alldots.debugMenuUnlocked"

    // MARK: - Dependencies
    private let defaults: UserDefaults

    // MARK: - Published Properties
    @Published public private(set) var isAvailable: Bool

    // MARK: - Properties
    private var taps = 0

    // MARK: - Init
    public init(
        variant: BuildVariant = .current,
        preview: PreviewConfiguration? = .current,
        defaults: UserDefaults = .standard
    ) {
        self.defaults = defaults
        isAvailable = variant == .dev || preview != nil || defaults.bool(forKey: Self.unlockedKey)
    }

    // MARK: - Methods
    /// Counts one tap of the version label; the `tapsToUnlock`-th unlocks the menu.
    public func registerVersionTap() {
        guard !isAvailable else { return }
        taps += 1
        guard taps >= Self.tapsToUnlock else { return }
        taps = 0
        defaults.set(true, forKey: Self.unlockedKey)
        isAvailable = true
    }
}
