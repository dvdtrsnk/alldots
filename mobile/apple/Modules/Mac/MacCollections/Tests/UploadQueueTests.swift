import CoreKit
@testable import MacCollections
import MacKit
import XCTest

@MainActor
final class UploadQueueTests: XCTestCase {

    // MARK: - Properties
    private var folder = FileManager.default.temporaryDirectory

    // MARK: - Setup
    override func setUp() async throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    override func tearDown() async throws { try FileManager.default.removeItem(at: folder) }

    // MARK: - Order
    func testFilesAreUploadedOneAfterTheOtherAndAnUnreadableOneIsNamed() async throws {
        let model = SavingCollectionModel()
        let queue = UploadQueue()
        queue.add([try file("a.txt"), folder.appendingPathComponent("missing.txt")], to: CollectionStore(model))
        queue.add([try file("b.txt")], to: CollectionStore(model))
        XCTAssertEqual(queue.progress?.total, 3)
        try await wait { model.uploads == ["a.txt"] }
        XCTAssertEqual(queue.progress?.current, 1)
        try await Task.sleep(for: .milliseconds(120))
        XCTAssertEqual(model.uploads, ["a.txt"])
        model.answer()
        try await wait { model.uploads == ["a.txt", "b.txt"] }
        XCTAssertEqual(queue.progress?.current, 3)
        model.answer()
        try await wait { queue.progress == nil }
        XCTAssertEqual(queue.failures.count, 1)
        XCTAssertTrue(queue.failures[0].contains("missing.txt"))
        queue.dismissFailures()
        XCTAssertEqual(queue.failures, [])
    }

    func testAFileWaitsForAnItemThatIsBeingCreated() async throws {
        let model = SavingCollectionModel(isCreating: true)
        let queue = UploadQueue()
        queue.add([try file("a.txt")], to: CollectionStore(model))
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(model.uploads, [])
        model.answer()
        try await wait { model.uploads == ["a.txt"] }
        model.answer()
        try await wait { queue.progress == nil }
        XCTAssertEqual(queue.failures, [])
    }

    // MARK: - Refusals
    func testTheRefusalOfAnItemMadeMeanwhileIsNotTheFiles() async throws {
        let model = SavingCollectionModel(isCreating: true)
        let queue = UploadQueue()
        queue.add([try file("a.txt")], to: CollectionStore(model))
        model.refuseItem()
        try await wait { model.uploads == ["a.txt"] }
        model.answer()
        try await wait { queue.progress == nil }
        XCTAssertEqual(queue.failures, [])
        XCTAssertNotNil(model.state.writeFailure)
    }

    func testARefusedFileIsNamedWithTheReasonAndTheNextOneGoes() async throws {
        let model = SavingCollectionModel()
        let queue = UploadQueue()
        queue.add([try file("a.txt"), try file("b.txt")], to: CollectionStore(model))
        try await wait { model.uploads.count == 1 }
        model.answer(failure: Failed(kind: .unavailable))
        try await wait { model.uploads.count == 2 }
        model.answer()
        try await wait { queue.progress == nil }
        XCTAssertEqual(queue.failures.count, 1)
        XCTAssertTrue(queue.failures[0].contains("a.txt"))
        XCTAssertTrue(queue.failures[0].contains(Optional(FailureKind.unavailable).macMessage))
    }

    // MARK: - Session
    func testTheRestIsNotSentOnceTheSessionEnded() async throws {
        let model = SavingCollectionModel()
        let queue = UploadQueue()
        queue.add([try file("a.txt"), try file("b.txt")], to: CollectionStore(model))
        try await wait { model.uploads == ["a.txt"] }
        MacPageWork.shared.sessionEnded()
        model.answer()
        try await wait { queue.progress == nil }
        XCTAssertEqual(model.uploads, ["a.txt"])
        queue.add([try file("c.txt")], to: CollectionStore(model))
        try await wait { model.uploads == ["a.txt", "c.txt"] }
        model.answer()
        try await wait { queue.progress == nil }
    }

    // MARK: - Files
    func testAFileIsReadWithItsNameItsTypeAndItsBytes() throws {
        XCTAssertEqual(
            try UploadFile.read(try file("a.txt")),
            UploadFile(filename: "a.txt", mimeType: "text/plain", base64: Data("x".utf8).base64EncodedString())
        )
        XCTAssertEqual(UploadFile.mimeType(of: URL(fileURLWithPath: "/a.pdf")), "application/pdf")
        XCTAssertEqual(UploadFile.mimeType(of: URL(fileURLWithPath: "/a")), "application/octet-stream")
    }

    // MARK: - Helpers
    private func file(_ name: String) throws -> URL {
        let url = folder.appendingPathComponent(name)
        try Data("x".utf8).write(to: url)
        return url
    }

    private func wait(
        file: StaticString = #filePath,
        line: UInt = #line,
        until isDone: () -> Bool
    ) async throws {
        for _ in 0..<300 where !isDone() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(isDone(), file: file, line: line)
    }
}

/// A collection that saves one upload at a time, until the test answers it.
@MainActor
private final class SavingCollectionModel: ScreenModel {

    // MARK: - Properties
    private(set) var state: CollectionState
    private(set) var uploads: [String] = []

    // MARK: - Init
    init(isCreating: Bool = false) { state = CollectionState(phase: .content, creating: isCreating) }

    // MARK: - ScreenModel
    func states() -> AsyncStream<CollectionState> { AsyncStream { $0.finish() } }

    func effects() -> AsyncStream<CollectionEffect> { AsyncStream { $0.finish() } }

    func send(_ action: CollectionAction) {
        switch action {
        case .write(.upload(let filename, _, _)):
            guard !state.creating else { return XCTFail("The upload of \(filename) would be dropped") }
            uploads.append(filename)
            state.creating = true
            state.uploadFailure = nil
        default: XCTFail("Unexpected \(action)")
        }
    }

    // MARK: - Test controls
    func refuseItem() {
        state.creating = false
        state.writeFailure = Failed(kind: .rejected)
    }

    func answer(failure: Failed? = nil) {
        state.creating = false
        state.uploadFailure = failure
    }
}
