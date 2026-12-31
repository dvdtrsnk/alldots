import XCTest

@testable import CoreKit

/// The bar of changes over the real Kotlin ViewModel: what it publishes arrives, and what is sent reaches it.
@MainActor
final class SharedSempReviewBridgeTests: XCTestCase {

    func testAMarkedPageArrivesThroughTheStatesAndDoneHidesItAgain() async {
        let factory = isolatedFactory()
        let thread = factory.makeSempThread(start: .new, threadId: nil, inboxItemId: nil, title: nil, meta: nil)
        let review = factory.makeSempReview()
        // Only what `states()` delivers is looked at, so the bridge has to pass every state on.
        let reading = Task { @MainActor () -> String? in
            var marked: String?
            for await state in review.states() {
                if state.phase != .hidden {
                    marked = state.itemId
                    review.send(.done)
                } else if marked != nil {
                    return marked
                }
            }
            return nil
        }
        let timer = Task {
            try? await Task.sleep(for: .seconds(5))
            reading.cancel()
        }

        thread.send(.open(.review(messageId: "m", itemId: "i", databaseKey: "tasks", spaceId: nil)))
        let marked = await reading.value
        timer.cancel()

        XCTAssertEqual(marked, "i", "The marked page and then the hidden bar must arrive")
        XCTAssertEqual(review.state, SempReviewState())
    }
}
