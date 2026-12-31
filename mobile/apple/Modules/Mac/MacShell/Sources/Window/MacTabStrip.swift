import AppKit
import MacKit
import SwiftUI

/// The top of the window beside the sidebar: back and forward, the workspaces and the buttons for a new one and for a
/// split, each on glass over the page. What is left empty moves the window.
struct MacTabStrip: View {

    // MARK: - Dependencies
    @ObservedObject var window: MacWindowModel
    /// Whether the window's buttons stand at the leading edge, as they do while the sidebar is hidden.
    let makesRoomForButtons: Bool
    let showSidebar: (() -> Void)?

    // MARK: - Body
    var body: some View {
        GlassEffectContainer(spacing: 0) {
            HStack(spacing: MacMetrics.Spacing.small) {
                history
                GeometryReader { proxy in
                    let beside = 2 * (MacMetrics.Glass.strip + MacMetrics.Spacing.small)
                    HStack(spacing: MacMetrics.Spacing.small) {
                        MacTabTrack(items: items, width: proxy.size.width - beside, actions: actions)
                        newWorkspace
                        split
                        Spacer(minLength: 0)
                    }
                    .frame(maxHeight: .infinity)
                }
            }
        }
        .padding(.leading, makesRoomForButtons ? 80 : MacMetrics.Spacing.medium)
        .padding(.trailing, MacMetrics.Spacing.medium)
        .frame(height: MacMetrics.tabStripHeight)
        .background { MacWindowDragArea() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacShellIdentifiers.tabStrip)
    }
}

// MARK: - Subviews
private extension MacTabStrip {

    var items: [MacTrackItem] {
        window.workspaces.map { workspace in
            MacTrackItem(
                id: workspace.id, context: workspace.focusedPane.activeTab.pages.current.context,
                isActive: workspace.id == window.activeWorkspaceId,
                symbol: workspace.panes.count > 1 ? "rectangle.split.2x1" : nil,
                identifier: MacShellIdentifiers.workspacePrefix,
                closeIdentifier: MacShellIdentifiers.workspaceClosePrefix, closeTitle: "workspace.close"
            )
        }
    }

    var actions: MacTrackActions {
        MacTrackActions(
            select: window.selectWorkspace(_:),
            close: window.closeWorkspace,
            move: window.moveWorkspace,
            drop: { [window] id, isOutside, _ in if isOutside { window.moveWorkspaceToNewWindow(id) } },
            commands: window.commands(ofWorkspace:)
        )
    }

    /// Back and forward, with the button that shows the hidden sidebar in front of them.
    var history: some View {
        HStack(spacing: 0) {
            if let showSidebar {
                Button(action: showSidebar) { Image(systemName: "sidebar.left") }
                    .macHelp(Text("sidebar.show", bundle: .module))
                    .accessibilityIdentifier(MacShellIdentifiers.sidebarToggle)
            }
            Button { window.goBack() } label: { Image(systemName: "chevron.left") }
                .disabled(!window.canGoBack)
                .macHelp(Text("history.back", bundle: .module))
                .accessibilityIdentifier(MacShellIdentifiers.back)
            Button { window.goForward() } label: { Image(systemName: "chevron.right") }
                .disabled(!window.canGoForward)
                .macHelp(Text("history.forward", bundle: .module))
                .accessibilityIdentifier(MacShellIdentifiers.forward)
        }
        .macButton(.icon)
        .padding(.horizontal, MacTabTrack.rim)
        .frame(height: MacMetrics.Glass.strip)
        .macGlass(.control)
    }

    var newWorkspace: some View {
        Button { window.newWorkspace() } label: { Image(systemName: "plus") }
            .macHelp(Text("workspace.new", bundle: .module))
            .accessibilityIdentifier(MacShellIdentifiers.newWorkspace)
            .macButton(.glassIcon)
    }

    var split: some View {
        Button { window.addSplit() } label: { Image(systemName: "rectangle.split.2x1") }
            .disabled(!window.canSplit)
            .macHelp(Text("split.add", bundle: .module))
            .accessibilityIdentifier(MacShellIdentifiers.addSplit)
            .macButton(.glassIcon)
    }
}

/// One tab of a track: what it is called comes from the context of its page.
struct MacTrackItem: Identifiable {

    let id: UUID
    let context: MacPageContext
    let isActive: Bool
    var isPinned = false
    /// Whether the track is that of a pane the person does not work in, whose front tab is marked less.
    var isDimmed = false
    /// An icon instead of the page's own.
    var symbol: String?
    let identifier: String
    let closeIdentifier: String
    let closeTitle: LocalizedStringKey
}

/// What a track does with its tabs.
@MainActor
struct MacTrackActions {

    let select: @MainActor (UUID) -> Void
    let close: @MainActor (UUID) -> Void
    let move: @MainActor (UUID, Int) -> Void
    /// A dragged tab was let go: whether away from the track, and where in the window.
    let drop: @MainActor (UUID, Bool, NSPoint) -> Void
    let commands: @MainActor (UUID) -> [MacTabCommand]
}

