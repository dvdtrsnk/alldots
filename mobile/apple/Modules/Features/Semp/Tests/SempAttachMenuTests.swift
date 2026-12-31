import CoreKit
@testable import SempFeature
import XCTest

@MainActor
final class SempAttachMenuTests: XCTestCase {

    func testAReadOfPickedFilesIsCancelledWithTheChatThatAsked() async throws {
        let file = URL.temporaryDirectory.appending(path: "\(UUID().uuidString).txt")
        try Data("hello".utf8).write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        var reads: PendingReads? = PendingReads()
        weak var held = reads
        var picked = 0
        SempAttachMenu(onPick: { _ in picked += 1 }, onUnreadable: {}, reads: try XCTUnwrap(reads))
            .pickFiles(.success([file]))

        reads = nil

        XCTAssertNil(held)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(picked, 0)
    }
}
