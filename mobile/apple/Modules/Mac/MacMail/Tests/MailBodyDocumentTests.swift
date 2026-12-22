@testable import MacMail
import XCTest

final class MailBodyDocumentTests: XCTestCase {

    // MARK: - Policy
    func testThePageAllowsImagesOfOtherServersOnlyWhenAskedFor() {
        var document = MailBodyDocument(content: .html("<p>Hi</p>"))
        XCTAssertTrue(document.page.contains("default-src 'none'"))
        XCTAssertTrue(document.page.contains("img-src data:;"))
        document.showsRemoteImages = true
        XCTAssertTrue(document.page.contains("img-src data: https:;"))
    }

    // MARK: - HTML
    private func folded(_ html: String) -> String {
        MailBodyDocument.foldingQuotes(html).replacing(/<summary[^>]*>.*?<\/summary>/, with: "<s>")
    }

    func testEveryOutermostQuoteIsFoldedAsAWhole() {
        XCTAssertEqual(
            folded("<p>A</p><blockquote>B<blockquote type=\"cite\">C</blockquote></blockquote><p>D</p>"),
            "<p>A</p><details><s><blockquote>B<blockquote type=\"cite\">C</blockquote></blockquote></details><p>D</p>"
        )
    }

    func testAMessageWithNothingBesideItsQuoteOrWithBrokenTagsStaysAsItIs() {
        for html in [
            "<p>A</p>", "<blockquote>A</blockquote>", "<p>&nbsp;</p><blockquote>A</blockquote><br />",
            "<p>A</p><blockquote>B", "<p>A</p></blockquote>"
        ] {
            XCTAssertEqual(MailBodyDocument.foldingQuotes(html), html)
        }
        XCTAssertTrue(folded("<img src=\"data:a\" /><blockquote>A</blockquote>").contains("<details>"))
    }

    // MARK: - Text
    private func text(_ text: String) -> String {
        MailBodyDocument.html(ofText: text).replacing(/<summary[^>]*>.*?<\/summary>/, with: "<s>")
            .replacing("<div class=\"text\">", with: "[").replacing("</div>", with: "]")
    }

    func testPlainTextIsEscapedAndItsLinksOpen() {
        XCTAssertEqual(text("1 < 2 & <b>\n\nx"), "[1 &lt; 2 &amp; &lt;b&gt;\n\nx]")
        XCTAssertEqual(
            text("Viz https://x.cz/a?b=1&c=2."),
            "[Viz <a href=\"https://x.cz/a?b=1&amp;c=2\">https://x.cz/a?b=1&amp;c=2</a>.]"
        )
        XCTAssertEqual(text("petr@novak.cz"), "[<a href=\"mailto:petr@novak.cz\">petr@novak.cz</a>]")
    }

    func testTheQuotedEndOfATextIsFoldedWithTheLineThatIntroducesIt() {
        XCTAssertEqual(
            text("Ahoj\n\nPetr napsal:\n> A\n> B\n"),
            "[Ahoj]<details><s>[Petr napsal:\n&gt; A\n&gt; B]</details>"
        )
        XCTAssertEqual(text("Ahoj\n\n> A"), "[Ahoj]<details><s>[&gt; A]</details>")
        XCTAssertEqual(text("> A\nOdpověď pod citací"), "[&gt; A\nOdpověď pod citací]")
        XCTAssertEqual(text("> A\n> B"), "[&gt; A\n&gt; B]")
        XCTAssertEqual(text(""), "[]")
    }

    // MARK: - Links
    func testOnlyWebAndMailLinksOpen() throws {
        for (link, opens) in [
            "https://x.cz": true, "HTTP://x.cz": true, "mailto:a@x.cz": true, "file:///etc/passwd": false,
            "javascript:alert(1)": false, "alldots://oauth": false
        ] {
            XCTAssertEqual(MailLink.opens(try XCTUnwrap(URL(string: link))), opens, link)
        }
        let link = "mailto:a@x.cz,b@x.cz?Subject=Odhl%C3%A1sit%20odb%C4%9Br&cc=c@x.cz&bcc=d@x.cz"
            + "&body=Ahoj%0D%0AEva&attach=/etc/passwd"
        XCTAssertEqual(MailLink.letter(try XCTUnwrap(URL(string: link))), MailLetter(
            recipients: ["a@x.cz", "b@x.cz"], copies: ["c@x.cz"], subject: "Odhlásit odběr", body: "Ahoj\nEva"
        ))
        XCTAssertEqual(MailLink.letter(try XCTUnwrap(URL(string: "mailto:"))), MailLetter())
        XCTAssertNil(MailLink.letter(try XCTUnwrap(URL(string: "https://x.cz"))))
    }
}