/// Tabs on one piece of glass, which stays in place while they scroll in it. Each has its gap behind it, so the last
/// one keeps its distance from the end of the glass by itself.
struct MacTabTrack: View {

    /// Between the edge of the track and the tabs in it.
    static var rim: CGFloat { 2 }

    // MARK: - Dependencies
    let items: [MacTrackItem]
    /// The width the track may take.
    let width: CGFloat
    let actions: MacTrackActions

    // MARK: - State
    @State private var drag: TabDrag?
    @State private var scroll = ScrollPosition()

    private struct TabDrag: Equatable {

        let id: UUID
        /// Where the tab's leading edge is while it is dragged.
        var edge: CGFloat
        let start: CGFloat
    }

    // MARK: - Body
    var body: some View {
        let layout = MacTabLayout(items: items, width: width - Self.rim)
        tabs(layout)
            .padding(.leading, Self.rim)
            .frame(height: MacMetrics.Glass.strip)
            .background(Color.primary.opacity(MacMetrics.Fill.hover))
            .clipShape(.capsule)
            .macGlass(.control)
    }
}

// MARK: - Subviews
private extension MacTabTrack {

    var activeIndex: Int { items.firstIndex(where: \.isActive) ?? 0 }

    func tabs(_ layout: MacTabLayout) -> some View {
        ScrollView(.horizontal) {
            ZStack(alignment: .leading) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    tab(item, index: index, layout: layout)
                }
            }
            .frame(width: layout.total, height: MacMetrics.Glass.strip, alignment: .leading)
        }
        .scrollIndicators(.never)
        .scrollDisabled(layout.total <= layout.visible)
        .scrollPosition($scroll)
        .frame(width: min(layout.total, layout.visible))
        .task(id: items.first(where: \.isActive)?.id) {
            // Once a tab that was just opened is laid out.
            await Task.yield()
            guard layout.total > layout.visible else { return }
            let middle = layout.offset(of: activeIndex) - (layout.visible - MacTabLayout.narrowest) / 2
            scroll.scrollTo(x: middle.clamped(to: 0...(layout.total - layout.visible)))
        }
    }

    func tab(_ item: MacTrackItem, index: Int, layout: MacTabLayout) -> some View {
        let isDragged = drag?.id == item.id
        let place = layout.offset(of: index)
        return MacTabItem(item: item, actions: actions, width: layout.width(of: item)) { phase in
            moved(item, phase, from: place, layout: layout)
        }
        .offset(x: isDragged ? drag?.edge ?? place : place)
        .zIndex(isDragged ? 1 : 0)
        .animation(isDragged ? nil : MacMetrics.animation, value: place)
    }

    func moved(_ item: MacTrackItem, _ phase: MacTabMouse.Drag, from place: CGFloat, layout: MacTabLayout) {
        switch phase {
        case .moved(let translation):
            let start = drag?.start ?? place
            let end = max(layout.total - layout.width(of: item), 0)
            drag = TabDrag(id: item.id, edge: (start + translation).clamped(to: 0...end), start: start)
            if let drag { actions.move(item.id, layout.index(at: drag.edge + layout.width(of: item) / 2)) }
        case .ended(let isOutside, let point):
            drag = nil
            actions.drop(item.id, isOutside, point)
        }
    }
}

/// Where the tabs of a strip stand: pinned ones show their icon only, the others share the width that is left, and
/// once they cannot get narrower the strip scrolls.
struct MacTabLayout {

    // MARK: - Constants
    static let widest: CGFloat = 220
    static let narrowest: CGFloat = 46
    static let pinned: CGFloat = 38
    static let gap: CGFloat = 2

    // MARK: - Properties
    /// The width the tabs may take.
    let visible: CGFloat
    private let share: CGFloat
    private let pins: Int
    private let count: Int

    // MARK: - Init
    @MainActor
    init(items: [MacTrackItem], width: CGFloat) {
        self.init(count: items.count, pins: items.filter(\.isPinned).count, width: width)
    }

    init(count: Int, pins: Int, width: CGFloat) {
        visible = max(width, 0)
        self.pins = pins
        self.count = count
        let others = count - pins
        let left = width - CGFloat(pins) * (Self.pinned + Self.gap)
        share = others == 0 ? 0 : (left / CGFloat(others) - Self.gap).clamped(to: Self.narrowest...Self.widest)
    }

    // MARK: - Reading
    var total: CGFloat { offset(of: count) }

    @MainActor
    func width(of item: MacTrackItem) -> CGFloat { item.isPinned ? Self.pinned : share }

    func offset(of index: Int) -> CGFloat {
        CGFloat(min(index, pins)) * (Self.pinned + Self.gap) + CGFloat(max(index - pins, 0)) * (share + Self.gap)
    }

    /// The tab at `point` of the strip.
    func index(at point: CGFloat) -> Int { (0..<count).last { offset(of: $0) <= point } ?? 0 }
}
