import Combine
import CoreGraphics
import Foundation

/// Where Semp's bubble is in a scene.
enum SempDockState: Equatable {

    /// In Semp's button in the tab bar, whose frame (in global coordinates) it takes.
    case docked(CGRect)
    /// Floating over whatever is shown, because the tab bar is hidden or covered.
    case floating
    /// Gone, because an alert asks for an answer first.
    case hidden

    /// The frame of the button the bubble is docked in, nil unless docked.
    var dock: CGRect? {
        if case .docked(let frame) = self { return frame }
        return nil
    }
}

/// What the scene's window shows at the bottom, read on iOS from the tab bar the system draws.
struct SempDockReading: Equatable {

    /// The frame of Semp's button in the tab bar, in global coordinates; nil when the tab bar is not in the window or
    /// shows no such button.
    var slot: CGRect?
    /// Whether a touch at the middle of `slot` would reach the tab bar, which is false while the tab bar is hidden or
    /// anything is shown over it: a sheet, a cover, a popover, a panel.
    var slotOnTop: Bool
    /// Whether an alert is shown.
    var alertShown: Bool

    /// The window shows no tab bar at all.
    static let noTabBar = SempDockReading(slot: nil, slotOnTop: false, alertShown: false)
}

/// The state of Semp's bubble in one scene: docked in the tab bar wherever the person can see and reach Semp's button
/// there, floating everywhere else, whatever covered or hid the tab bar.
@MainActor
final class SempDock: ObservableObject {

    // MARK: - Published Properties
    @Published private(set) var state = SempDockState.floating
    /// Set while a panel at the bottom of the scene or of a sheet asks the floating controls to step aside.
    @Published private(set) var stepsAside = false
    /// Set while the wake guard covers the scene's window, where nothing else may be touched.
    @Published var isGuarded = false
    /// Whether the scene is in the foreground; the layer's window has no scene phase of its own.
    @Published var isSceneActive = true

    // MARK: - Properties
    /// The frame of Semp's button in the tab bar when the window was last read, in global coordinates, also while
    /// something covers the button; nil when the window shows no such button.
    private(set) var slot: CGRect?
    /// How many readings in a row had `slot` where it is. A tab bar that has only just come is still being laid out.
    private var slotReadings = 0
    /// The presentations whose panel asks the floating controls to step aside now.
    private var panelSources: Set<UUID> = []

    /// The readings are a tenth of a second apart, but the first two of a new tab bar can come right after each other.
    private static let settledReadings = 3

    // MARK: - Methods
    /// Records whether the presentation `source` shows a panel that asks the floating controls to step aside; the
    /// controls step aside while any presentation does.
    func setStepsAside(_ hidden: Bool, by source: UUID) {
        if hidden { panelSources.insert(source) } else { panelSources.remove(source) }
        let next = !panelSources.isEmpty
        if next != stepsAside { stepsAside = next }
    }

    /// Takes what the window shows now.
    func read(_ reading: SempDockReading) {
        slotReadings = reading.slot == slot ? slotReadings + 1 : 1
        slot = reading.slot
        let next = Self.state(for: reading)
        if next != state { state = next }
    }

    /// The frame of Semp's button once it stays where it is, for which the tab bar may still have to be laid out when
    /// someone has only just been signed in; what is known of it when that takes longer than `limit`.
    func settledSlot(atMost limit: Duration = .milliseconds(600)) async -> CGRect? {
        let deadline = ContinuousClock.now + limit
        while slot == nil || slotReadings < Self.settledReadings, ContinuousClock.now < deadline, !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(20))
        }
        return slot
    }

    /// The bubble's place for what the window shows.
    nonisolated static func state(for reading: SempDockReading) -> SempDockState {
        if reading.alertShown { return .hidden }
        guard let slot = reading.slot, reading.slotOnTop else { return .floating }
        return .docked(slot)
    }
}
