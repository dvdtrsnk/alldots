import AppKit
import CoreKit
import MacKit
@testable import MacShell
import XCTest

@MainActor
final class MacShellModelTests: XCTestCase {

    private static let suite = "MacShellModelTests"
    private let defaults = UserDefaults(suiteName: suite) ?? .standard

    override func setUp() async throws { defaults.removePersistentDomain(forName: Self.suite) }

    func testAPageIsListedOnceWithTheTitleItToldLastAlsoAfterARelaunch() {
        let shell = shell()
        let window = MacWindowModel(shell: shell, destination: .inbox)
        window.open(.project(id: "p"))
        window.current.context.describe(title: "Alldots", icon: MacPageIcon(symbol: "star"))
        window.open(.habits)
        window.open(.project(id: "p"))
        let recents = MacRecents(defaults: defaults).pages
        XCTAssertEqual(recents.map(\.destination), [.project(id: "p"), .habits, .inbox])
        XCTAssertEqual(recents.first?.title, "Alldots")
    }

    func testAPageOpenedAgainIsCalledByItsNameFromTheStart() {
        let shell = shell()
        let window = MacWindowModel(shell: shell, destination: .inbox)
        window.open(.project(id: "p"))
        window.current.context.describe(title: "Alldots", icon: nil)
        window.newTab(.project(id: "p"))
        XCTAssertEqual(window.current.context.displayTitle, "Alldots")
    }

    func testAPassingPageIsNotListed() {
        let window = MacWindowModel(shell: shell(), destination: .start)
        window.open(.mailCompose(.new))
        XCTAssertEqual(MacRecents(defaults: defaults).pages, [])
    }

    func testNothingOfThePersonIsLeftWhenTheSessionEndedWithoutAShell() {
        MacWindowModel(shell: shell(), destination: .inbox).open(.project(id: "p"))
        MacRecents.forget(in: defaults)
        XCTAssertEqual(MacRecents(defaults: defaults).pages, [])
    }

    func testTheArrangementIsKeptAndStaysInItsBounds() {
        let preferences = MacShellPreferences(defaults: defaults)
        preferences.sidebarWidth = 300
        preferences.toggle(.projects)
        preferences.zoomIn()
        defaults.set(9_000.0, forKey: "macPeekWidth")
        let restored = MacShellPreferences(defaults: defaults)
        XCTAssertEqual(restored.sidebarWidth, 300)
        XCTAssertTrue(restored.isCollapsed(.projects))
        XCTAssertEqual(restored.textScale, 1.15)
        XCTAssertEqual(restored.peekWidth, MacShellPreferences.peekWidths.upperBound)
    }

    func testTheTextZoomsStepByStepToItsEnds() {
        let preferences = MacShellPreferences(defaults: defaults)
        while preferences.canZoomIn { preferences.zoomIn() }
        XCTAssertEqual(preferences.textScale, 1.75)
        while preferences.canZoomOut { preferences.zoomOut() }
        XCTAssertEqual(preferences.textScale, 0.8)
    }

    func testTheTabsShareTheWidthAndScrollOnceTheyCannotGetNarrower() {
        let few = MacTabLayout(count: 2, pins: 1, width: 1_000)
        XCTAssertEqual(few.offset(of: 1), 40)
        XCTAssertEqual(few.total, 40 + 222)
        let many = MacTabLayout(count: 40, pins: 0, width: 600)
        XCTAssertEqual(many.total, 40 * 48)
        XCTAssertEqual(many.index(at: 100), 2)
    }

    func testTheWindowThatMovedAProjectLastAsksAndTheQuestionOfAnotherIsTakenBackFirst() {
        let models = ScriptedScreenModelFactory()
        let projects = ScriptedCollectionScreenModel(state: CollectionState())
        models.collection = { _ in projects }
        let shell = MacShellModel(
            pages: MacPageFactory(models: models, areas: []),
            preferences: MacShellPreferences(defaults: defaults), defaults: defaults, signOut: {}
        )
        let first = MacWindowModel(shell: shell, destination: .inbox)
        let second = MacWindowModel(shell: shell, destination: .inbox)
        let dismissed = { projects.actions.filter { $0 == .dismissMove }.count }

        shell.asksMove(in: first)
        XCTAssertIdentical(shell.movingWindow, first)
        let before = dismissed()
        shell.asksMove(in: first)
        XCTAssertEqual(dismissed(), before)
        shell.asksMove(in: second)
        XCTAssertIdentical(shell.movingWindow, second)
        XCTAssertEqual(dismissed(), before + 1)
    }

    private func shell() -> MacShellModel {
        MacShellModel(
            pages: MacPageFactory(models: ScriptedScreenModelFactory(), areas: []),
            preferences: MacShellPreferences(defaults: defaults), defaults: defaults, signOut: {}
        )
    }
}

/// The question about a move to another tenant, in a window that shows the whole app.
@MainActor
final class MacMoveQuestionTests: MacShellViewTestCase {

    func testYesAndNoOfTheQuestionSendTheirAction() async throws {
        let offer = ItemMoveOffer(
            itemId: "p", title: "Cottage", projectId: "q", projectTitle: "Home", audience: .othersSee, contents: nil
        )
        for (isConfirmed, action) in [(true, CollectionAction.confirmMove), (false, .dismissMove)] {
            let projects = ScriptedCollectionScreenModel(
                state: CollectionState(phase: .content, move: ItemMoveView(offer: offer))
            )
            let model = try await show { $0.collection = { _ in projects } }
            XCTAssertNil(window.attachedSheet, "No window has moved anything yet")
            shell?.asksMove(in: model)
            // The window looks again when what the projects show changes.
            projects.publish(CollectionState(phase: .content, search: "a", move: ItemMoveView(offer: offer)))
            try await wait { window.attachedSheet != nil }
            let buttons = views(in: window.attachedSheet).compactMap { $0 as? NSButton }.filter { $0.action != nil }
            let pressed = buttons.first { ($0.keyEquivalent == "\u{1b}") != isConfirmed }
            try XCTUnwrap(pressed).performClick(nil)
            try await wait { projects.actions.contains(action) }
            window.contentView = nil
        }
    }
}
