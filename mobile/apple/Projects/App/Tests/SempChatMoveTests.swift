import CoreKit
import XCTest

@testable import Alldots

/// What a move of a shared project does to the chat.
final class SempChatMoveTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testARunOfAProjectWhoseSharingEndedLeavesTheChatOnceItIsOnTop() {
        let presenter = SempChatPresenter()
        presenter.present(.chats)
        presenter.push(.run(runId: "r1", messageId: nil, space: "s1"))
        presenter.push(.approvals)

        presenter.move(MovedItem(itemId: "p1", from: "s1", to: nil, everything: true))
        XCTAssertEqual(presenter.path.count, 2, "The approvals in front belong to no space and must stay")

        presenter.path.removeLast()
        XCTAssertEqual(presenter.root, .chats)
        XCTAssertEqual(presenter.path, [])
    }

    @MainActor
    func testAMoveOfOneItemAndASharingOfAProjectLeaveTheChatAsItIs() {
        let moves = [
            MovedItem(itemId: "t1", from: "s1", to: nil, everything: false),
            MovedItem(itemId: "p1", from: nil, to: "s1", everything: true),
            MovedItem(itemId: "p1", from: "s1", to: "s2", everything: true)
        ]
        for move in moves {
            let presenter = SempChatPresenter()
            presenter.present(.chats)
            presenter.push(.run(runId: "r1", messageId: nil, space: "s1"))

            presenter.move(move)

            XCTAssertEqual(presenter.path, [.run(runId: "r1", messageId: nil, space: "s1")], "\(move)")
        }
    }
}
