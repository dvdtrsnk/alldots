import AppKit
import CoreKit
import MacKit
@testable import MacShell
import SwiftUI
import XCTest

/// What the search panel lists and where what is chosen in it opens.
@MainActor
final class MacPaletteModelTests: XCTestCase {

    // MARK: - Properties
    private static let suite = "MacPaletteModelTests"
    private let defaults = UserDefaults(suiteName: suite) ?? .standard
    private let search = ScriptedSearchScreenModel(state: SearchState(recents: ["vltava"]))

    override func setUp() async throws { defaults.removePersistentDomain(forName: Self.suite) }

    // MARK: - Sections
    func testBeforeAnythingIsTypedItOffersPagesSearchesAndCommands() {
        let (palette, window) = palette()
        window.open(.habits)
        window.open(.trash)
        XCTAssertEqual(palette.sections.map(\.id), ["recentPages", "recentSearches", "commands"])
        XCTAssertEqual(
            palette.sections[0].rows.map(\.title), [MacDestination.habits, .inbox].map(\.kindTitle),
            "The page in front is not among them"
        )
        XCTAssertEqual(palette.sections[1].rows.map(\.title), ["vltava"])
    }

    func testATypedTextNarrowsTheCommandsAndShowsWhatWasFoundUntilAKindIsChosen() {
        let (palette, _) = palette()
        palette.query = "new task"
        publish(.results, scope: nil, to: palette)
        XCTAssertEqual(search.actions.first, .queryChanged("new task"))
        XCTAssertEqual(palette.sections.map(\.id), ["commands", "group.task"])
        XCTAssertEqual(palette.sections[0].rows.map(\.id), ["create.task"])
        XCTAssertEqual(palette.sections[1].count, "1 of 12")
        publish(.results, scope: .task, to: palette)
        XCTAssertEqual(palette.sections.map(\.id), ["group.task"])
    }

    // MARK: - Keys
    func testTheArrowsGoAroundAndANewTextStartsAtTheFirstRow() {
        let (palette, _) = palette()
        let last = palette.rows.count - 1
        palette.press(.previous, [])
        XCTAssertEqual(palette.cursor, last)
        palette.press(.next, [])
        XCTAssertEqual(palette.cursor, 0)
        palette.press(.next, [])
        palette.query = "x"
        XCTAssertEqual(palette.cursor, 0)
    }

    func testTabGoesThroughTheKindsOnceSomethingIsTyped() {
        let (palette, _) = palette()
        palette.press(.tab, [])
        XCTAssertEqual(search.actions, [])
        palette.query = "x"
        palette.press(.tab, [])
        palette.press(.tab, .shift)
        XCTAssertEqual(search.actions.suffix(2), [
            .selectScope(SearchGroupType.allCases.first), .selectScope(SearchGroupType.allCases.last)
        ])
    }

    // MARK: - Choosing
    func testAResultIsRememberedAndOpensWhereTheKeysAskedOnceItsPageIsKnown() throws {
        for (modifiers, tabs) in [(NSEvent.ModifierFlags(), 1), (.command, 2)] {
            let (palette, window) = palette()
            window.showSearch()
            palette.query = "zz"
            publish(.results, scope: nil, to: palette)
            palette.press(.submit, modifiers)
            XCTAssertEqual(search.actions.suffix(2), [.submit("zz"), .open(type: .task, key: "t")])
            XCTAssertTrue(window.isSearching)
            palette.open(.item(kind: .task, id: "t"))
            XCTAssertFalse(window.isSearching)
            XCTAssertEqual(window.tabs.count, tabs)
            let page = tabs == 2 ? window.current : try peekPage(window)
            XCTAssertEqual(page.destination, .item(kind: .task, id: "t"))
        }
    }

    func testARecentSearchIsTypedAndAPageAndACommandCloseThePanel() throws {
        let (palette, window) = palette()
        window.showSearch()
        palette.choose(try row("search.vltava", in: palette), nil)
        XCTAssertEqual(palette.query, "vltava")
        XCTAssertTrue(window.isSearching)
        palette.query = ""
        palette.choose(try row("go.today", in: palette), nil)
        XCTAssertFalse(window.isSearching)
        XCTAssertEqual(window.current.destination, .journal())
        window.showSearch()
        palette.choose(try row("create.task", in: palette), nil)
        XCTAssertFalse(window.isSearching)
        XCTAssertNotNil(window.creating)
    }

