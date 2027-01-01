import CoreKit
import XCTest

@testable import MacTasks

/// What a task row shows of the note of its task.
final class TaskRowNoteTests: XCTestCase {

    func testTheRowShowsTheFirstLineOfTheWordsOfTheNoteAndNotItsStoredText() {
        let marked = TaskRow(id: "a", title: "a", notes: "**Buy** milk\n\n- two", notesText: "Buy milk\ntwo")
        let wordless = TaskRow(id: "b", title: "b", notes: "<!-- alldots:block type=text indent=0 -->")
        XCTAssertEqual(TaskRowView.note(of: marked), "Buy milk")
        XCTAssertNil(TaskRowView.note(of: wordless))
        XCTAssertEqual(TaskDraft(row: marked).notes, "**Buy** milk\n\n- two")
    }
}
