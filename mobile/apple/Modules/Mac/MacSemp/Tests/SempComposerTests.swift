import AppKit
@testable import MacSemp
import SwiftUI
import XCTest

final class SempComposerTests: XCTestCase {

    func testUpWalksBackThroughTheSentMessagesAndDownReturnsToTheDraft() {
        var recall = SempRecall()
        let sent = ["first", "second"]
        XCTAssertEqual(recall.previous(in: sent, writing: "draft"), "second")
        XCTAssertEqual(recall.previous(in: sent, writing: "second"), "first")
        XCTAssertNil(recall.previous(in: sent, writing: "first"), "There is nothing before the first message")
        XCTAssertEqual(recall.next(in: sent), "second")
        XCTAssertEqual(recall.next(in: sent), "draft")
        XCTAssertNil(recall.next(in: sent))
        XCTAssertFalse(recall.isActive)
    }

    func testLeavingBringsTheDraftBackAndSettlingKeepsTheMessage() {
        var recall = SempRecall()
        XCTAssertNil(recall.leave())
        _ = recall.previous(in: ["sent"], writing: "draft")
        XCTAssertEqual(recall.leave(), "draft")
        _ = recall.previous(in: ["sent"], writing: "draft")
        recall.settle()
        XCTAssertNil(recall.leave())
    }

    /// A conversation that goes behind another lets go of the keyboard, unless another field has it.
    @MainActor
    func testAFieldBehindAnotherPageLetsGoOfTheKeyboardOnlyWhenItHasIt() async throws {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 400, height: 200), styleMask: .titled, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        func field(isActive: Bool) -> SempField {
            SempField(text: .constant(""), placeholder: "", identifier: "field", isActive: isActive)
        }
        let host = NSHostingView(rootView: field(isActive: true))
        let other = NSTextView(frame: NSRect(x: 0, y: 0, width: 50, height: 20))
        let content = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 200))
        host.frame = NSRect(x: 0, y: 50, width: 400, height: 100)
        content.addSubview(host)
        content.addSubview(other)
        window.contentView = content
        window.orderFrontRegardless()
        host.layoutSubtreeIfNeeded()
        let text = try XCTUnwrap(host.textField)

        window.makeFirstResponder(text)
        host.rootView = field(isActive: false)
        for _ in 0..<200 where window.firstResponder === text { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(window.firstResponder === text)

        host.rootView = field(isActive: true)
        host.layoutSubtreeIfNeeded()
        window.makeFirstResponder(other)
        host.rootView = field(isActive: false)
        host.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(window.firstResponder === other)
        window.contentView = nil
        window.close()
    }

    /// Glass gives the AppKit views on it a vibrant appearance.
    func testTheTextHasItsFullStrengthOnGlass() throws {
        for name in [NSAppearance.Name.aqua, .vibrantLight, .darkAqua, .vibrantDark] {
            let appearance = try XCTUnwrap(NSAppearance(named: name))
            var strength: CGFloat = 0
            appearance.performAsCurrentDrawingAppearance {
                strength = SempStyle.text.usingColorSpace(.sRGB)?.alphaComponent ?? 0
            }
            XCTAssertGreaterThan(strength, 0.8, name.rawValue)
        }
    }

    func testNothingIsRecalledWithoutSentMessages() {
        var recall = SempRecall()
        XCTAssertNil(recall.previous(in: [], writing: ""))
        XCTAssertFalse(recall.isActive)
    }
}

// MARK: - Views
private extension NSView {

    var textField: SempFieldTextView? {
        self as? SempFieldTextView ?? subviews.lazy.compactMap(\.textField).first
    }
}
