@testable import MacKit
import XCTest

// MARK: - Found on the running app
extension MacVimEngineTests {

    func testCursorAfterUndoAndVisualPaste() {
        check([
            Case("wdwu", "|one two", "one |two"),
            Case("jddu", "|a\nbb\nc", "a\n|bb\nc"),
            Case("ywwviwp", "|aa bb", "aa aa| ")
        ])
    }

    func testOneCommandFromInsertMode() {
        check([
            Case("A⌃o0Z⎋", "|one two", "|Zone two"),
            Case("A⌃oxZ⎋", "|abc", "ab|Z"),
            Case("i⌃o$Z⎋", "|abc", "abc|Z")
        ])
    }
}
