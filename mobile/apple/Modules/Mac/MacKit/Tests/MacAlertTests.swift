import AppKit
@testable import MacKit
import XCTest

@MainActor
final class MacAlertTests: XCTestCase {

    private let alert = MacAlert(title: "Delete?", message: "It goes.", confirm: "Delete", cancel: "Cancel")
    private lazy var window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 500, height: 400), styleMask: [.titled], backing: .buffered, defer: false
    )

    override func setUp() async throws {
        window.isReleasedWhenClosed = false
        window.orderFrontRegardless()
    }

    override func tearDown() async throws { window.close() }

    func testTheButtonAnswers() async throws {
        for (code, isConfirmed) in [(NSApplication.ModalResponse.alertFirstButtonReturn, true),
                                    (.alertSecondButtonReturn, false)] {
            let answer = Task { await alert.present(over: window) }
            let sheet = try await sheet()
            window.endSheet(sheet, returnCode: code)
            let value = await answer.value
            XCTAssertEqual(value, isConfirmed)
        }
    }

    func testASheetWhoseTaskIsCancelledClosesUnconfirmed() async throws {
        let shown = Task { await alert.present(over: window) }
        _ = try await sheet()
        shown.cancel()
        let answer = await shown.value
        XCTAssertFalse(answer)
        XCTAssertNil(window.attachedSheet)
        let early = Task { await alert.present(over: window) }
        early.cancel()
        let none = await early.value
        XCTAssertFalse(none)
        XCTAssertNil(window.attachedSheet)
    }

    private func sheet() async throws -> NSWindow {
        for _ in 0..<300 where window.attachedSheet == nil { try await Task.sleep(for: .milliseconds(10)) }
        return try XCTUnwrap(window.attachedSheet)
    }
}
