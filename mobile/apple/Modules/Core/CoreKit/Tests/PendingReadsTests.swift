import XCTest

@testable import CoreKit

@MainActor
final class PendingReadsTests: XCTestCase {

    func testTheMessageWaitsUntilEveryPickedFileIsRead() async throws {
        let reads = PendingReads()
        let first = AsyncStream<Void>.makeStream()
        let second = AsyncStream<Void>.makeStream()
        reads.start { for await _ in first.stream {} }
        reads.start { for await _ in second.stream {} }
        XCTAssertTrue(reads.isReading)

        first.continuation.finish()
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertTrue(reads.isReading)

        second.continuation.finish()
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertFalse(reads.isReading)
    }

    func testAFileReadIsReportedToTheBar() async throws {
        let reads = PendingReads()

        reads.startFileRead { true }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertTrue(reads.unreadableBar.isShown)

        reads.closeUnreadableBar()
        XCTAssertFalse(reads.unreadableBar.isShown)
    }

    func testAReadIsCancelledWithTheChatThatAskedForIt() async throws {
        var reads: PendingReads? = PendingReads()
        var wasCancelled: Bool?
        reads?.start {
            try? await Task.sleep(for: .seconds(5))
            wasCancelled = Task.isCancelled
        }
        await Task.yield()

        reads = nil

        for _ in 0..<100 where wasCancelled == nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(wasCancelled, true)
    }
}
