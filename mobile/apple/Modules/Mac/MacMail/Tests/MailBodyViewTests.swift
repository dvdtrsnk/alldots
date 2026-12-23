import AppKit
@testable import MacMail
import WebKit
import XCTest

/// Drives the real web view of a message: what it lets through and how it lays the message out.
@MainActor
final class MailBodyViewTests: XCTestCase {

    // MARK: - Properties
    private let coordinator = MailWebViewCoordinator()
    private var window: NSWindow?

    override func tearDown() { window = nil }

    private func load(_ html: String, width: CGFloat = 400) async throws -> (MailWebView, CGFloat) {
        let view = MailWebView.make(observer: coordinator)
        view.frame = NSRect(x: 0, y: 0, width: width, height: 100)
        view.appearance = NSAppearance(named: .darkAqua)
        view.navigationDelegate = coordinator
        let window = NSWindow(contentRect: view.frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = view
        self.window = window
        let laidOut = expectation(description: "The message told its height")
        laidOut.assertForOverFulfill = false
        var height: CGFloat = 0
        coordinator.onHeight = {
            height = $0
            laidOut.fulfill()
        }
        view.loadHTMLString(MailBodyDocument(content: .html(html)).page, baseURL: nil)
        await fulfillment(of: [laidOut], timeout: 20)
        return (view, height)
    }

    // MARK: - Tests
    func testAMessageTellsItsHeightAndItsOwnScriptsDoNotRun() async throws {
        let (view, height) = try await load("""
        <p id="p">A</p><script>document.title = "ran"</script><img src="data:x" onerror="document.title = 'ran'">\
        \(String(repeating: "<p>Line</p>", count: 20))
        """)
        XCTAssertGreaterThan(height, 400)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(view.title, "")
    }

    func testTextTheAppearanceWouldHideTakesTheColourOfThePage() async throws {
        let (view, _) = try await load("""
        <p id="dark" style="color:#111111">A</p><p id="red" style="color:#ff5555">B</p><p id="plain">C</p>
        """)
        let color = { (id: String) in
            try await view.evaluateJavaScript("getComputedStyle(document.getElementById('\(id)')).color") as? String
        }
        let plain = try await color("plain")
        let dark = try await color("dark")
        let red = try await color("red")
        XCTAssertEqual(dark, plain)
        XCTAssertEqual(red, "rgb(255, 85, 85)")
    }

    func testAWideMessageIsMadeSmallerAndAVeryWideOneScrollsSideways() async throws {
        let (fitting, _) = try await load("<div>A</div>")
        XCTAssertFalse(fitting.scrollsSideways)
        let (wide, _) = try await load("<pre>\(String(repeating: "x", count: 10))</pre><table><thead><tr>"
            + String(repeating: "<th>Heading</th>", count: 30) + "</tr></thead></table>")
        XCTAssertTrue(wide.scrollsSideways)
    }

    func testALinkTellsWhereItLeadsWhateverItsSenderSays() async throws {
        let (view, _) = try await load(
            "<a id=\"l\" href=\"https://x.cz/\" title=\"https://bank.cz\"><b id=\"b\" title=\"bank\">A</b></a>"
        )
        let title = try await view.evaluateJavaScript("document.getElementById('l').title") as? String
        let inner = try await view.evaluateJavaScript("document.getElementById('b').title") as? String
        XCTAssertEqual(title, "https://x.cz/")
        XCTAssertEqual(inner, "")
        XCTAssertFalse(view.allowsLinkPreview, "The preview would load the page")
    }

    func testOnlyTheDocumentItselfIsLoadedAndLinksGoToTheApp() async throws {
        let (view, _) = try await load("<a id=\"l\" href=\"https://x.cz/\">A</a>")
        var opened: [URL] = []
        let clicked = expectation(description: "The link was handed over")
        coordinator.openLink = {
            opened.append($0)
            clicked.fulfill()
        }
        _ = try? await view.evaluateJavaScript("document.getElementById('l').click(); true")
        await fulfillment(of: [clicked], timeout: 10)
        XCTAssertEqual(opened.map(\.absoluteString), ["https://x.cz/"])
        XCTAssertEqual(view.url?.absoluteString, "about:blank")
        _ = try? await view.evaluateJavaScript("location.href = 'https://x.cz/away'; true")
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(view.url?.absoluteString, "about:blank")
        XCTAssertEqual(opened.count, 1)
    }
}
