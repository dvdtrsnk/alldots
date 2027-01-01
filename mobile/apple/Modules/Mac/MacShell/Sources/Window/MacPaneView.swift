import MacKit
import SwiftUI

/// One pane of a workspace: its page with the peek at the trailing side, and over them the strip of its tabs. The pane
/// of a workspace behind another one stays in the window with nothing shown, so that its pages are kept.
struct MacPaneView<Page: View>: View {

    // MARK: - Dependencies
    @ObservedObject var window: MacWindowModel
    @ObservedObject var preferences: MacShellPreferences
    let pane: MacPane
    let pageViews: MacPageViews
    let width: CGFloat
    /// How far the sidebar reaches over the pane.
    let leading: CGFloat
    /// Whether its workspace is in front.
    let isShown: Bool
    /// Whether a panel floats over all panes, under which the peek rests.
    let hidesPeek: Bool
    @ViewBuilder let page: (MacPageEntry) -> Page

    /// The narrowest a page gets before the peek floats over it.
    private static var pageMinimum: CGFloat { 440 }

    private var isFocused: Bool { isShown && pane.id == window.focusedPaneId }
    private var isSplit: Bool { isShown && window.isSplit }
    private var showsBar: Bool { isShown && (window.isSplit || pane.tabs.count > 1) }
    private var barHeight: CGFloat { showsBar ? MacMetrics.paneBarHeight : 0 }
    private var top: CGFloat { MacMetrics.tabStripHeight + barHeight }
    private var restsPeek: Bool { hidesPeek && isFocused }
    private var holdsKeyboard: Bool { !isShown || isFocused }

