import AppKit
import Combine
import CoreKit
import MacKit

/// What the search panel lists and what its keys and rows do.
@MainActor
final class MacPaletteModel: ObservableObject {

    // MARK: - Dependencies
    let store: ScreenStore<SearchState, SearchAction, SearchEffect>
    private let window: MacWindowModel
    private let shell: MacShellModel

    // MARK: - Published Properties
    @Published var query = "" {
        didSet {
            guard query != oldValue else { return }
            cursor = 0
            store.send(.queryChanged(query))
        }
    }
    @Published var cursor = 0

    // MARK: - Properties
    /// How the result being opened opens: the effect with its page follows the action.
    private var disposition: MacDisposition?
    private var following: AnyCancellable?

    // MARK: - Init
    init(window: MacWindowModel, shell: MacShellModel) {
        self.window = window
        self.shell = shell
        store = ScreenStore(shell.pages.models.makeSearch())
        following = store.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }
    }
}

// MARK: - Content
extension MacPaletteModel {

    static let scopes: [SearchGroupType?] = [nil] + SearchGroupType.allCases

    var typed: MacPaletteQuery { MacPaletteQuery(query) }

    var rows: [MacPaletteRow] { sections.flatMap(\.rows) }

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

    private static func nonempty(_ sections: [MacPaletteSection]) -> [MacPaletteSection] {
        sections.filter { !$0.rows.isEmpty }
    }

    private func section(
        _ id: String,
        _ title: String.LocalizationValue,
        _ rows: some Collection<MacPaletteRow>
    ) -> MacPaletteSection {
        MacPaletteSection(id: id, title: String(localized: title, bundle: .module), rows: Array(rows))
    }

    private func count(of group: SearchGroup) -> String {
        guard group.total > group.results.count else { return group.total.formatted() }
        let format = String(localized: "search.group.partial", bundle: .module)
        return String(format: format, locale: .current, group.results.count, group.total)
    }

    /// The pages visited lately but the one in front.
    private var pages: [MacPaletteRow] {
        shell.recents.pages.filter { $0.destination != window.current.destination }.map { page in
            let kind = page.destination.kindTitle
            return MacPaletteRow(
                id: "page.\(page.destination)", icon: page.displayIcon, title: page.displayTitle,
                subtitle: page.displayTitle == kind ? nil : kind,
                choice: .page(page.destination)
            )
        }
    }

    private var commands: [MacPaletteRow] {
        let window = window
        let newTask = MacShortcutStore.shared.shortcut(.newTask)?.display
        let creations = MacCreation.available(shell.content).map { creation in
            MacPaletteRow(
                id: "create.\(creation.id)", icon: MacPageIcon(symbol: creation.symbol), title: creation.title,
                hint: creation.id == "task" ? newTask : nil, choice: .command { window.create(creation.what) }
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
        let todayKeys = MacShortcutStore.shared.shortcut(.today)?.display
        let today = MacPaletteRow(
            id: "go.today", icon: MacDestination.journal().kindIcon,
            title: String(localized: "search.today", bundle: .module), hint: todayKeys, choice: .page(.journal())
        )
        return creations + page + [today] + areas
    }
}

// MARK: - Actions
extension MacPaletteModel {

    func press(_ key: MacPanelKeys.Key, _ modifiers: NSEvent.ModifierFlags) {
        let rows = rows
        switch key {
        case .previous: if !rows.isEmpty { cursor = (cursor - 1 + rows.count) % rows.count }
        case .next: if !rows.isEmpty { cursor = (cursor + 1) % rows.count }
        case .submit: if rows.indices.contains(cursor) { choose(rows[cursor], MacDisposition(modifiers: modifiers)) }
        case .tab: cycleScope(modifiers.contains(.shift) ? -1 : 1)
        case .escape: window.endSearch()
        }
    }

    private func cycleScope(_ step: Int) {
        guard !typed.isEmpty else { return }
        let index = Self.scopes.firstIndex(of: store.state.scope) ?? 0
        select(Self.scopes[(index + step + Self.scopes.count) % Self.scopes.count])
    }

    func select(_ scope: SearchGroupType?) {
        cursor = 0
        store.send(.selectScope(scope))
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

    func project(ofSpace spaceId: String) -> String? { shell.sharedRoots[spaceId] }

    func open(_ destination: MacDestination?) {
        window.endSearch()
        guard let destination else { return }
        window.open(destination, disposition ?? destination.naturalDisposition)
    }
}
