import AppKit
import DesignSystem

/// Keeps every window of the app in the appearance the person chose on this Mac: light, dark or the system's.
@MainActor
final class MacAppearance: NSObject {

    // MARK: - Init
    override init() {
        super.init()
        UserDefaults.standard.addObserver(
            self, forKeyPath: AppAppearanceKeys.colorScheme, options: .initial, context: nil
        )
    }

    // MARK: - Observation
    // The key is one of the defaults, which has no key path the block-based observation could take.
    // swiftlint:disable:next block_based_kvo
    override nonisolated func observeValue(
        forKeyPath keyPath: String?,
        of object: Any?,
        change: [NSKeyValueChangeKey: Any]?,
        context: UnsafeMutableRawPointer?
    ) {
        // The defaults may be written on any thread.
        Task { @MainActor in Self.apply() }
    }

    private static func apply() {
        let stored = UserDefaults.standard.string(forKey: AppAppearanceKeys.colorScheme)
        NSApp.appearance = switch stored.flatMap(AppColorScheme.init) ?? .system {
        case .system: nil
        case .light: NSAppearance(named: .aqua)
        case .dark: NSAppearance(named: .darkAqua)
        }
    }
}
