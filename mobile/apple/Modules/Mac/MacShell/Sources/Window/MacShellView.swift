import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The content of one window of a signed-in person: the page with the peek and the Semp panel beside it, and over them
/// the sidebar and the tabs, which the pages scroll under. In a narrow window the peek and the panel float over the
/// page instead of squeezing it.
public struct MacShellView: View {

    // MARK: - Dependencies
    @ObservedObject private var window: MacWindowModel
    @ObservedObject private var preferences: MacShellPreferences
    @ObservedObject private var projects: ScreenStore<CollectionState, CollectionAction, CollectionEffect>
    private let shell: MacShellModel

    // MARK: - Properties
    /// The pages with what this window keeps for itself.
    private var pages: MacPageFactory { window.pages ?? shell.pages }

    // MARK: - State
    /// Whether the hidden sidebar slid in over the page.
    @State private var isSidebarOver = false
    @State private var isFullScreen = false
    /// Whether the Semp panel is still in sight: it keeps its page while it slides out.
    @State private var isPanelOnScreen = false
    /// The hosting views of the pages of the panes, so that a tab moved between panes keeps its page.
    @State private var pageViews = MacPageViews()

    // MARK: - Init
    public init(window: MacWindowModel, shell: MacShellModel) {
        self.window = window
        self.shell = shell
        preferences = shell.preferences
        projects = shell.projects
    }

    // MARK: - Body
    public var body: some View {
        GeometryReader { proxy in
            let layout = layout(width: proxy.size.width)
            ZStack(alignment: .topLeading) {
                content(layout)
                strip.zIndex(1)
                if preferences.isSidebarHidden {
                    slidingSidebar.zIndex(2)
                } else {
                    standingSidebar.zIndex(2).transition(.move(edge: .leading))
                }
            }
        }
        .overlay(alignment: .bottom) {
            window.changesBar { pages.models.makeSempReview() }
        }
        .overlay { floating }
        // The sheet belongs to the window: the row and the page it was asked from go away when the project moves.
        .sheet(item: $window.sharing) { sharing(of: $0.id) }
        .modifier(MacSharedProjectAlerts(window: window, shell: shell, projects: projects))
        .background {
            MacDiscardQuestion(question: window.discardQuestion) { window.answer($0, letsGo: $1) }
        }
        .onChange(of: window.movingProjectId) { moved, _ in closeMovePicker(of: moved) }
        .onChange(of: projects.state.tree?.picker?.projectId) { _, picked in
            // Another window has begun or ended a choice in the projects they share.
            if window.movingProjectId != picked { window.movingProjectId = nil }
        }
        // The rows and buttons of the shell have their keys in the menu bar; a focus ring on one of them after a click
        // would only be noise. The pages keep theirs.
        .focusEffectDisabled()
        .ignoresSafeArea()
        .background(MacColors.page)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacShellIdentifiers.shell)
        .background { MacFullScreenReader(isFullScreen: $isFullScreen).accessibilityHidden(true) }
    }
}

// MARK: - Layout
private extension MacShellView {

    /// How the space beside the sidebar is shared with the Semp panel.
    struct Layout {

        /// Whether the panel stands beside the pages rather than over them.
        let panelIsInline: Bool
        /// The width it gets, which leaves a strip of the page visible.
        let panel: CGFloat
        /// The width of the whole window.
        let width: CGFloat
    }

    /// The narrowest the pages get before the panel floats over them.
    static var pageMinimum: CGFloat { 440 }

    func layout(width: CGFloat) -> Layout {
        let content = width - sidebarCover
        let panel = min(preferences.panelWidth, content - 60)
        let pages = max(Self.pageMinimum, CGFloat(window.panes.count) * MacWorkspace.paneMinimum)
        return Layout(panelIsInline: content - panel >= pages, panel: panel, width: width)
    }

    /// How far the sidebar reaches over the pages.
    var sidebarCover: CGFloat { preferences.isSidebarHidden ? 0 : preferences.sidebarWidth }
}

// MARK: - Sidebar
private extension MacShellView {

    var sidebar: some View {
        MacSidebar(window: window, shell: shell) {
            withAnimation(MacMetrics.animation) {
                preferences.isSidebarHidden.toggle()
                isSidebarOver = false
            }
        }
    }

    /// The sidebar in its place, over the leading edge of the page.
    var standingSidebar: some View {
        HStack(spacing: 0) {
            sidebar
                .frame(width: preferences.sidebarWidth)
                .macGlass(.sidebar, in: .rect)
            MacResizeHandle(
                title: "resize.sidebar", width: $preferences.sidebarWidth,
                range: MacShellPreferences.sidebarWidths,
                standard: MacShellPreferences.sidebarDefault, identifier: MacShellIdentifiers.sidebarEdge
            )
        }
    }

