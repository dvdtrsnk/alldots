import CoreKit
import MacKit
@testable import MacSemp
import SwiftUI
import XCTest

/// How the objects given to Semp reach a conversation.
@MainActor
final class SempObjectsTests: XCTestCase {

    // MARK: - Fixtures
    private let models = ScriptedScreenModelFactory()
    private let bubble = ScriptedSempBubbleScreenModel(state: SempBubbleState())
    private let objects = MacSempObjects()
    private let project = SempTarget(kind: .project, title: "Web", itemId: "p1")
    /// The places the threads were opened on, in order.
    private var starts: [SempThreadStart] = []

    private func shown(_ place: MacSempPlace, _ type: SempThreadType = .chat) throws -> ShownPage {
        models.sempBubble = { [bubble] in bubble }
        models.sempThread = { [weak self] start, _, _, _, _ in
            self?.starts.append(start)
            let shown = start == .latest ? SempThreadType.chat : type
            return ScriptedSempThreadScreenModel(
                state: SempThreadState(phase: .ready, type: shown, canAttach: shown == .chat)
            )
        }
        let page = MacSempPages.view(for: .semp(place), models: models)
        return try ShownPage(
            AnyView(XCTUnwrap(page).environment(\.macSempObjects, objects)), placement: .panel
        )
    }

    // MARK: - Waiting objects
    func testObjectsThatWaitGoToTheChatInFront() async throws {
        let page = try shown(.latest)
        await page.until { self.bubble.observations > 0 }
        objects.add([project])
        await page.until { self.bubble.actions.contains(.drop(self.project)) }
        XCTAssertEqual(bubble.actions.filter { $0 != .refresh }, [.drop(project)])
        XCTAssertEqual(starts, [.latest])
        XCTAssertEqual(objects.waiting, [])
        page.close()
    }

    func testAThreadThatTakesNoObjectsMakesRoomForTheLatestChat() async throws {
        for type in [SempThreadType.item, .tick] {
            starts = []
            let page = try shown(.thread(id: "t"), type)
            await page.until { !self.starts.isEmpty }
            // The page learns from the shown conversation that it takes nothing.
            try await Task.sleep(for: .milliseconds(100))
            objects.add([project])
            await page.until { self.starts.count == 2 }
            XCTAssertEqual(starts, [.existing, .latest], "\(type)")
            XCTAssertEqual(bubble.actions.last { $0 != .refresh }, .drop(project))
            page.close()
        }
    }

    func testAnInboxItemStaysWithTheThreadInFrontAndOpensOneOfItsOwn() async throws {
        let item = SempTarget(kind: .inbox, title: "Call", itemId: "i1")
        let page = try shown(.thread(id: "t"), .item)
        await page.until { !self.starts.isEmpty }
        try await Task.sleep(for: .milliseconds(100))
        objects.add([item])
        await page.until { self.bubble.actions.contains(.drop(item)) }
        XCTAssertEqual(starts, [.existing])

        await page.until { self.bubble.observations > 0 }
        bubble.emit(.openItemThread(inboxItemId: "i1", title: "Call", meta: nil))
        await page.until { self.starts.count == 2 }
        XCTAssertEqual(starts, [.existing, .item])
        page.close()
    }

    func testAnotherPageOfSempInThePanelGoesToTheLatestChat() async throws {
        models.sempStatus = { ScriptedSempStatusScreenModel(state: SempStatusState(phase: .ready)) }
        let page = try shown(.status)
        objects.add([project])
        await page.until { !page.shell.calls.isEmpty }
        XCTAssertEqual(page.shell.calls, [.open(.semp(.latest), .current)])
        XCTAssertEqual(objects.waiting, [project], "The chat takes them")
        page.close()
    }
}
