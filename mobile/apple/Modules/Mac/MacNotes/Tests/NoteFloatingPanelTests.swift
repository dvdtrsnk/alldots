import AppKit
import CoreKit
import MacKit
@testable import MacNotes
import SwiftUI
import XCTest

/// Where the format bar and the slash menu stand, and how a note scrolls, on a page whose bars lie over the text.
@MainActor
final class NoteFloatingPanelTests: XCTestCase {

    // MARK: - Place
    func testAPanelStandsOnItsSideOrTheOtherOneAndNeverOutsideTheRoom() {
        let room = NSRect(x: 0, y: 100, width: 800, height: 600)
        let size = NSSize(width: 300, height: 40)
        let cases = [
            Place("above", anchor: NSRect(x: 200, y: 400, width: 1, height: 20), above: true, at: (200, 426)),
            Place("the first line", anchor: NSRect(x: 200, y: 660, width: 1, height: 20), above: true, at: (200, 614)),
            Place("the whole room", anchor: NSRect(x: 200, y: 100, width: 1, height: 600), above: true, at: (200, 660)),
            Place("below", anchor: NSRect(x: 200, y: 400, width: 1, height: 20), above: false, at: (200, 354)),
            Place("the last line", anchor: NSRect(x: 200, y: 110, width: 1, height: 20), above: false, at: (200, 136)),
            Place("leading edge", anchor: NSRect(x: 0, y: 400, width: 1, height: 20), above: true, at: (8, 426)),
            Place("trailing edge", anchor: NSRect(x: 790, y: 400, width: 1, height: 20), above: true, at: (492, 426))
        ]
        for place in cases {
            let frame = NoteFloatingPanel.frame(
                of: size, beside: place.anchor, in: room, prefersAbove: place.prefersAbove
            )
            XCTAssertEqual(frame, NSRect(origin: place.origin, size: size), place.name)
        }
    }

    // MARK: - Bars
    func testTheTextUnderABarIsNotReadableAndAPointerOverABarScrolls() async throws {
        let note = try await ScrolledNote()
        defer { note.close() }
        note.scroll(to: 200)
        XCTAssertEqual(note.view.clearRect.minY - note.view.visibleRect.minY, ScrolledNote.bar, accuracy: 0.5)
        XCTAssertEqual(note.view.visibleRect.maxY - note.view.clearRect.maxY, ScrolledNote.bar, accuracy: 0.5)
        let cases: [(name: String, fromTop: CGFloat, moves: ComparisonResult)] = [
            ("over the text", 200, .orderedSame),
            ("over the upper bar", ScrolledNote.bar / 2, .orderedAscending),
            ("over the lower bar", ScrolledNote.size.height - ScrolledNote.bar / 2, .orderedDescending)
        ]
        for (name, fromTop, moves) in cases {
            note.scroll(to: 200)
            let before = note.offset
            let hasScrolled = note.view.autoscroll(with: try note.drag(fromTop: fromTop))
            XCTAssertEqual(hasScrolled, moves != .orderedSame, name)
            XCTAssertEqual(NSNumber(value: note.offset).compare(NSNumber(value: before)), moves, name)
        }
    }
}

/// Where a panel is to stand beside `anchor`.
private struct Place {

    let name: String
    let anchor: NSRect
    let prefersAbove: Bool
    let origin: NSPoint

    init(_ name: String, anchor: NSRect, above prefersAbove: Bool, at origin: (CGFloat, CGFloat)) {
        self.name = name
        self.anchor = anchor
        self.prefersAbove = prefersAbove
        self.origin = NSPoint(x: origin.0, y: origin.1)
    }
}

/// A long note in a page with a bar over each end of it.
@MainActor
private final class ScrolledNote {

    // MARK: - Properties
    static let size = CGSize(width: 600, height: 400)
    static let bar: CGFloat = 40
    let view: NoteTextView
    private let window: NSWindow
    private let scrollView: NSScrollView

    var offset: Double { scrollView.contentView.bounds.minY }

    // MARK: - Init
    init() async throws {
        let text = (1...80).map { "Line \($0)" }.joined(separator: "\n\n")
        let editor = NoteEditor(model: ScriptedScreenModelFactory().makeNoteEditor(source: .text(text)))
        let page = ScrollView {
            NoteBody(
                editor: editor, source: .text(text), configuration: NoteConfiguration(minHeight: 100), focus: nil
            )
        }
        .macPageBar { Color.clear.frame(height: Self.bar) }
        .macBottomBar { Color.clear.frame(height: Self.bar) }
        window = NSWindow(
            contentRect: NSRect(origin: .zero, size: Self.size), styleMask: .borderless, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: page)
        window.orderFrontRegardless()
        view = editor.textView
        for _ in 0..<300 where view.enclosingScrollView == nil || view.frame.height < 1_000 {
            try await Task.sleep(for: .milliseconds(10))
        }
        scrollView = try XCTUnwrap(view.enclosingScrollView)
    }

    // MARK: - Methods
    func scroll(to offset: CGFloat) {
        scrollView.contentView.scroll(to: NSPoint(x: 0, y: offset))
        scrollView.reflectScrolledClipView(scrollView.contentView)
    }

    func drag(fromTop distance: CGFloat) throws -> NSEvent {
        try XCTUnwrap(NSEvent.mouseEvent(
            with: .leftMouseDragged, location: NSPoint(x: 300, y: Self.size.height - distance), modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
            eventNumber: 0, clickCount: 1, pressure: 1
        ))
    }

    func close() {
        window.contentView = nil
        window.close()
    }
}