    /// While the sidebar is hidden, the pointer at the window's left edge slides it in, and leaving it out again.
    var slidingSidebar: some View {
        ZStack(alignment: .leading) {
            Color.clear
                .frame(width: 6)
                .contentShape(.rect)
                .onHover { if $0 { slide(in: true) } }
                .padding(.top, MacMetrics.tabStripHeight)
            if isSidebarOver {
                sidebar
                    .frame(width: preferences.sidebarWidth)
                    .macGlass(.sidebar, in: .rect(cornerRadius: MacMetrics.Radius.large))
                    .padding(MacMetrics.Spacing.small)
                    // With the gap around it: the pointer that called it is at the very edge of the window.
                    .contentShape(.rect)
                    .onHover { if !$0 { slide(in: false) } }
                    .transition(.move(edge: .leading))
            }
        }
    }

    func slide(in isIn: Bool) { withAnimation(MacMetrics.panelAnimation) { isSidebarOver = isIn } }

    var strip: some View {
        let isHidden = preferences.isSidebarHidden
        return MacTabStrip(
            window: window,
            makesRoomForButtons: isHidden && !isFullScreen,
            showSidebar: isHidden
                ? { withAnimation(MacMetrics.animation) { preferences.isSidebarHidden = false } } : nil
        )
        .padding(.leading, sidebarCover)
    }
}

// MARK: - Pages
private extension MacShellView {

    /// The panes with the Semp panel at their trailing side. Each pane keeps its place in the view whether its
    /// workspace is in front or not, and the panel whether it is open or closed: a place made anew would lose the
    /// drafts and the scroll of its pages.
    func content(_ layout: Layout) -> some View {
        let panelSqueezes = window.isSempOpen && layout.panelIsInline
        return ZStack(alignment: .trailing) {
            panes(layout, width: layout.width - (panelSqueezes ? layout.panel : 0))
                .frame(maxWidth: .infinity, alignment: .leading)
            panel(layout)
        }
        .clipped()
        .animation(MacMetrics.panelAnimation, value: window.isSempOpen)
        .task(id: window.isSempOpen) { await followPanel(isOpen: window.isSempOpen) }
        .onChange(of: layout.panelIsInline, initial: true) { _, isInline in window.showsOnePanel = !isInline }
    }

    /// The panes of the workspace in front side by side, the first one reaching under the sidebar, and behind them
    /// those of the other workspaces.
    func panes(_ layout: Layout, width: CGFloat) -> some View {
        let shown = window.panes
        let shared = max(width - sidebarCover, 0)
        let widths = window.activeWorkspace.fractions.map { $0 * shared }
        let edges = widths.indices.map { sidebarCover + widths[...$0].reduce(0, +) }
        return ZStack(alignment: .topLeading) {
            ForEach(window.allPanes) { pane in
                let index = shown.firstIndex { $0.id == pane.id }
                let leading = index.map { $0 == 0 ? sidebarCover : 0 } ?? sidebarCover
                MacPaneView(
                    window: window, preferences: preferences, pane: pane, pageViews: pageViews,
                    width: index.map { widths[$0] + leading } ?? width, leading: leading, isShown: index != nil,
                    hidesPeek: window.isSempOpen && !layout.panelIsInline
                ) { place($0) }
                .offset(x: index.map { $0 == 0 ? 0 : edges[$0 - 1] } ?? 0)
                .opacity(index == nil ? 0 : 1)
                .allowsHitTesting(index != nil)
                .accessibilityHidden(index == nil)
            }
            ForEach(Array(shown.indices.dropLast()), id: \.self) { index in
                MacPaneDivider(window: window, index: index, width: shared)
                    .padding(.top, MacMetrics.tabStripHeight)
                    .offset(x: edges[index])
            }
        }
        .frame(width: max(width, 0), alignment: .leading)
        .frame(maxHeight: .infinity)
        .onChange(of: shared, initial: true) { _, shared in window.paneAreaWidth = shared }
    }

    /// The Semp panel stays mounted while it is closed, so an answer goes on arriving and a draft is kept. Its page
    /// then goes behind as that of a tab does, which takes the keyboard from it: keys must not write into a hidden
    /// field.
    @ViewBuilder
    func panel(_ layout: Layout) -> some View {
        if let panel = window.panel {
            HStack(spacing: 0) {
                MacResizeHandle(
                    title: "resize.semp", width: $preferences.panelWidth, range: MacShellPreferences.panelWidths,
                    standard: MacShellPreferences.panelDefault, sizesTrailing: true,
                    identifier: MacShellIdentifiers.panelEdge
                )
                .zIndex(1)
                MacPagesHost(
                    entry: isPanelInSight ? panel.current : nil,
                    keep: Set(panel.entries.suffix(4).map(\.id)).union([panel.current.id]),
                    bars: MacBarInsets(top: MacMetrics.tabStripHeight),
                    swipe: swipe(panel.current)
                ) {
                    place($0)
                }
                .frame(width: max(layout.panel, 0))
                .modifier(MacSempDrop(objects: window.sempObjects))
            }
            .modifier(MacSlidingPlace(
                isShown: window.isSempOpen, isOnScreen: isPanelInSight,
                floats: !layout.panelIsInline, distance: max(layout.panel, 0) + MacSlidingPlace.clearance
            ))
        }
    }

    var isPanelInSight: Bool { window.isSempOpen || isPanelOnScreen }

