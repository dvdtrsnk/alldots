import AppKit
import SwiftUI
import XCTest

@testable import MacTasks

/// The keyboard moves between a field and its owner, each of which hears of the other a moment later.
@MainActor
final class WritingFieldFocusTests: XCTestCase {

    // MARK: - Properties
    private final class Owner: ObservableObject {

        @Published var focus = true
    }

    private struct Form: View {

        @ObservedObject var owner: Owner

        var body: some View {
            WritingField(text: .constant("Title"), placeholder: "", isFocused: $owner.focus, identifier: "field")
                .frame(width: 200, height: 30)
        }
    }

    private let owner = Owner()
    private lazy var window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 200, height: 60), styleMask: [.titled], backing: .buffered, defer: false
    )

    private func field(in view: NSView?) -> WritingTextView? {
        guard let view else { return nil }
        return view as? WritingTextView ?? view.subviews.lazy.compactMap { self.field(in: $0) }.first
    }

    private func show() async throws -> WritingTextView {
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: Form(owner: owner))
        window.contentView?.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(200))
        return try XCTUnwrap(field(in: window.contentView))
    }

    // MARK: - Tests
    func testAFieldTakesAndLeavesTheKeyboardAsItsOwnerSays() async throws {
        let field = try await show()
        XCTAssertTrue(field.isFocused)
        owner.focus = false
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertFalse(field.isFocused)
        owner.focus = true
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertTrue(field.isFocused)
    }

    func testAFieldThatLostTheKeyboardByItselfDoesNotTakeItBack() {
        var focus = FocusAgreement()
        XCTAssertEqual(focus.order(owner: true, field: false), true)
        // The field had the keyboard and lost it; the owner draws before it hears of that, and once more after.
        XCTAssertNil(focus.order(owner: true, field: false))
        focus.told(false)
        XCTAssertNil(focus.order(owner: false, field: false))
        XCTAssertEqual(focus.order(owner: true, field: false), true)
        XCTAssertEqual(focus.order(owner: false, field: true), false)
    }
}