    // MARK: - Body
    var body: some View {
        let showsPeek = isShown && !restsPeek
        let peek = showsPeek ? pane.activeTab.peek?.current : nil
        let space = width - leading
        let peekWidth = max(min(preferences.peekWidth, space - 60), 0)
        let isInline = space - peekWidth >= Self.pageMinimum
        let entry = isShown ? pane.activeTab.pages.current : nil
        let reserved = peek != nil && isInline
        ZStack(alignment: .trailing) {
            MacPagesHost(
                entry: entry, keep: window.mounted, views: pageViews, bars: MacBarInsets(top: top, leading: leading),
                swipe: { [window] direction in entry.flatMap { window.swipeAction(direction, on: $0) } },
                holdsKeyboard: holdsKeyboard,
                clicked: { [window, id = pane.id] in window.focusPane(id) },
                made: { [window, id = pane.id] view in window.paneViews[id] = { [weak view] in view } },
                page: { page($0) }
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .padding(.trailing, reserved ? peekWidth : 0)
            beside(peek, width: peekWidth, floats: !isInline)
        }
        .overlay(alignment: .top) { if showsBar { bar } }
        .overlay(alignment: .topTrailing) {
            if isFocused, let finding = window.finding {
                MacFindBar(find: finding) { window.endFind() }
                    .padding(.top, top + MacMetrics.Spacing.small)
                    .padding(.leading, leading)
                    .padding(.horizontal, MacMetrics.Spacing.medium)
            }
        }
        .frame(width: max(width, 0))
        .clipped()
    }

    // MARK: - Subviews
    private func beside(_ peek: MacPageEntry?, width: CGFloat, floats: Bool) -> some View {
        HStack(spacing: 0) {
            MacResizeHandle(
                title: "resize.peek", width: $preferences.peekWidth, range: MacShellPreferences.peekWidths,
                standard: MacShellPreferences.peekDefault, sizesTrailing: true,
                identifier: MacShellIdentifiers.peekEdge
            )
            .zIndex(1)
            MacPagesHost(
                entry: peek, keep: window.mounted, views: pageViews, bars: MacBarInsets(top: top),
                swipe: { [window] direction in peek.flatMap { window.swipeAction(direction, on: $0) } },
                holdsKeyboard: holdsKeyboard,
                clicked: { [window, id = pane.id] in window.focusPane(id) },
                made: { [window, id = pane.id] view in window.peekViews[id] = { [weak view] in view } },
                page: { page($0) }
            )
            .frame(width: width)
        }
        .modifier(MacSidePlace(isShown: peek != nil, floats: floats))
    }

    /// The tabs of the pane, under the strip of the workspaces.
    private var bar: some View {
        GlassEffectContainer(spacing: 0) {
            GeometryReader { proxy in
                let buttons: CGFloat = isSplit ? 2 : 1
                let taken = buttons * (MacMetrics.Glass.strip + MacMetrics.Spacing.small)
                HStack(spacing: MacMetrics.Spacing.small) {
                    if isSplit { closeSplit }
                    MacTabTrack(items: items, width: proxy.size.width - taken, actions: actions)
                    newTab
                    Spacer(minLength: 0)
                }
                .frame(maxHeight: .infinity)
            }
        }
        .padding(.horizontal, MacMetrics.Spacing.medium)
        .frame(height: MacMetrics.paneBarHeight)
        .padding(.leading, leading)
        .padding(.top, MacMetrics.tabStripHeight)
        .accessibilityElement(children: .contain)
    }

    private var closeSplit: some View {
        Button { window.closeSplit(pane.id) } label: { Image(systemName: "xmark") }
            .macHelp(Text("split.close", bundle: .module))
            .accessibilityIdentifier(MacShellIdentifiers.closeSplit)
            .macButton(.glassIcon)
    }

    private var newTab: some View {
        Button {
            window.focusPane(pane.id)
            window.newTab()
        } label: { Image(systemName: "plus") }
            .macHelp(Text("tab.new", bundle: .module))
            .accessibilityIdentifier(MacShellIdentifiers.newTab)
            .macButton(.glassIcon)
    }

    private var items: [MacTrackItem] {
        pane.tabs.map { tab in
            MacTrackItem(
                id: tab.id, context: tab.pages.current.context, isActive: tab.id == pane.activeTabId,
                isPinned: tab.isPinned, isDimmed: isSplit && !isFocused,
                identifier: MacShellIdentifiers.tabPrefix, closeIdentifier: MacShellIdentifiers.tabClosePrefix,
                closeTitle: "tab.close"
            )
        }
    }

    private var actions: MacTrackActions {
        MacTrackActions(
            select: window.select(_:),
            close: window.close,
            move: window.move,
            drop: { [window] id, isOutside, point in window.drop(id, isOutside: isOutside, at: point) },
            commands: window.commands(ofTab:)
        )
    }
}

/// The edge between two panes: a drag widens one at the cost of the other, a double click makes all alike.
struct MacPaneDivider: View {

    // MARK: - Dependencies
    let window: MacWindowModel
    /// The pane the edge is after.
    let index: Int
    /// The width all panes share.
    let width: CGFloat

    // MARK: - State
    @State private var moved: CGFloat?
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        Rectangle()
            .fill(isHovering || moved != nil ? Color.primary.opacity(0.22) : MacColors.separator)
            .frame(width: 1)
            .frame(maxHeight: .infinity)
            .overlay {
                Color.clear
                    .frame(width: 11)
                    .contentShape(.rect)
                    .pointerStyle(.columnResize)
                    .onHover { isHovering = $0 }
                    .gesture(drag)
                    .onTapGesture(count: 2) { window.equalizeSplits() }
                    .accessibilityElement()
                    .accessibilityLabel(Text("resize.split", bundle: .module))
                    .accessibilityAdjustableAction { direction in
                        resize(by: direction == .increment ? 40 : -40)
                    }
                    .accessibilityIdentifier(MacShellIdentifiers.splitEdge)
            }
    }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 1, coordinateSpace: .global)
            .onChanged { value in
                resize(by: value.translation.width - (moved ?? 0))
                moved = value.translation.width
            }
            .onEnded { _ in moved = nil }
    }

    private func resize(by points: CGFloat) {
        guard width > 0 else { return }
        window.resize(edgeAfter: index, by: points / width, minimum: MacWorkspace.paneMinimum / width)
    }
}
