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

    func testAReadWaitsForTheOnesAskedForBeforeIt() async throws {
        let reads = PendingReads()
        let first = AsyncStream<Void>.makeStream()
        var done: [Int] = []
        reads.start {
            for await _ in first.stream {}
            done.append(1)
        }
        reads.start { done.append(2) }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(done, [])

        first.continuation.finish()
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(done, [1, 2])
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
