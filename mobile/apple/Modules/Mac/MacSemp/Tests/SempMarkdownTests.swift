import CoreKit
@testable import MacSemp
import XCTest

final class SempMarkdownTests: XCTestCase {

    // MARK: - Blocks
    func testEachKindOfBlockIsRead() {
        let cases: [(String, [SempMarkdown])] = [
            ("One\ntwo\n\nthree", [.paragraph("One\ntwo"), .paragraph("three")]),
            ("## Plan ##\nText", [.heading(level: 2, "Plan"), .paragraph("Text")]),
            ("- a\n* b\n1. c\n12) d", [
                .item(.bullet, level: 0, "a"), .item(.bullet, level: 0, "b"),
                .item(.number(1), level: 0, "c"), .item(.number(12), level: 0, "d")
            ]),
            ("- [ ] a\n- [x] b", [
                .item(.toDo(isDone: false), level: 0, "a"), .item(.toDo(isDone: true), level: 0, "b")
            ]),
            ("> a\n> - b", [.quote([.paragraph("a"), .item(.bullet, level: 0, "b")])]),
            ("a\n\n---\nb", [.paragraph("a"), .rule, .paragraph("b")]),
            ("```swift\nlet a = 1\n\n- b\n```\nend", [.code("let a = 1\n\n- b"), .paragraph("end")]),
            ("```\nunfinished", [.code("unfinished")])
        ]
        for (text, blocks) in cases { XCTAssertEqual(SempMarkdown.parse(text), blocks, text) }
    }

    func testListsNestByTheirIndentationAndKeepTheirContinuedLines() {
        XCTAssertEqual(SempMarkdown.parse("1. a\n   more\n   - b\n     - c\n2. d"), [
            .item(.number(1), level: 0, "a\nmore"),
            .item(.bullet, level: 1, "b"),
            .item(.bullet, level: 2, "c"),
            .item(.number(2), level: 0, "d")
        ])
    }

    func testATableHasACellForEveryColumnAndItsAlignments() {
        XCTAssertEqual(SempMarkdown.parse("| a | b | c |\n|---|:-:|--:|\n| 1 | `x|y` |\n| 2 | p\\|q | 3 |\nafter"), [
            .table(
                header: ["a", "b", "c"], rows: [["1", "`x|y`", ""], ["2", "p|q", "3"]],
                alignments: [.leading, .center, .trailing]
            ),
            .paragraph("after")
        ])
    }

    func testABarInAParagraphIsNoTable() {
        XCTAssertEqual(SempMarkdown.parse("a | b\nc"), [.paragraph("a | b\nc")])
    }

    // MARK: - Text
    @MainActor
    func testTheWrittenTextHasNoSyntaxAndKeepsItsLinks() {
        let text = SempMarkdownText(size: 14).render("**Bold** [Alma](alldots://items/a1)\n\n- `code`")
        XCTAssertEqual(text.string, "Bold Alma\n\u{2022}\tcode")
        let link = text.attribute(.link, at: 5, effectiveRange: nil) as? URL
        XCTAssertEqual(link.flatMap(ItemLink.itemId), "a1")
    }

    func testOnlyAnAddressOfAnItemIsALinkIntoTheApp() throws {
        for address in [
            "https://web.dev/items/a1", "alldots://page/a1", "alldots://items", "alldots://items/a1/b",
            "alldots://items/x%3Fa=b"
        ] {
            XCTAssertNil(ItemLink.itemId(of: try XCTUnwrap(URL(string: address))), address)
        }
    }

    @MainActor
    func testAMentionOfASentMessageIsALinkWhereItStandsAndOnePastTheTextStaysText() {
        let text = SempMarkdownText.plain("👍 @Plan", size: 14, mentions: [
            SempEntryMention(start: 3, length: 5, itemId: "a1", databaseKey: "tasks"),
            SempEntryMention(start: 6, length: 5, itemId: "b2", databaseKey: "tasks")
        ])
        var links: [(NSRange, URL)] = []
        text.enumerateAttribute(.link, in: NSRange(location: 0, length: text.length)) { value, range, _ in
            if let url = value as? URL { links.append((range, url)) }
        }

        XCTAssertEqual(links.map(\.0), [NSRange(location: 3, length: 5)])
        XCTAssertEqual(links.map(\.1), [URL(string: "alldots://items/a1")])
    }

    func testAPreviewIsOnePlainLine() {
        let markdown = "## Plan\n\n- **a** [b](https://c.cz)\n\n| x | y |\n|---|---|\n| 1 | 2 |"
        XCTAssertEqual(SempPlainText.line(of: markdown), "Plan a b x · y")
    }
}
