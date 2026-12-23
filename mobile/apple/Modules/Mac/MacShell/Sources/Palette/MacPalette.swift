import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The search of the app and its commands in one panel. Before anything is typed it offers the pages visited lately,
/// the recent searches and the commands; then the pages, the commands and everything the server finds, grouped by
/// kind. The arrows move, Return opens, ⌘Return opens in a new tab and Tab goes through the kinds.
struct MacPalette: View {

    // MARK: - Dependencies
    let window: MacWindowModel
    let shell: MacShellModel
    @StateObject private var store: ScreenStore<SearchState, SearchAction, SearchEffect>

    // MARK: - State
    @State private var query = ""
    @State private var cursor = 0
    /// How the result being opened opens: the effect with its page follows the action.
    @State private var disposition: MacDisposition?
    /// Where the pointer last was: rows that scroll under a resting pointer do not take the selection.
    @State private var pointer = CGPoint.zero
    @FocusState private var isFocused: Bool

    // MARK: - Init
    init(window: MacWindowModel, shell: MacShellModel) {
        self.window = window
        self.shell = shell
        _store = StateObject(wrappedValue: ScreenStore(shell.pages.models.makeSearch()))
    }

    // MARK: - Body
    var body: some View {
        let sections = sections
        let rows = sections.flatMap(\.rows)
        VStack(spacing: 0) {
            field
            Rectangle().fill(MacColors.separator).frame(height: 1)
            if !typed.isEmpty { scopes }
            list(sections, rows: rows)
            Rectangle().fill(MacColors.separator).frame(height: 1)
            footer
        }
        .background { MacPanelKeys { key, modifiers in press(key, modifiers, rows: rows) } }
        .onChange(of: query) { _, text in
            cursor = 0
            store.send(.queryChanged(text))
        }
        .onChange(of: rows.count) { _, count in if cursor >= count { cursor = 0 } }
        .observing(store) { effect in open(MacDestination(effect)) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacShellIdentifiers.palette)
    }
}

// MARK: - Subviews
private extension MacPalette {