    // MARK: - Shared projects
    func testAResultOfASharedProjectIsMarkedOrNamesItsProject() throws {
        let (palette, _) = palette()
        palette.query = "co"
        search.publish(SearchState(phase: .results, groups: [
            SearchGroup(type: .project, total: 2, results: [
                shared("c", "Cottage", isShared: true), shared("r", "Roof", isShared: false)
            ])
        ]))
        palette.store.sendNow(.retry)
        let root = try row("result.project.c", in: palette)
        XCTAssertTrue(root.isShared)
        XCTAssertNil(root.subtitle)
        let below = try row("result.project.r", in: palette)
        XCTAssertFalse(below.isShared)
        XCTAssertEqual(below.subtitle, "Cottage")
    }

    func testANewTabOfAResultIsInItsTenant() {
        let (palette, window) = palette()
        window.showSearch()
        palette.query = "co"
        search.publish(SearchState(phase: .results, groups: [
            SearchGroup(type: .project, total: 1, results: [shared("c", "Cottage", isShared: true)])
        ]))
        palette.store.sendNow(.retry)
        palette.press(.submit, .command)
        palette.open(.project(id: "c", spaceId: "s"))
        XCTAssertEqual(window.tabs.count, 2)
    }

    func testTheProjectsThatCouldNotBeSearchedAreNamedInALastLine() async throws {
        for unavailable in [["Garden"], []] {
            let models = ScriptedScreenModelFactory()
            models.search = {
                ScriptedSearchScreenModel(state: SearchState(phase: .results, unavailableSpaces: unavailable))
            }
            let shell = MacShellModel(
                pages: MacPageFactory(models: models, areas: []),
                preferences: MacShellPreferences(defaults: defaults), defaults: defaults, signOut: {}
            )
            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 640, height: 500), styleMask: .titled, backing: .buffered,
                defer: false
            )
            window.isReleasedWhenClosed = false
            window.contentView = NSHostingView(rootView: MacPalette(
                window: MacWindowModel(shell: shell, destination: .inbox), shell: shell, query: "co"
            ))
            window.orderFrontRegardless()
            try await Task.sleep(for: .milliseconds(200))
            func nodes(of element: AnyObject) -> [AnyObject] {
                [element] + (element.accessibilityChildren?() ?? []).flatMap { nodes(of: $0 as AnyObject) }
            }
            let line = window.contentView.map { nodes(of: $0) }?.first {
                $0.accessibilityIdentifier?() == MacShellIdentifiers.paletteUnavailable
            }
            XCTAssertEqual(line != nil, !unavailable.isEmpty)
            window.contentView = nil
            window.close()
        }
    }

    // MARK: - Helpers
    private func shared(_ id: String, _ title: String, isShared: Bool) -> SearchResult {
        SearchResult(
            key: id, itemId: id, threadId: nil, databaseKey: "projects", title: title, subtitle: [], snippet: nil,
            journalType: nil, journalPeriod: nil, spaceId: "s", spaceName: "Cottage", isShared: isShared
        )
    }

    private func palette() -> (MacPaletteModel, MacWindowModel) {
        let models = ScriptedScreenModelFactory()
        models.search = { [search] in search }
        let shell = MacShellModel(
            pages: MacPageFactory(models: models, areas: []),
            preferences: MacShellPreferences(defaults: defaults), defaults: defaults, signOut: {}
        )
        let window = MacWindowModel(shell: shell, destination: .inbox)
        return (MacPaletteModel(window: window, shell: shell), window)
    }

    private func publish(_ phase: SearchPhase, scope: SearchGroupType?, to palette: MacPaletteModel) {
        let result = SearchResult(
            key: "t", itemId: "t", threadId: nil, databaseKey: "tasks", title: "New task of mine", subtitle: [],
            snippet: nil, journalType: nil, journalPeriod: nil
        )
        search.publish(SearchState(phase: phase, scope: scope, groups: [
            SearchGroup(type: .task, total: 12, results: [result])
        ]))
        // The store takes the state with an action at once.
        palette.store.sendNow(.retry)
    }

    private func row(_ id: String, in palette: MacPaletteModel) throws -> MacPaletteRow {
        try XCTUnwrap(palette.rows.first { $0.id == id })
    }
}
