import CoreKit
import MacKit
@testable import MacShell
import XCTest

/// The sharing sheet over a window.
@MainActor
final class MacWindowSharingTests: XCTestCase {

    private let task = MacDestination.item(kind: .task, id: "t")
    private let window = MacWindowModel(shell: nil, destination: .inbox)

    func testSharingOpensOverTheWindowFromAPageItsPeekAndTheQuickCreatePanel() throws {
        window.open(task, .peek)
        let peek = window.navigation(of: try XCTUnwrap(window.activeTab.peek?.current))
        for navigator in [window.navigation(of: window.current), peek] {
            navigator.showSharing(projectId: "p")
            XCTAssertEqual(window.sharing?.id, "p")
            window.sharing = nil
        }
        window.create(.task())
        try XCTUnwrap(window.creating).showSharing(projectId: "q")
        XCTAssertEqual(window.sharing?.id, "q")
        XCTAssertNil(window.creating)
    }

    func testADraftIsAskedAboutBeforeTheSharingOpens() throws {
        window.create(.task())
        try XCTUnwrap(window.creating).hasDraft = { true }
        window.showSharing(projectId: "p")
        window.keepDraft()
        XCTAssertNil(window.sharing)
        XCTAssertNotNil(window.creating)
        window.showSharing(projectId: "p")
        XCTAssertTrue(window.isDiscarding)
        window.discardDraft()
        XCTAssertEqual(window.sharing?.id, "p")
        XCTAssertNil(window.creating)
    }

    func testThePageBehindTheSharingHasNoCommandsAndEscapeClosesIt() {
        let context = window.current.context
        context.setCommands([MacCommand("page.command", title: "Command") {}], owner: UUID())
        window.showSharing(projectId: "p")
        XCTAssertTrue(window.isCovered)
        XCTAssertTrue(context.isCovered)
        XCTAssertNil(window.command("page.command", of: context))
        XCTAssertTrue(window.escape())
        XCTAssertNil(window.sharing)
        XCTAssertFalse(context.isCovered)
    }

    func testASharedProjectOpensInItsTenantAndClosesTheSharing() {
        window.open(.habits)
        window.showSharing(projectId: "p")
        window.navigation(of: window.current).openSharedProject(id: "p", spaceId: "s", name: "Cottage")
        XCTAssertNil(window.sharing)
        XCTAssertEqual(history(window), [.inbox, .habits, .project(id: "p", spaceId: "s")])
        XCTAssertEqual(window.snapshot.tabs.first?.pages.last?.destination, .project(id: "p", spaceId: "s"))
    }

    func testASharedProjectIsAskedForAfterTheDraftAndRememberedInRecents() throws {
        let defaults = UserDefaults(suiteName: "MacWindowSharingTests") ?? .standard
        defaults.removePersistentDomain(forName: "MacWindowSharingTests")
        let shell = MacShellModel(
            pages: MacPageFactory(models: ScriptedScreenModelFactory(), areas: []),
            preferences: MacShellPreferences(defaults: defaults), defaults: defaults, signOut: {}
        )
        let window = MacWindowModel(shell: shell, destination: .inbox)
        window.create(.task())
        try XCTUnwrap(window.creating).hasDraft = { true }
        window.openSharedProject(id: "p", spaceId: "s", name: "Cottage")
        XCTAssertEqual(window.current.destination, .inbox)
        window.discardDraft()
        XCTAssertEqual(window.current.destination, .project(id: "p", spaceId: "s"))
        XCTAssertEqual(shell.recents.pages.first?.destination, .project(id: "p", spaceId: "s"))
        XCTAssertEqual(shell.sharedProjects["s"], ["p"])
    }
}
