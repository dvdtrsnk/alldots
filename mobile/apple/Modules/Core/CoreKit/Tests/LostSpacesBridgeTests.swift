import SharedSDK
import XCTest

@testable import CoreKit

@MainActor
final class LostSpacesBridgeTests: XCTestCase {

    func testBothStreamsOfTheSharedFactoryStayOpenAndEndWhenTheirTaskIsCancelled() async throws {
        let lost = try XCTUnwrap(isolatedFactory().makeLostSpaces() as? SharedLostSpaces)

        // Nothing is lost or moved without a session.
        var idsEnded = false
        var movedEnded = false
        var goneEnded = false
        let ids = Task { @MainActor in
            var received: [String] = []
            for await id in lost.ids() { received.append(id) }
            idsEnded = true
            return received
        }
        let moved = Task { @MainActor in
            var received: [MovedItem] = []
            for await item in lost.moved() { received.append(item) }
            movedEnded = true
            return received
        }
        let gone = Task { @MainActor in
            var received: [SpaceItem] = []
            for await item in lost.goneItems() { received.append(item) }
            goneEnded = true
            return received
        }
        lost.keepsNames(of: [SpaceItem(spaceId: "s1", itemId: "i1")])
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertFalse(idsEnded)
        XCTAssertFalse(movedEnded)
        XCTAssertFalse(goneEnded)
        ids.cancel()
        moved.cancel()
        gone.cancel()
        let receivedGone = await gone.value
        XCTAssertEqual(receivedGone, [])
        let receivedIds = await ids.value
        let receivedMoves = await moved.value

        XCTAssertEqual(receivedIds, [])
        XCTAssertEqual(receivedMoves, [])
    }

    func testAMoveFromThePersonsOwnToAProjectAndBackIsMapped() {
        let shared = SharedSDK.MovedItemEvent(itemId: "i1", from: nil, to: "s1", everything: false)
        let returned = SharedSDK.MovedItemEvent(itemId: "p1", from: "s1", to: nil, everything: true)

        XCTAssertEqual(
            SharedLostSpaces.value(shared),
            MovedItem(itemId: "i1", from: nil, to: "s1", everything: false)
        )
        XCTAssertEqual(
            SharedLostSpaces.value(returned),
            MovedItem(itemId: "p1", from: "s1", to: nil, everything: true)
        )
    }

    func testAGoneItemIsMapped() {
        XCTAssertEqual(
            SharedLostSpaces.value(SharedSDK.SpaceItemRef(spaceId: "s1", itemId: "i1")),
            SpaceItem(spaceId: "s1", itemId: "i1")
        )
    }

    func testTheNameOfALostProjectIsTheOneTheModelKnowsElseNone() throws {
        let shared = try XCTUnwrap(isolatedFactory().makeLostSpaces() as? SharedLostSpaces)
        let scripted = ScriptedLostSpaces()
        scripted.projectNames = ["s1": "Home"]

        // Nothing is lost without a session.
        XCTAssertNil(shared.projectName(of: "s1"))
        XCTAssertEqual(scripted.projectName(of: "s1"), "Home")
        XCTAssertNil(scripted.projectName(of: "s2"))
    }

    func testAScriptedMoveReachesEveryObserverAndAFinishEndsBothKindsOfStream() async {
        let lost = ScriptedLostSpaces()
        let item = MovedItem(itemId: "i1", from: "s1", to: nil, everything: false)
        let ids = lost.ids()
        let moved = lost.moved()

        lost.send("s1")
        lost.send(item)
        lost.finish()

        var receivedIds: [String] = []
        for await id in ids { receivedIds.append(id) }
        var receivedMoves: [MovedItem] = []
        for await move in moved { receivedMoves.append(move) }
        XCTAssertEqual(receivedIds, ["s1"])
        XCTAssertEqual(receivedMoves, [item])
    }
}