    /// The panel goes out of sight only after it has slid past the edge of the window.
    func followPanel(isOpen: Bool) async {
        if !isOpen {
            guard (try? await Task.sleep(for: MacMetrics.panelAnimationDuration)) != nil else { return }
        }
        isPanelOnScreen = isOpen
    }

    func swipe(_ entry: MacPageEntry) -> (MacSwipe.Direction) -> (() -> Void)? {
        { [window] direction in window.swipeAction(direction, on: entry) }
    }

    func place(_ entry: MacPageEntry) -> some View {
        MacPlaceView(entry: entry, pages: pages, window: window, shell: shell)
    }
}

// MARK: - Floating panels
private extension MacShellView {

    @ViewBuilder var floating: some View {
        if window.isSearching {
            MacFloatingPanel(width: 720, close: window.endSearch) { MacPalette(window: window, shell: shell) }
        } else if let creation = window.creating {
            MacFloatingPanel(width: 560, close: window.endCreate) {
                MacQuickCreateView(what: creation.what, pages: pages)
                    .environment(\.macNavigator, MacNavigator(creation))
                    .environment(\.macPages, pages)
                    .environment(\.screenModels, pages.models)
                    .environment(\.macPagePlacement, .window)
                    .background { MacDraftProbe(creation: creation, close: window.endCreate).accessibilityHidden(true) }
                    .id(ObjectIdentifier(creation))
            }
        } else if let picker = projects.state.tree?.picker, picker.projectId == window.movingProjectId {
            MacFloatingPanel(width: 520, close: endMove) {
                MacMoveProjectView(
                    picker: picker,
                    send: { action in
                        // The parent opens, so that the project does not vanish from the sidebar.
                        if case .move(_, let parentId) = action { preferences.expand(parentId) }
                        switch action {
                        case .move, .clearParent: shell.asksMove(in: window)
                        case .toggleExpanded, .openMovePicker, .searchMovePicker, .closeMovePicker: break
                        }
                        projects.send(.tree(action))
                    },
                    close: endMove
                )
            }
        }
    }
}

// MARK: - Sharing
private extension MacShellView {

    /// The sheet of the area that shares projects, with the environment of a page.
    func sharing(of projectId: String) -> some View {
        pages.sharing(projectId: projectId)
            .environment(\.macNavigator, MacNavigator(window.navigation(of: window.current)))
            .environment(\.macPages, pages)
            .environment(\.screenModels, pages.models)
            .environment(\.macPagePlacement, .window)
            .tint(Theme.Colors.appAccent)
    }
}

// MARK: - Moving a project
private extension MacShellView {

    func endMove() { window.movingProjectId = nil }

    /// Lets go of the choice this window had open, however it ended. One another window has begun since is not its own.
    func closeMovePicker(of projectId: String?) {
        guard let projectId, projects.currentState.tree?.picker?.projectId == projectId else { return }
        projects.send(.tree(.closeMovePicker))
    }
}

/// One page in its place, with the environment a page reads.
struct MacPlaceView: View {

    // MARK: - Dependencies
    let entry: MacPageEntry
    let pages: MacPageFactory
    let window: MacWindowModel
    let shell: MacShellModel
    @ObservedObject private var context: MacPageContext
    @ObservedObject private var preferences: MacShellPreferences

    // MARK: - Init
    init(entry: MacPageEntry, pages: MacPageFactory, window: MacWindowModel, shell: MacShellModel) {
        self.entry = entry
        self.pages = pages
        self.window = window
        self.shell = shell
        context = entry.context
        preferences = shell.preferences
    }

    // MARK: - Body
    var body: some View {
        page
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(MacColors.page)
            .environment(\.macPageContext, context)
            .environment(\.macPagePlacement, context.placement)
            .environment(\.macPageIsActive, context.isActive)
            .environment(\.macPageIsCovered, context.isCovered)
            .environment(\.macNavigator, MacNavigator(window.navigation(of: entry)))
            .environment(\.macPages, pages)
            .environment(\.screenModels, pages.models)
            .environment(\.contentModels, pages.models.content(in: context.destination.spaceId))
            .environment(\.screenHold, entry.hold)
            .environment(\.macSempObjects, window.sempObjects)
            .environment(\.macTextScale, preferences.textScale)
            .tint(Theme.Colors.appAccent)
    }

    @ViewBuilder private var page: some View {
        switch context.destination {
        case .start: MacStartPage(window: window, shell: shell)
        default: pages.view(for: context.destination) ?? AnyView(MacPlaceholderPage(context.destination))
        }
    }
}

/// Takes the objects of the app dropped on the Semp panel into the next message.
private struct MacSempDrop: ViewModifier {

    let objects: MacSempObjects
    @State private var isTargeted = false

    func body(content: Content) -> some View {
        content
            .overlay {
                if isTargeted {
                    RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                        .strokeBorder(Theme.Colors.appAccent, lineWidth: 2)
                        .padding(4)
                        .padding(.top, MacMetrics.tabStripHeight)
                        .allowsHitTesting(false)
                }
            }
            .dropDestination(for: MacSempDrag.self) { drags, _ in
                objects.add(drags.map(\.target))
                return true
            } isTargeted: { isTargeted = $0 }
    }
}
