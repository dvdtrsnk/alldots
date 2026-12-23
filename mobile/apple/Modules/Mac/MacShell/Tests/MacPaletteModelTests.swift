import AppKit
import CoreKit
import MacKit
@testable import MacShell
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
        let (palette, window, _) = palette()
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
        let (palette, _, _) = palette()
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
        let (palette, _, _) = palette()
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
        let (palette, _, _) = palette()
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
            let (palette, window, _) = palette()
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
        let (palette, window, _) = palette()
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

    // MARK: - Helpers
    private func palette() -> (MacPaletteModel, MacWindowModel, MacShellModel) {
        let models = ScriptedScreenModelFactory()
        models.search = { [search] in search }
        let shell = MacShellModel(
            pages: MacPageFactory(models: models, areas: []),
            preferences: MacShellPreferences(defaults: defaults), defaults: defaults, signOut: {}
        )
        let window = MacWindowModel(shell: shell, destination: .inbox)
        return (MacPaletteModel(window: window, shell: shell), window, shell)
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
