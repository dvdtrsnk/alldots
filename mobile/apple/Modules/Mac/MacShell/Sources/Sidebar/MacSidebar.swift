import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The sidebar of a window: the account, the areas of the app, the projects as a tree and the collections, with the
/// trash and the sync status at the bottom. The shell gives it the glass it lies on.
struct MacSidebar: View {

    // MARK: - Dependencies
    @ObservedObject var window: MacWindowModel
    let shell: MacShellModel
    @ObservedObject private var overview: ScreenStore<OverviewState, OverviewAction, OverviewTarget>
    @ObservedObject private var bubble: ScreenStore<SempBubbleState, SempBubbleAction, SempBubbleEffect>
    @ObservedObject private var preferences: MacShellPreferences
    /// Hides the sidebar, or keeps it in place when it only slid in.
    let toggle: () -> Void
    @State private var isHovering = false

    // MARK: - Init
    init(window: MacWindowModel, shell: MacShellModel, toggle: @escaping () -> Void) {
        self.window = window
        self.shell = shell
        self.toggle = toggle
        overview = shell.overview
        bubble = shell.bubble
        preferences = shell.preferences
    }

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            MacWindowDragArea()
                .frame(height: MacMetrics.tabStripHeight)
                .overlay(alignment: .trailing) { collapseButton }
            MacAccountRow(window: window, shell: shell)
                .padding(.horizontal, 8)
                .padding(.bottom, 6)
            MacSidebarInvitations(window: window, shell: shell)
            ScrollView {
                VStack(alignment: .leading, spacing: 1) {
                    MacSidebarSearchRow(window: window)
                    ForEach(MacSidebarItem.areas(shell.content, requests: bubble.state.badge)) { item in
                        if item.destination == .semp() {
                            MacSidebarItemRow(item: item, window: window)
                                .sempDropTarget { window.showSemp(about: $0) }
                        } else {
                            MacSidebarItemRow(item: item, window: window)
                        }
                    }
                    MacSidebarProjects(window: window, shell: shell)
                    collections
                }
                .padding(.horizontal, 8)
                .padding(.bottom, Self.fade)
            }
            .scrollIndicators(.never)
            // The rows are gone a little before the footer, so that no rest of an icon looks like a line over it.
            // An edge effect would draw a field of its own on the glass.
            .mask {
                VStack(spacing: 0) {
                    Rectangle()
                    LinearGradient(
                        colors: [.black, .black.opacity(0.4), .black.opacity(0.1), .clear, .clear],
                        startPoint: .top, endPoint: .bottom
                    )
                    .frame(height: Self.fade)
                }
            }
            footer
        }
        .frame(maxHeight: .infinity)
        // A click beside the rows does not reach the page under the glass.
        .contentShape(.rect)
        .onTapGesture {}
        .onHover { isHovering = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacShellIdentifiers.sidebar)
    }
}

// MARK: - Subviews
private extension MacSidebar {

    static var fade: CGFloat { 28 }

    var collapseButton: some View {
        Button(action: toggle) { Image(systemName: "sidebar.left") }
            .macButton(.icon)
            .macHelp(Text(preferences.isSidebarHidden ? "sidebar.show" : "sidebar.hide", bundle: .module))
            .accessibilityIdentifier(MacShellIdentifiers.sidebarToggle)
            .opacity(isHovering ? 1 : 0)
            .padding(.trailing, 8)
    }

    @ViewBuilder var collections: some View {
        let rows = MacSidebarItem.collections(shell.content)
        if !rows.isEmpty {
            MacSidebarHeader(section: .collections, title: "sidebar.collections", preferences: preferences)
            if !preferences.isCollapsed(.collections) {
                ForEach(rows) { MacSidebarItemRow(item: $0, window: window) }
            }
        }
    }

    var footer: some View {
        VStack(spacing: 1) {
            MacSyncStatusRow(store: shell.sync)
            MacSidebarItemRow(item: MacSidebarItem("trash", .trash), window: window)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
    }
}

/// The heading of a section, which a click folds.
struct MacSidebarHeader<Trailing: View>: View {

    // MARK: - Dependencies
    let section: MacShellPreferences.SidebarSection
    let title: LocalizedStringKey
    @ObservedObject var preferences: MacShellPreferences
    let trailing: Trailing
    @State private var isHovering = false

