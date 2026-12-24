import AppKit
import CoreKit
@testable import MacInbox
import MacKit
@testable import MacNotes
import SwiftUI
import XCTest

/// What the Inbox does while the editor of page content hands its text over, and when its state goes away.
@MainActor
final class InboxSettlingTests: XCTestCase {

    // MARK: - Properties
    private let cards = ["a", "b", "c"].map { InboxSamples.task($0) }
    private lazy var inbox = ScriptedInboxScreenModel(state: .content(InboxContent(cards: cards, canUndo: true)))
    private var observing: Task<Void, Never>?

    // MARK: - Set up
    override func tearDown() async throws { observing?.cancel() }

    private func makeDesk() async throws -> InboxDesk {
        let models = ScriptedScreenModelFactory()
        models.inbox = { [inbox] in inbox }
        let desk = InboxDesk(models: models, work: InboxWork())
        observing = Task { await desk.inbox.observe() }
        try await eventually { self.inbox.observations == 1 && desk.selection == .card("a") }
        return desk
    }

    // MARK: - Order
    func testWhatIsAskedForWhileThePageContentIsHandedOverHappensInOrder() async throws {
        let desk = try await makeDesk()
        let rows = cards.map { InboxRowID.card($0.id) }
        desk.note.isEditing = true
        desk.move(1, in: rows)
        desk.note.isEditing = false
        desk.move(1, in: rows)
        desk.decide(approve: true)
        XCTAssertEqual(desk.selection, .card("a"))
        XCTAssertTrue(desk.hasUnsaved, "Something waits for the page content")
        XCTAssertEqual(inbox.actions, [.show(cardId: "a")])

        desk.write(note: "Page", in: InboxField(key: "page", type: .area), of: "a")
        try await eventually { !desk.hasUnsaved }
        XCTAssertEqual(desk.selection, .card("c"))
        XCTAssertEqual(inbox.actions, [
            .show(cardId: "a"), .setText(cardId: "a", key: "page", text: "Page"), .show(cardId: "b"),
            .show(cardId: "c"), .dismissResult, .decide(cardId: "c", approve: true)
        ])
    }

    func testTheRowSelectedLastWinsAlsoWhenItIsTheOneStillShown() async throws {
        let desk = try await makeDesk()
        desk.note.isEditing = true
        desk.select(.card("b"))
        desk.note.isEditing = false
        desk.select(.card("a"))
        try await eventually { !desk.hasUnsaved }
        XCTAssertEqual(desk.selection, .card("a"))
        XCTAssertEqual(inbox.actions, [.show(cardId: "a"), .show(cardId: "b"), .show(cardId: "a")])
    }

    // MARK: - State
    func testADecisionAndAnUndoEndWithTheContent() async throws {
        let desk = try await makeDesk()
        desk.decide(approve: true)
        XCTAssertNotNil(desk.deciding)
        inbox.publish(.failure(.unavailable))
        try await eventually { desk.content == nil }
        XCTAssertNil(desk.deciding)
        inbox.publish(.content(InboxContent(cards: cards, canUndo: true)))
        try await eventually { desk.content != nil }
        XCTAssertNil(desk.outcome)

        desk.undo()
        XCTAssertTrue(desk.isUndoing)
        inbox.publish(.loading)
        try await eventually { desk.content == nil }
        XCTAssertFalse(desk.isUndoing)
    }

    // MARK: - Windows
    func testOnlyTheWindowOfThePageGivesTheKeyboardUp() async throws {
        let desk = try await makeDesk()
        let own = makeWindow()
        let other = makeWindow()
        defer { [own, other].forEach { $0.close() } }
        let page = NSHostingView(rootView: InboxKeyboardKeeper(keyboard: desk.keyboard) { _ in })
        page.frame = NSRect(x: 0, y: 0, width: 100, height: 100)
        own.contentView?.addSubview(page)
        page.layoutSubtreeIfNeeded()
        let texts = [own, other].map { window in
            let text = NSTextView(frame: NSRect(x: 0, y: 0, width: 50, height: 20))
            window.contentView?.addSubview(text)
            window.makeFirstResponder(text)
            return text
        }
        desk.settle {}
        XCTAssertFalse(own.firstResponder === texts[0])
        XCTAssertTrue(other.firstResponder === texts[1])
    }

    func testAPopoverOfAnotherWindowLeavesTheKeyboardWhereItIs() async throws {
        let own = makeWindow()
        let other = makeWindow()
        defer { [own, other].forEach { $0.close() } }
        let keeper = InboxKeyboardKeeperView(frame: NSRect(x: 0, y: 0, width: 200, height: 100))
        own.contentView?.addSubview(keeper)
        [own, other].forEach { $0.orderFrontRegardless() }
        // The watch that begins with the page.
        try await Task.sleep(for: .seconds(1))
        let text = NSTextView(frame: NSRect(x: 0, y: 0, width: 50, height: 20))
        own.contentView?.addSubview(text)
        for (window, isGivenUp) in [(other, false), (own, true)] {
            own.makeFirstResponder(text)
            let popover = NSPopover()
            popover.animates = false
            let content = NSViewController()
            content.view = NSView(frame: NSRect(x: 0, y: 0, width: 40, height: 40))
            popover.contentViewController = content
            let anchor = try XCTUnwrap(window.contentView)
            popover.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .maxY)
            try await eventually { popover.isShown }
            popover.close()
            try await Task.sleep(for: .milliseconds(300))
            XCTAssertEqual(own.firstResponder !== text, isGivenUp)
        }
    }

    private func makeWindow() -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 200, height: 100), styleMask: [.titled], backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        return window
    }
}
