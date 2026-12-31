import SwiftUI

/// The row over a page: the path and the title at the leading edge, the page's actions and its "…" menu on glass at the
/// trailing one, and what the place adds: the button of Semp in a tab, and in a panel at the side "close", "open as
/// page" and, once it has a history, "back".
struct MacPageHeader<Status: View, Actions: View, MenuContent: View>: View {

    // MARK: - Dependencies
    let title: String
    let icon: MacPageIcon?
    let breadcrumb: [MacCrumb]
    let status: Status
    let actions: Actions
    let menu: MenuContent
    @Environment(\.macPagePlacement)
    private var placement
    @Environment(\.macPageContext)
    private var context
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Body
    var body: some View {
        GlassEffectContainer(spacing: 0) {
            HStack(spacing: MacMetrics.Spacing.small) {
                if placement == .peek || placement == .panel { MacGlassGroup { panelButtons } }
                MacBreadcrumb(crumbs: breadcrumb, title: title, icon: icon)
                Spacer(minLength: MacMetrics.Spacing.tiny)
                status.font(MacTypography.body).foregroundStyle(.secondary)
                MacGlassGroup {
                    actions
                    if MenuContent.self != EmptyView.self { moreMenu }
                }
                if placement == .tab { sempButton }
            }
        }
        .padding(.horizontal, 12)
        .frame(height: MacMetrics.pageHeaderHeight)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacKitIdentifiers.pageHeader)
    }
}

// MARK: - Subviews
private extension MacPageHeader {

    @ViewBuilder var panelButtons: some View {
        Button { navigator.closePeek() } label: { Image(systemName: "chevron.right.2") }
            .macHelp(Text("header.closePeek", bundle: .module))
            .accessibilityIdentifier(MacKitIdentifiers.peekClose)
        Button { openAsPage() } label: { Image(systemName: "arrow.up.left.and.arrow.down.right") }
            .macHelp(Text("header.openAsPage", bundle: .module))
            .accessibilityIdentifier(MacKitIdentifiers.peekExpand)
        if let context { MacPanelMoves(context: context, navigator: navigator) }
    }

    var moreMenu: some View {
        Menu { menu } label: { Image(systemName: "ellipsis") }
            .menuStyle(.button)
            .menuIndicator(.hidden)
            .fixedSize()
            .macHelp(Text("header.more", bundle: .module))
            .accessibilityIdentifier(MacKitIdentifiers.pageMenu)
    }

    var sempButton: some View {
        Button { navigator.toggleSemp() } label: { Image(systemName: "sparkles") }
            .macHelp(Text("header.semp", bundle: .module))
            .macButton(.glassIcon)
            .accessibilityIdentifier(MacKitIdentifiers.semp)
            .sempDropTarget { navigator.showSemp(about: $0) }
    }

    /// The page of the panel as a page of a tab, where a modifier key asks for it if one is down.
    func openAsPage() {
        guard let context else { return }
        let requested = MacDisposition.requested
        navigator.openAsPage(context.destination, requested == .peek ? nil : requested)
    }
}

/// The moves of a panel at the side: back, which a tab has in its strip, and to the things next to its own in the list
/// beside it.
private struct MacPanelMoves: View {

    @ObservedObject var context: MacPageContext
    let navigator: MacNavigator
    @ObservedObject private var shortcuts = MacShortcutStore.shared

    var body: some View {
        if context.canGoBack {
            Button { navigator.goBack() } label: { Image(systemName: "chevron.left") }
                .macHelp(Text("header.back", bundle: .module))
                .accessibilityIdentifier(MacKitIdentifiers.panelBack)
        }
        if !context.steps.isEmpty {
            Button { navigator.step(-1) } label: { Image(systemName: "chevron.up") }
                .macHelp(help(String(localized: "header.previous", bundle: .module), .previousInPeek))
                .disabled(!context.steps.contains(-1))
                .accessibilityIdentifier(MacKitIdentifiers.peekPrevious)
            Button { navigator.step(1) } label: { Image(systemName: "chevron.down") }
                .macHelp(help(String(localized: "header.next", bundle: .module), .nextInPeek))
                .disabled(!context.steps.contains(1))
                .accessibilityIdentifier(MacKitIdentifiers.peekNext)
        }
    }

    /// `title` with the keys the person has given the command, if any.
    private func help(_ title: String, _ action: MacAppAction) -> Text {
        Text(verbatim: shortcuts.shortcut(action).map { "\(title) (\($0.display))" } ?? title)
    }
}

/// The path of a page: `Work / Alldots / Mac app`. The steps in the middle fold into "…" when the row is narrow.
private struct MacBreadcrumb: View {

    // MARK: - Dependencies
    let crumbs: [MacCrumb]
    let title: String
    let icon: MacPageIcon?
    @ObservedObject private var projects = MacProjectColors.shared
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Init
    init(crumbs: [MacCrumb], title: String, icon: MacPageIcon?) {
        self.crumbs = crumbs
        self.title = title
        self.icon = icon
    }

    // MARK: - Body
    var body: some View {
        ViewThatFits(in: .horizontal) {
            row(crumbs, folded: []).fixedSize()
            if crumbs.count > 2 {
                row([crumbs[0]], folded: Array(crumbs.dropFirst())).fixedSize()
            }
            row([], folded: crumbs)
        }
    }

    private func row(_ shown: [MacCrumb], folded: [MacCrumb]) -> some View {
        HStack(spacing: 1) {
            ForEach(Array(shown.enumerated()), id: \.offset) { _, crumb in
                step(crumb)
                separator
            }
            if !folded.isEmpty {
                Menu {
                    ForEach(Array(folded.enumerated()), id: \.offset) { _, crumb in
                        Button(crumb.title) { crumb.destination.map { navigator.follow($0, plain: .current) } }
                    }
                } label: {
                    Text(verbatim: "…")
                }
                .menuStyle(.button)
                .macButton(.quiet)
                .menuIndicator(.hidden)
                .fixedSize()
                .macHelp(Text("header.path", bundle: .module))
                separator
            }
            HStack(spacing: 6) {
                if let icon { MacPageIconView(icon, size: 16) }
                Text(verbatim: title).lineLimit(1).truncationMode(.tail)
            }
            .font(MacTypography.bodyStrong)
            .padding(.horizontal, 6)
            .help(title)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
        }
    }

    private var separator: some View {
        Text(verbatim: "/")
            .font(MacTypography.body)
            .foregroundStyle(.tertiary)
            .accessibilityHidden(true)
    }

    /// A project has its own color in the path, whatever the page knows of it.
    private func icon(of crumb: MacCrumb) -> MacPageIcon? {
        projects.icon(for: crumb.destination) ?? crumb.icon ?? crumb.destination?.projectId.map { _ in
            .project(color: nil)
        }
    }

    private func step(_ crumb: MacCrumb) -> some View {
        Button { crumb.destination.map { navigator.follow($0, plain: .current) } } label: {
            HStack(spacing: 6) {
                if let icon = icon(of: crumb) { MacPageIconView(icon, size: 16) }
                Text(verbatim: crumb.title).lineLimit(1).frame(maxWidth: 180)
            }
            .fixedSize()
        }
        .macButton(.quiet)
        .disabled(crumb.destination == nil)
        .help(crumb.title)
    }
}
