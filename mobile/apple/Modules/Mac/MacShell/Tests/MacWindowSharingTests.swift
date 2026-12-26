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

    func testASharedProjectOfAnotherTenantChangesNoTabHistoryOrStoredWindow() {
        window.open(.habits)
        let before = window.snapshot
        window.navigation(of: window.current).openSharedProject(id: "p", spaceId: "s", name: "Cottage")
        XCTAssertEqual(window.sharing?.id, "p")
        XCTAssertEqual(window.snapshot, before)
        XCTAssertEqual(shown, [.habits])
    }

    private var shown: [MacDestination] { window.tabs.map(\.pages.current.destination) }
}
