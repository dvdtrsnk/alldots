import CoreKit
@testable import MacNotes
import XCTest

/// What pasted text becomes, and what copied blocks give other apps.
final class NoteClipboardTests: XCTestCase {

    private func shape(_ blocks: [NoteEditorBlock]) -> [String] {
        blocks.map { String(repeating: ">", count: $0.indent) + "\($0.type)\($0.done ? "+" : ""): \($0.text)" }
    }

    // MARK: - HTML
    func testAWebPageBecomesBlocksWithItsFormats() {
        let html = """
        <html><head><title>No</title><style>p{color:red}</style></head><body><!--StartFragment-->
        <h1>Big  <b>title</b></h1><p>First &amp; <strong>bold</strong>, <a href="https://a.cz/?a=1&amp;b=2">link</a>
        and <i>slant</i>.</p><ul><li>one<ul><li>deep</li></ul></li><li><p>two</p></li></ul><ol><li>first</li></ol>
        <blockquote><p>said</p></blockquote><pre><code>let a = 1
          b</code></pre><img src="x.png"><script>alert(1)</script><p> </p><!--EndFragment--></body></html>
        """
        let blocks = NoteHTMLReader.read(html)
        XCTAssertEqual(shape(blocks), [
            "heading1: Big title", "text: First & bold, link and slant.", "bullet: one", ">bullet: deep", "bullet: two",
            "number: first", "quote: said", "text: let a = 1\n  b"
        ])
        XCTAssertEqual(blocks[1].runs[3], NoteEditorRun("link", link: "https://a.cz/?a=1&b=2"))
        XCTAssertEqual(blocks[7].runs, [NoteEditorRun("let a = 1\n  b", code: true)])
    }

    func testBoxesAndOddMarkupAreRead() {
        XCTAssertEqual(
            shape(NoteHTMLReader.read(
                "<ul><li><input type=checkbox checked> done</li><li><input type='checkbox'>open</ul>"
            )),
            ["todo+: done", "todo: open"]
        )
        XCTAssertEqual(shape(NoteHTMLReader.read("a<br>b<div>c < d</div>")), ["text: a", "text: b", "text: c < d"])
        let silent = String(repeating: "<!-- x --><!y><?z>", count: 50_000)
        XCTAssertEqual(shape(NoteHTMLReader.read("<p>\(silent)a</p>")), ["text: a"])
        XCTAssertEqual(
            NoteHTMLReader.read("<b style='font-weight:normal'><span style='font-weight:700'>x</span>y</b>")[0].runs,
            [NoteEditorRun("x", bold: true), NoteEditorRun("y")]
        )
        XCTAssertEqual(NoteHTMLReader.read("<a href=\"javascript:x\">t</a>")[0].runs, [NoteEditorRun("t")])
    }

    func testAnEmptyHeadingGivesItsTypeToNothing() {
        XCTAssertEqual(shape(NoteHTMLReader.read("<h1><img src=x></h1><p>Text</p>")), ["text: Text"])
    }

    // MARK: - Copying
    func testAPartOfANoteIsCutFromTheTextItStartsInToTheBlockItEndsIn() {
        let blocks = [
            NoteEditorBlock(id: "a", type: .bullet, indent: 1, runs: [NoteEditorRun("alpha")]),
            NoteEditorBlock(id: "b", type: .todo, indent: 1, done: true, runs: [NoteEditorRun("beta")]),
            NoteEditorBlock(id: "c", type: .text, indent: 1, runs: [NoteEditorRun("gamma")])
        ]
        let cut = { (from: NoteEditorCaret, end: NoteEditorCaret) in
            self.shape(NoteFragment.cut(blocks, from: from, to: end))
        }
        let caret = { NoteEditorCaret(blockId: $0, offset: $1) }
        XCTAssertEqual(cut(caret("a", 2), caret("b", 2)), ["text: pha", "todo+: be"])
        XCTAssertEqual(cut(caret("a", 0), caret("c", 0)), ["bullet: alpha", "todo+: beta"])
        XCTAssertEqual(cut(caret("a", 1), caret("a", 3)), ["text: lp"])
    }

    func testCopiedBlocksComeBackTheSameThroughEveryForm() throws {
        let blocks = [
            NoteEditorBlock(id: "", type: .heading2, runs: [NoteEditorRun("Head")], toggle: false),
            NoteEditorBlock(
                id: "", type: .bullet, runs: [NoteEditorRun("one "), NoteEditorRun("b", bold: true, color: .red)]
            ),
            NoteEditorBlock(id: "", type: .bullet, indent: 1, runs: [NoteEditorRun("deep")]),
            NoteEditorBlock(id: "", type: .number, runs: [NoteEditorRun("1st")]),
            NoteEditorBlock(id: "", type: .number, runs: [NoteEditorRun("2nd", link: "https://a.cz")]),
            NoteEditorBlock(id: "", type: .todo, done: true, runs: [NoteEditorRun("do")])
        ]
        XCTAssertEqual(NoteFragment.text(blocks), "Head\n- one b\n    - deep\n1. 1st\n2. 2nd\n[x] do")
        XCTAssertEqual(shape(NoteHTMLReader.read(NoteFragment.html(blocks))), shape(blocks))
        let clip = try JSONEncoder().encode(NoteClip(noteId: "n", blocks: blocks))
        XCTAssertEqual(try JSONDecoder().decode(NoteClip.self, from: clip).blocks(for: "n", maxIndent: 5), blocks)
    }

    func testASubpageCopiedToAnotherNoteIsItsTitle() {
        let page = NoteEditorBlock(id: "", type: .page, runs: [NoteEditorRun("Sub")], pageId: "p")
        let clip = NoteClip(noteId: "n", blocks: [page])
        XCTAssertEqual(clip.blocks(for: "n", maxIndent: 5), [page])
        XCTAssertEqual(
            clip.blocks(for: "m", maxIndent: 5), [NoteEditorBlock(id: "", type: .text, runs: [NoteEditorRun("Sub")])]
        )
    }

    func testAnIndentNoNoteHasIsBroughtIntoTheLevelsThereAre() {
        let blocks = [Int.max, 3, Int.min].map { NoteEditorBlock(id: "", type: .text, indent: $0) }
        XCTAssertEqual(NoteClip(noteId: "n", blocks: blocks).blocks(for: "n", maxIndent: 5).map(\.indent), [5, 3, 0])
    }
}
