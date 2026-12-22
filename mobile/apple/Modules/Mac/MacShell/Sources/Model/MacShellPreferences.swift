import Combine
import Foundation

/// How the person arranged the shell on this Mac: the same for every window, kept across launches.
@MainActor
public final class MacShellPreferences: ObservableObject {

    // MARK: - Section
    enum SidebarSection: String {

        case pinned, projects, collections
    }

    // MARK: - Published Properties
    @Published var sidebarWidth: Double { didSet { defaults.set(sidebarWidth, forKey: Key.sidebarWidth) } }
    @Published public var isSidebarHidden: Bool {
        didSet { defaults.set(isSidebarHidden, forKey: Key.isSidebarHidden) }
    }
    @Published var peekWidth: Double { didSet { defaults.set(peekWidth, forKey: Key.peekWidth) } }
    @Published var panelWidth: Double { didSet { defaults.set(panelWidth, forKey: Key.panelWidth) } }
    @Published private(set) var textScale: Double { didSet { defaults.set(textScale, forKey: Key.textScale) } }
    @Published private(set) var collapsed: Set<String> {
        didSet { defaults.set(Array(collapsed), forKey: Key.collapsed) }
    }
    /// The projects whose subprojects the sidebar shows, apart for the pinned ones.
    @Published private(set) var expanded: Set<String> { didSet { defaults.set(Array(expanded), forKey: Key.expanded) } }

    // MARK: - Constants
    static let sidebarWidths = 200.0...400.0
    static let sidebarDefault = 240.0
    static let peekWidths = 420.0...900.0
    static let peekDefault = 480.0
    static let panelWidths = 320.0...560.0
    static let panelDefault = 380.0
    private static let textScales = [0.8, 0.9, 1, 1.15, 1.3, 1.5, 1.75]

    private enum Key {

        static let sidebarWidth = "macSidebarWidth"
        static let isSidebarHidden = "macSidebarHidden"
        static let peekWidth = "macPeekWidth"
        static let panelWidth = "macPanelWidth"
        static let textScale = "macTextScale"
        static let collapsed = "macSidebarCollapsed"
        static let expanded = "macSidebarExpanded"
    }

    private let defaults: UserDefaults

    // MARK: - Init
    public init(defaults: UserDefaults) {
        self.defaults = defaults
        let width = { (key: String, range: ClosedRange<Double>, standard: Double) in
            (defaults.object(forKey: key) as? Double).map { $0.clamped(to: range) } ?? standard
        }
        sidebarWidth = width(Key.sidebarWidth, Self.sidebarWidths, Self.sidebarDefault)
        peekWidth = width(Key.peekWidth, Self.peekWidths, Self.peekDefault)
        panelWidth = width(Key.panelWidth, Self.panelWidths, Self.panelDefault)
        textScale = width(Key.textScale, 0.8...1.75, 1)
        isSidebarHidden = defaults.bool(forKey: Key.isSidebarHidden)
        collapsed = Set(defaults.stringArray(forKey: Key.collapsed) ?? [])
        expanded = Set(defaults.stringArray(forKey: Key.expanded) ?? [])
    }

    // MARK: - Text
    public var canZoomIn: Bool { textScale < (Self.textScales.last ?? 1) }
    public var canZoomOut: Bool { textScale > (Self.textScales.first ?? 1) }

    public func zoomIn() { textScale = Self.textScales.first { $0 > textScale + 0.001 } ?? textScale }

    public func zoomOut() { textScale = Self.textScales.last { $0 < textScale - 0.001 } ?? textScale }

    public func zoomReset() { textScale = 1 }

    // MARK: - Sidebar
    func isCollapsed(_ section: SidebarSection) -> Bool { collapsed.contains(section.rawValue) }

    func toggle(_ section: SidebarSection) { collapsed.formSymmetricDifference([section.rawValue]) }

    func toggleExpanded(_ key: String) { expanded.formSymmetricDifference([key]) }

    func expand(_ key: String) { expanded.insert(key) }
}

// MARK: - Clamping
extension Comparable {

    func clamped(to range: ClosedRange<Self>) -> Self { min(max(self, range.lowerBound), range.upperBound) }
}