    var field: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass").font(.system(size: 16)).foregroundStyle(.secondary)
            TextField(text: $query) { Text("search.prompt", bundle: .module) }
                .textFieldStyle(.plain)
                .font(.system(size: 17))
                .focused($isFocused)
                .macInitialFocus($isFocused)
                .accessibilityIdentifier(MacShellIdentifiers.paletteField)
            if store.state.phase == .searching { ProgressView().controlSize(.small) }
            if !query.isEmpty {
                Button { query = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.tertiary) }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("search.clear", bundle: .module))
            }
        }
        .padding(.horizontal, 16)
        .frame(height: 52)
    }

    var scopes: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 4) {
                ForEach(Self.scopes, id: \.self) { scope in
                    let isSelected = store.state.scope == scope
                    Button { select(scope) } label: {
                        Text(verbatim: scope?.title ?? String(localized: "search.scope.all", bundle: .module))
                            .font(MacTypography.caption.weight(isSelected ? .semibold : .regular))
                            .foregroundStyle(isSelected ? AnyShapeStyle(.white) : AnyShapeStyle(.secondary))
                            .padding(.horizontal, 9)
                            .frame(height: 22)
                            .background(isSelected ? Theme.Colors.appAccent : .primary.opacity(0.06), in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                    .accessibilityIdentifier(MacShellIdentifiers.scopePrefix + (scope.map { "\($0)" } ?? "all"))
                }
            }
            .padding(.horizontal, 14)
        }
        .scrollIndicators(.never)
        .frame(height: 38)
    }

    func list(_ sections: [MacPaletteSection], rows: [MacPaletteRow]) -> some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(sections) { section in
                        heading(section)
                        ForEach(section.rows) { row in
                            line(row, isSelected: rows.indices.contains(cursor) && rows[cursor].id == row.id)
                                .id(row.id)
                                .onContinuousHover(coordinateSpace: .global) { hover(row, $0, rows: rows) }
                        }
                    }
                    status
                }
                .padding(.horizontal, 8)
                .padding(.bottom, 8)
            }
            .onChange(of: cursor) { _, cursor in
                if rows.indices.contains(cursor) { reader.scrollTo(cursor == 0 ? sections.first?.id : rows[cursor].id) }
            }
        }
        .frame(height: 400)
    }

    func heading(_ section: MacPaletteSection) -> some View {
        HStack {
            Text(verbatim: section.title)
            Spacer()
            if let count = section.count { Text(verbatim: count).fontWeight(.regular) }
        }
        .font(MacTypography.groupHeader)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 8)
        .padding(.top, 12)
        .padding(.bottom, 4)
        .id(section.id)
        .accessibilityAddTraits(.isHeader)
    }

    func line(_ row: MacPaletteRow, isSelected: Bool) -> some View {
        Button { choose(row, MacDisposition.requested) } label: {
            HStack(alignment: row.snippet == nil ? .center : .top, spacing: 10) {
                MacPageIconView(row.icon, size: 22)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(typed.emphasised(row.title)).font(MacTypography.body).lineLimit(1).layoutPriority(1)
                        if let subtitle = row.subtitle {
                            Text(verbatim: subtitle)
                                .font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }
                    if let snippet = row.snippet {
                        Text(typed.emphasised(snippet))
                            .font(MacTypography.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }
                }
                Spacer(minLength: 0)
                if let hint = row.hint { Text(verbatim: hint).font(MacTypography.caption).foregroundStyle(.tertiary) }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .frame(minHeight: 34)
            .background(
                Color.primary.opacity(isSelected ? MacMetrics.Fill.selected : 0),
                in: .rect(cornerRadius: MacMetrics.Radius.small)
            )
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(MacShellIdentifiers.paletteRowPrefix + row.id)
    }

    @ViewBuilder var status: some View {
        if !typed.isEmpty {
            switch store.state.phase {
            case .empty:
                MacStatusView(.empty(title: Text("search.empty", bundle: .module), symbol: "magnifyingglass"))
                    .frame(height: 220)
            case .failure(let failure):
                MacStatusView(.failure(failure) { store.send(.retry) }).frame(height: 220)
            case .recents, .searching, .results: EmptyView()
            }
        }
    }

    var footer: some View {
        HStack(spacing: 14) {
            key("↑↓", "search.hint.move")
            key("⏎", "search.hint.open")
            key("⌘⏎", "search.hint.newTab")
            if !typed.isEmpty { key("⇥", "search.hint.scope") }
            Spacer()
            key("esc", "search.hint.close")
        }
        .padding(.horizontal, 16)
        .frame(height: 32)
        .accessibilityHidden(true)
    }

    func key(_ keys: String, _ title: LocalizedStringKey) -> some View {
        HStack(spacing: 5) {
            Text(verbatim: keys).foregroundStyle(.secondary)
            Text(title, bundle: .module).foregroundStyle(.tertiary)
        }
        .font(MacTypography.caption)
    }
}

// MARK: - Content
private extension MacPalette {

    static let scopes: [SearchGroupType?] = [nil] + SearchGroupType.allCases

    var typed: MacPaletteQuery { MacPaletteQuery(query) }

    var sections: [MacPaletteSection] {
        let commands = commands
        guard !typed.isEmpty else {
            return Self.nonempty([
                section("recentPages", "search.pages", pages.prefix(7)),
                section("recentSearches", "search.recent", store.state.recents.prefix(5).map {
                    MacPaletteRow(
                        id: "search." + $0, icon: MacPageIcon(symbol: "clock"), title: $0, choice: .search($0)
                    )
                }),
                section("commands", "search.commands", commands)
            ])
        }
        let matching = store.state.scope == nil ? commands.filter { typed.matches($0.title) } : []
        let visited = store.state.scope == nil ? pages.filter { typed.matches($0.title) } : []
        let subtitle = SearchSubtitle(date: DisplayDate(now: .now))
        let results = store.state.groups.map { group in
            MacPaletteSection(
                id: "group.\(group.type)",
                title: group.type.title,
                count: count(of: group),
                rows: group.results.map { MacPaletteRow($0, type: group.type, subtitle: subtitle) }
            )
        }
        return Self.nonempty(
            [
                section("commands", "search.commands", matching.prefix(4)),
                section("recentPages", "search.pages", visited.prefix(4))
            ] + results
        )
    }

    static func nonempty(_ sections: [MacPaletteSection]) -> [MacPaletteSection] {
        sections.filter { !$0.rows.isEmpty }
    }

    func section(
        _ id: String,
        _ title: String.LocalizationValue,
        _ rows: some Collection<MacPaletteRow>
    ) -> MacPaletteSection {
        MacPaletteSection(id: id, title: String(localized: title, bundle: .module), rows: Array(rows))
    }

    func count(of group: SearchGroup) -> String {
        guard group.total > group.results.count else { return group.total.formatted() }
        let format = String(localized: "search.group.partial", bundle: .module)
        return String(format: format, locale: .current, group.results.count, group.total)
    }

    /// The pages visited lately but the one in front.
    var pages: [MacPaletteRow] {
        shell.recents.pages.filter { $0.destination != window.current.destination }.map { page in
            let kind = page.destination.kindTitle
            return MacPaletteRow(
                id: "page.\(page.destination)", icon: page.displayIcon, title: page.displayTitle,
                subtitle: page.displayTitle == kind ? nil : kind,
                choice: .page(page.destination)
            )
        }
    }

    var commands: [MacPaletteRow] {
        let window = window
        let creations = MacCreation.available(shell.content).map { creation in
            MacPaletteRow(
                id: "create.\(creation.id)", icon: MacPageIcon(symbol: creation.symbol), title: creation.title,
                hint: creation.id == "task" ? "⌘N" : nil, choice: .command { window.create(creation.what) }
            )
        }
        // Two pages of one kind in front offer commands of the same ids.
        let offered = window.frontContexts.enumerated().flatMap { index, page in page.commands.map { (index, $0) } }
        let page = offered.filter(\.1.isEnabled).map { index, command in
            MacPaletteRow(
                id: "command.\(index).\(command.id)", icon: MacPageIcon(symbol: command.symbol ?? "command"),
                title: command.title, hint: command.shortcut?.display, choice: .command(command.action)
            )
        }
        let areas = MacShellPlaces.all(shell.content).map { place in
            MacPaletteRow(
                id: "go.\(place.id)", icon: place.icon,
                title: String(format: String(localized: "search.goTo", bundle: .module), locale: .current, place.title),
                choice: .page(place.destination)
            )
        }
        let today = MacPaletteRow(
            id: "go.today", icon: MacDestination.journal().kindIcon,
            title: String(localized: "search.today", bundle: .module), hint: "⌃⌘T", choice: .page(.journal())
        )
        return creations + page + [today] + areas
    }
}

// MARK: - Actions
private extension MacPalette {

    func press(_ key: MacPanelKeys.Key, _ modifiers: NSEvent.ModifierFlags, rows: [MacPaletteRow]) {
        switch key {
        case .previous: if !rows.isEmpty { cursor = (cursor - 1 + rows.count) % rows.count }
        case .next: if !rows.isEmpty { cursor = (cursor + 1) % rows.count }
        case .submit: if rows.indices.contains(cursor) { choose(rows[cursor], MacDisposition(modifiers: modifiers)) }
        case .tab: cycleScope(modifiers.contains(.shift) ? -1 : 1)
        case .escape: window.endSearch()
        }
    }

    func cycleScope(_ step: Int) {
        guard !typed.isEmpty else { return }
        let index = Self.scopes.firstIndex(of: store.state.scope) ?? 0
        select(Self.scopes[(index + step + Self.scopes.count) % Self.scopes.count])
    }

    func select(_ scope: SearchGroupType?) {
        cursor = 0
        store.send(.selectScope(scope))
    }

    func hover(_ row: MacPaletteRow, _ phase: HoverPhase, rows: [MacPaletteRow]) {
        guard case .active(let point) = phase, point != pointer else { return }
        let isFirst = pointer == .zero
        pointer = point
        if !isFirst, let index = rows.firstIndex(where: { $0.id == row.id }) { cursor = index }
    }

    func choose(_ row: MacPaletteRow, _ requested: MacDisposition?) {
        // ⌘Return opens the tab in front, so that the panel leaves the person on what they chose.
        let requested = requested == .backgroundTab ? .newTab : requested
        switch row.choice {
        case .page(let destination):
            window.endSearch()
            window.open(destination, requested ?? .current)
        case .search(let text): query = text
        case .command(let run):
            window.endSearch()
            run()
        case .result(let type, let result):
            store.send(.submit(query))
            disposition = requested
            store.send(.open(type: type, key: result.key))
        }
    }

    func open(_ destination: MacDestination?) {
        window.endSearch()
        guard let destination else { return }
        window.open(destination, disposition ?? destination.naturalDisposition)
    }
}
