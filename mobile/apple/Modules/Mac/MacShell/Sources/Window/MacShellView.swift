import CoreKit
import DesignSystem
import ItemMoves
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
        .overlay { floating }
        // The sheet belongs to the window: the row and the page it was asked from go away when the project moves.
        .sheet(item: $window.sharing) { sharing(of: $0.id) }
        // Of two alerts on one view SwiftUI shows one, so this one hangs on a view of its own. An alert over a sheet
        // is dropped, so it waits for the sharing sheet to close.
        .background {
            MacFocusKeeper(isCovered: window.isCovered)
                .modifier(MacLostAlert(
                    notice: window.lostNotice, isReady: window.sharing == nil, dismiss: { window.lostNotice = nil }
                ))
        }
        .itemMoveQuestion(
            projects.state.move,
            isReady: shell.movingWindow === window && window.lostNotice == nil && window.sharing == nil,
            confirm: { projects.send(.confirmMove) },
            dismiss: { projects.send(.dismissMove) }
        )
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

    /// How the space beside the sidebar is shared.
    struct Layout {

        /// Whether the peek stands beside the page rather than over it, and the same for the panel.
        let peekIsInline: Bool
        let panelIsInline: Bool
        /// The widths they get, which leave a strip of the page visible.
        let peek: CGFloat
        let panel: CGFloat
    }

    /// The narrowest a page gets before what is beside it floats over it.
    static var pageMinimum: CGFloat { 440 }

    func layout(width: CGFloat) -> Layout {
        let content = width - sidebarCover
        let panel = min(preferences.panelWidth, content - 60)
        let panelIsInline = content - panel >= Self.pageMinimum
        let left = window.isSempOpen && panelIsInline ? content - panel : content
        let peek = min(preferences.peekWidth, left - 60)
        return Layout(
            peekIsInline: left - peek >= Self.pageMinimum, panelIsInline: panelIsInline, peek: peek, panel: panel
        )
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

    /// The page with the peek and the Semp panel at its trailing side. Each of the three keeps its place in the view
    /// whether it is open, closed, beside the page or over it: a place made anew would lose the drafts and the scroll
    /// of its pages.
    func content(_ layout: Layout) -> some View {
        let showsPeek = window.activeTab.peek != nil && (layout.panelIsInline || !window.isSempOpen)
        let panelSqueezes = window.isSempOpen && layout.panelIsInline
        let peekSqueezes = showsPeek && layout.peekIsInline
        let beside = panelSqueezes ? layout.panel : 0
        let covered = beside + (peekSqueezes ? layout.peek : 0)
        return ZStack(alignment: .trailing) {
            MacPagesHost(
                entry: window.current, keep: window.mounted,
                bars: MacBarInsets(top: MacMetrics.tabStripHeight, leading: sidebarCover),
                swipe: swipe(window.current)
            ) {
                place($0)
            }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding(.trailing, covered)
            peek(showsPeek ? window.activeTab.peek?.current : nil, layout).padding(.trailing, beside)
            panel(layout)
        }
        .clipped()
        .onChange(of: layout.panelIsInline, initial: true) { _, isInline in window.showsOnePanel = !isInline }
    }

    func peek(_ entry: MacPageEntry?, _ layout: Layout) -> some View {
        HStack(spacing: 0) {
            MacResizeHandle(
                title: "resize.peek", width: $preferences.peekWidth, range: MacShellPreferences.peekWidths,
                standard: MacShellPreferences.peekDefault, sizesTrailing: true,
                identifier: MacShellIdentifiers.peekEdge
            )
            .zIndex(1)
            MacPagesHost(
                entry: entry, keep: window.mounted, bars: MacBarInsets(top: MacMetrics.tabStripHeight),
                swipe: { [window] direction in entry.flatMap { window.swipeAction(direction, on: $0) } },
                page: { place($0) }
            )
            .frame(width: max(layout.peek, 0))
        }
        .modifier(MacSidePlace(isShown: entry != nil, floats: !layout.peekIsInline))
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
                    entry: window.isSempOpen ? panel.current : nil,
                    keep: Set(panel.entries.suffix(4).map(\.id)).union([panel.current.id]),
                    bars: MacBarInsets(top: MacMetrics.tabStripHeight),
                    swipe: swipe(panel.current)
                ) {
                    place($0)
                }
                .frame(width: max(layout.panel, 0))
                .modifier(MacSempDrop(objects: window.sempObjects))
            }
            .modifier(MacSidePlace(isShown: window.isSempOpen, floats: !layout.panelIsInline))
        }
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
                        default: break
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

/// A place at the trailing side of the page, which hides without going away. Over the page it throws a shadow on it.
private struct MacSidePlace: ViewModifier {

    let isShown: Bool
    let floats: Bool

    func body(content: Content) -> some View {
        content
            .background {
                if floats { MacColors.page.macShadow(.place) } else { MacColors.page }
            }
            .frame(width: isShown ? nil : 0, alignment: .leading)
            .opacity(isShown ? 1 : 0)
            .allowsHitTesting(isShown)
            .accessibilityHidden(!isShown)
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

/// The sentence about the projects the window showed that the person lost.
private struct MacLostAlert: ViewModifier {

    // MARK: - Dependencies
    let notice: MacLostNotice?
    let isReady: Bool
    let dismiss: @MainActor () -> Void

    // MARK: - Body
    func body(content: Content) -> some View {
        content.alert(
            Text(verbatim: notice?.title ?? ""),
            // SwiftUI sets this to `false` also when it takes the alert down itself, so only the button dismisses.
            isPresented: Binding(get: { isReady && notice != nil }, set: { _ in }),
            presenting: notice
        ) { _ in
            Button(action: dismiss) { Text("common.ok", bundle: .module) }
                .accessibilityIdentifier(MacShellIdentifiers.lostOk)
        } message: { notice in
            Text(verbatim: notice.message)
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
