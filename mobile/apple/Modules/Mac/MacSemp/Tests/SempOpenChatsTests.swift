import CoreKit
import MacKit
@testable import MacSemp
import XCTest

final class SempOpenChatsTests: XCTestCase {

    func testGoingBackToAChatFindsTheOneThatIsOpen() {
        var open = SempOpenChats(.latest)
        open.describe(0, SempThreadFace(threadId: "a", title: "A"))
        open.show(.thread(id: "b"))
        XCTAssertEqual(open.front.place, .thread(id: "b"))
        open.show(.thread(id: "a", title: "A"))
        XCTAssertEqual(open.front.id, 0, "The latest chat is the thread the list names")
        XCTAssertEqual(open.chats.count, 2)
    }

    func testANewChatIsAnotherOneOnlyOnceTheLastHasAMessage() {
        var open = SempOpenChats(.new)
        open.show(.new)
        XCTAssertEqual(open.chats.count, 1)
        open.describe(0, SempThreadFace(threadId: "a"))
        open.show(.new)
        XCTAssertEqual(open.chats.count, 2)
        XCTAssertNotEqual(open.front.id, 0)
    }

    func testANewChatWhoseFirstMessageIsOnItsWayOrFailedIsNotNewAnyMore() {
        var open = SempOpenChats(.new)
        open.describe(0, SempThreadFace(hasEntries: true, hasUnsent: true))
        open.show(.new)
        XCTAssertNotEqual(open.front.id, 0)
        open.describe(open.front.id, SempThreadFace(hasUnsent: true))
        open.show(.new)
        XCTAssertEqual(open.chats.count, 2, "A new chat with only a draft is still the new one")
    }

    func testTheRevisionCountsWhatIsSettled() {
        func reply(_ phase: SempReplyPhase) -> SempEntry {
            SempEntry(id: "a", role: .assistant, text: nil, replyPhase: phase)
        }
        let sent = SempEntry(id: "u", role: .user, text: "Hi")
        let sending = SempEntry(id: "l", role: .user, text: "Hi", delivery: .sending)
        let failed = SempEntry(id: "l", role: .user, text: "Hi", delivery: .failed)
        XCTAssertEqual(SempThreadFace.revision(of: [sending]), 0)
        XCTAssertEqual(SempThreadFace.revision(of: [failed]), 0)
        XCTAssertEqual(SempThreadFace.revision(of: [sent, reply(.thinking)]), 1)
        XCTAssertEqual(SempThreadFace.revision(of: [sent, reply(.working)]), 1)
        XCTAssertEqual(SempThreadFace.revision(of: [sent, reply(.done)]), 2)
        XCTAssertEqual(SempThreadFace.revision(of: [sent, reply(.failed)]), 2)
    }

    func testOldChatsCloseButNotTheOnesWithSomethingUnsent() {
        var open = SempOpenChats(.thread(id: "0"))
        open.describe(0, SempThreadFace(threadId: "0", hasUnsent: true))
        for number in 1...8 { open.show(.thread(id: String(number))) }
        XCTAssertEqual(open.chats.count, SempOpenChats.limit)
        XCTAssertTrue(open.chats.contains { $0.id == 0 })
        XCTAssertEqual(open.front.place, .thread(id: "8"))
    }

    func testThePlaceOfAChatIsItsThreadAndOfAnItemTheItem() {
        var open = SempOpenChats(.new)
        XCTAssertEqual(open.front.currentPlace, .new)
        open.describe(0, SempThreadFace(threadId: "a", title: "A"))
        XCTAssertEqual(open.front.currentPlace, .thread(id: "a", title: "A"))
        let item = MacSempPlace.item(inboxItemId: "i", title: "Call", meta: nil)
        open.show(item)
        open.describe(open.front.id, SempThreadFace(type: .item, threadId: "t"))
        XCTAssertEqual(open.front.currentPlace, item)
    }
}
