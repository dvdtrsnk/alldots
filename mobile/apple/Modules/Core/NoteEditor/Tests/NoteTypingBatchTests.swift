import CoreKit
import XCTest

@testable import NoteEditor

@MainActor
final class NoteTypingBatchTests: XCTestCase {

    private var sent: [[NoteEditorRun]] = []

    private func typed(_ text: String, into batch: NoteTypingBatch) {
        batch.add([NoteEditorRun(text)]) { [unowned self] in sent.append($0) }
    }

    func testFastTypingGoesOnceAsTheLatestTextWhenTypingPauses() async throws {
        let batch = NoteTypingBatch(pause: .milliseconds(50))
        for text in ["[", "[]", "[] ", "[] C", "[] Check N04"] { typed(text, into: batch) }
        XCTAssertEqual(sent, [])
        XCTAssertTrue(batch.isWaiting)

        try await Task.sleep(for: .milliseconds(300))

        XCTAssertEqual(sent, [[NoteEditorRun("[] Check N04")]])
        XCTAssertFalse(batch.isWaiting)
    }

    func testFlushingSendsTheWaitingTextAtOnceAndOnlyOnce() async throws {
        let batch = NoteTypingBatch(pause: .milliseconds(50))
        batch.flush()
        XCTAssertEqual(sent, [])

        typed("Che", into: batch)
        batch.flush()
        XCTAssertEqual(sent, [[NoteEditorRun("Che")]])

        try await Task.sleep(for: .milliseconds(300))
        batch.flush()
        XCTAssertEqual(sent, [[NoteEditorRun("Che")]])
    }
}
