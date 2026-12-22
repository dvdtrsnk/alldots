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

    private func shell() -> MacShellModel {
        MacShellModel(
            pages: MacPageFactory(models: ScriptedScreenModelFactory(), areas: []),
            preferences: MacShellPreferences(defaults: defaults), defaults: defaults, signOut: {}
        )
    }
}
