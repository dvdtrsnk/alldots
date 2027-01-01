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

    func testRepeatingAfterASelectionTakesAsMuchAgain() {
        check([
            Case("vlx.", "|abcdef", "|ef"),
            Case("vlcX⎋l.", "|abcdef", "X|Xef"),
            Case("Vdj.", "|a\nb\nc\nd", "b\n|d"),
            Case("Vj2>", "|a\nb\nc", "\t\t|a\n\t\tb\nc")
        ])
    }

    func testACountOpensAsManyLines() {
        check([
            Case("3ox⎋", "|a", "a\nx\nx\n|x"),
            Case("2Ox⎋", "|a", "x\n|x\na")
        ])
    }

    func testADollarInAReplacementIsADollar() {
        check([Case(":s/price/$5/⏎", "|price", "|$5")])
    }

    func testTheOneCommandAfterControlOIsForgottenWithIt() {
        check([
            Case("i⌃oiZ⎋0x", "|abc", "|abc"),
            Case("i⌃ov⎋0x", "|abc", "|bc"),
            Case("i⌃o⎋0x", "|abc", "|bc")
        ])
    }

    func testAYankOfLinesKeepsTheColumn() {
        check([
            Case("yy", "ab|cd", "ab|cd"),
            Case("yk", "abcd\nef|gh", "ab|cd\nefgh")
        ])
    }

    func testAnEmptyLastLineGoesWithTheLinesSelectedDownToIt() {
        check([
            Case("Vjd", "x\n|a\n", "|x"),
            Case("dj", "x\n|a\n", "|x"),
            Case("dd", "x\n|a\n", "x\n|")
        ])
    }

    func testChangingDownToAnEmptyLastLineLeavesOneLineToWriteInto() {
        check([
            Case("Vjc", "x\n|a\n", "x\n|"),
            Case("cj", "x\n|a\n", "x\n|"),
            Case("cc", "x\n|a\n", "x\n|\n")
        ])
    }
}