    // MARK: - Init
    init(
        section: MacShellPreferences.SidebarSection,
        title: LocalizedStringKey,
        preferences: MacShellPreferences,
        @ViewBuilder trailing: () -> Trailing = { EmptyView() }
    ) {
        self.section = section
        self.title = title
        self.preferences = preferences
        self.trailing = trailing()
    }

    // MARK: - Body
    var body: some View {
        let showsChevron = isHovering || preferences.isCollapsed(section)
        HStack(spacing: 0) {
            Button {
                withAnimation(MacMetrics.animation) { preferences.toggle(section) }
            } label: {
                HStack(spacing: 4) {
                    Text(title, bundle: .module).font(MacTypography.groupHeader).foregroundStyle(.secondary)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 8, weight: .bold))
                        .foregroundStyle(.tertiary)
                        .rotationEffect(.degrees(preferences.isCollapsed(section) ? 0 : 90))
                        .opacity(showsChevron ? 1 : 0)
                    Spacer(minLength: 0)
                }
                .padding(.leading, 8)
                .frame(height: 24)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(MacShellIdentifiers.sidebarSectionPrefix + section.rawValue)
            trailing.opacity(isHovering ? 1 : 0)
        }
        .onHover { isHovering = $0 }
        .padding(.top, 14)
    }
}

/// The search of the app at the top of the sidebar.
private struct MacSidebarSearchRow: View {

    let window: MacWindowModel
    @ObservedObject private var shortcuts = MacShortcutStore.shared

    var body: some View {
        Button { window.showSearch() } label: {
            HStack(spacing: 8) {
                MacPageIconView(MacPageIcon(symbol: "magnifyingglass"), size: 18)
                Text("sidebar.search", bundle: .module).font(MacTypography.body)
                Spacer(minLength: 0)
                if let keys = shortcuts.shortcut(.search)?.display {
                    Text(verbatim: keys).font(MacTypography.caption).foregroundStyle(.tertiary)
                }
            }
            .padding(.horizontal, 7)
            .frame(height: MacMetrics.rowHeight)
            .macRow()
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(MacShellIdentifiers.sidebarRowPrefix + "search")
    }
}

/// A row that leads to a page of its own.
struct MacSidebarItemRow: View {

    // MARK: - Dependencies
    let item: MacSidebarItem
    @ObservedObject var window: MacWindowModel

    // MARK: - Body
    var body: some View {
        let isSelected = item.destination.isPlace(of: window.current.destination)
        Button {
            window.open(item.destination, MacDisposition.requested ?? .current)
        } label: {
            HStack(spacing: 8) {
                MacPageIconView(item.icon, size: 18)
                Text(verbatim: item.title)
                    .font(MacTypography.body.weight(isSelected ? .semibold : .regular))
                    .lineLimit(1)
                Spacer(minLength: 0)
                badge
            }
            .padding(.horizontal, 7)
            .frame(height: MacMetrics.rowHeight)
            .macRow(isSelected: isSelected)
        }
        .buttonStyle(.plain)
        .help(item.title)
        .contextMenu { MacOpenActions(destination: item.destination, window: window) }
        .accessibilityIdentifier(MacShellIdentifiers.sidebarRowPrefix + item.id)
    }

    @ViewBuilder private var badge: some View {
        switch item.badge {
        case nil: EmptyView()
        case .count(let count):
            Text(count, format: .number).font(MacTypography.caption).monospacedDigit().foregroundStyle(.secondary)
        case .waiting(let count):
            Text(count, format: .number)
                .font(.system(size: 10.5, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(.white)
                .padding(.horizontal, 5)
                .frame(minWidth: 17, minHeight: 16)
                .background(Theme.Colors.destructive, in: .capsule)
        case .progress(let done, let total):
            Text(verbatim: "\(done)/\(total)")
                .font(MacTypography.caption).monospacedDigit().foregroundStyle(.secondary)
        }
    }
}

/// The items of a context menu that open a page elsewhere than in the current tab.
struct MacOpenActions: View {

    let destination: MacDestination
    let window: MacWindowModel

    var body: some View {
        Button { window.open(destination, .newTab) } label: { Text("open.newTab", bundle: .module) }
        if case .settings = destination {} else {
            Button { window.open(destination, .peek) } label: { Text("open.peek", bundle: .module) }
        }
        Button { window.open(destination, .newWindow) } label: { Text("open.newWindow", bundle: .module) }
    }
}
