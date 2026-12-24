import AppKit
import CoreKit
import MacKit
@testable import MacMail
import SwiftUI
import XCTest

/// The mouse and the keys on what lies over the list: its header and the drawer of the folders.
@MainActor
final class MailListBarTests: XCTestCase {

    // MARK: - Properties
    private var opened: [String] = []
    private var window = NSWindow()

    override func tearDown() async throws {
        window.contentView = nil
        window.close()
    }

    // MARK: - Header
    func testAnEmptyPartOfTheHeaderDoesNotReachTheRowUnderItAndTheRowBelowItDoes() async throws {
        try await show(width: 900)
        let list = try XCTUnwrap(scrollView { $0.frame.width > 250 && Self.rows(in: $0).count > 5 })
        let clip = list.contentView
        clip.scroll(to: NSPoint(x: 0, y: 200 - list.contentInsets.top))
        list.reflectScrolledClipView(clip)
        try await Task.sleep(for: .milliseconds(300))

        let frame = list.convert(list.bounds, to: nil)
        // The room above and under the controls of the header, at both ends of the bar.
        let bottom = frame.maxY - list.contentInsets.top
        let points = [30, frame.width / 2, frame.width - 30].map { NSPoint(x: frame.minX + $0, y: bottom + 3) }
        for point in points {
            let isOverARow = Self.rows(in: list).contains { $0.convert($0.bounds, to: nil).contains(point) }
            XCTAssertTrue(isOverARow)
            try await click(point)
        }
        XCTAssertEqual(opened, [])
        try await click(NSPoint(x: frame.midX, y: bottom - 60))
        XCTAssertEqual(opened.count, 1)
    }

    func testTheHeaderIsNeverWiderThanItsColumn() {
        let model = ScriptedMailThreadsScreenModel(state: MailThreadsState(phase: .content))
        let range = MailColumns.listRange
        for language in ["cs", "en"] {
            for width in [range.lowerBound, 300, MailColumns.listDefault, range.upperBound] {
                let header = HeaderInColumn(store: ScreenStore(model))
                    .environment(\.locale, Locale(identifier: language))
                let size = NSHostingController(rootView: header).sizeThatFits(in: NSSize(width: width, height: 400))
                XCTAssertLessThanOrEqual(size.width, width, language)
            }
        }
    }

    // MARK: - Drawer
    func testEscapeAndAClickOutsideCloseTheDrawerOfTheFolders() async throws {
        try await show(width: 700)
        let drawer = { self.scrollView { $0.frame.width == 230 } }
        for closes in [press, clickOutside] {
            XCTAssertNil(drawer())
            // The button for the folders is the first one under the header of the page.
            let height = try XCTUnwrap(window.contentView?.frame.height)
            try await click(NSPoint(x: 24, y: height - MacMetrics.pageHeaderHeight - 22))
            await until { drawer() != nil }
            XCTAssertNotNil(drawer())
            try await closes()
            await until { drawer() == nil }
            XCTAssertNil(drawer())
        }
        XCTAssertEqual(opened, [], "The click that closes the drawer opens nothing under it")
    }

    // MARK: - Helpers
    private func show(width: CGFloat) async throws {
        let models = ScriptedScreenModelFactory()
        let rows = (0..<40).map { MailThreadItem.row("\($0)") }
        models.mailThreads = { _ in
            ScriptedMailThreadsScreenModel(state: MailThreadsState(phase: .content, threads: rows))
        }
        models.mailThread = { [unowned self] id in
            opened.append(id)
            return ScriptedMailThreadScreenModel(state: MailThreadState(phase: .content))
        }
        models.mailFolders = { ScriptedMailFoldersScreenModel(state: MailFoldersState(phase: .content)) }
        models.mailDrafts = { ScriptedMailDraftsScreenModel(state: MailDraftsState(phase: .content)) }
        window = KeyWindow(
            contentRect: NSRect(x: 0, y: 0, width: width, height: 600), styleMask: .titled, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: try XCTUnwrap(MacMailPages.view(for: .mail(), models: models)))
        window.makeKeyAndOrderFront(nil)
        await until { self.scrollView { Self.rows(in: $0).count > 5 } != nil }
    }

    private func scrollView(_ isWanted: (NSScrollView) -> Bool) -> NSScrollView? {
        window.contentView.flatMap { Self.views(NSScrollView.self, in: $0).first(where: isWanted) }
    }

    private static func rows(in view: NSView) -> [MailRowMouseView] { views(MailRowMouseView.self, in: view) }

    private static func views<Kind: NSView>(_ kind: Kind.Type, in view: NSView) -> [Kind] {
        ((view as? Kind).map { [$0] } ?? []) + view.subviews.flatMap { views(kind, in: $0) }
    }

    private func press() async throws {
        NSApp.postEvent(try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber, context: nil, characters: "\u{1B}",
            charactersIgnoringModifiers: "\u{1B}", isARepeat: false, keyCode: 53
        )), atStart: false)
    }

    private func clickOutside() async throws { try await click(NSPoint(x: 500, y: 200)) }

    private func click(_ point: NSPoint) async throws {
        for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            NSApp.postEvent(try XCTUnwrap(NSEvent.mouseEvent(
                with: type, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1
            )), atStart: false)
            try await Task.sleep(for: .milliseconds(60))
        }
        try await Task.sleep(for: .milliseconds(200))
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<300 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}

/// A window that has the keyboard whatever else is on the screen.
private final class KeyWindow: NSWindow {

    override var isKeyWindow: Bool { true }
}

/// The header of the list alone, as wide as it wants to be in the room it is offered.
private struct HeaderInColumn: View {

    let store: MailThreadsStore
    @FocusState private var isSearching: Bool

    var body: some View {
        MailListHeader(store: store, isSearching: $isSearching, narrows: true, toggleFolders: {})
    }
}
