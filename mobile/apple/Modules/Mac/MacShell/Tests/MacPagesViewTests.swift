import AppKit
import MacKit
@testable import MacShell
import XCTest

@MainActor
final class MacPagesViewTests: XCTestCase {

    private let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 600, height: 400), styleMask: .titled, backing: .buffered, defer: true
    )
    private let pages = MacPagesView()
    private var made: [UUID: NSTextField] = [:]
    private let first = MacPageEntry(.inbox, placement: .tab)
    private let second = MacPageEntry(.habits, placement: .tab)

    override func setUp() async throws {
        window.isReleasedWhenClosed = false
        window.contentView = pages
        pages.frame = NSRect(x: 0, y: 0, width: 600, height: 400)
    }

    func testAPageShownAgainIsTheSameViewWithWhatWasTypedAndTheKeyboard() throws {
        show(first)
        let field = try XCTUnwrap(made[first.id])
        field.stringValue = "draft"
        window.makeFirstResponder(field)
        show(second)
        XCTAssertTrue(field.isHidden)
        XCTAssertNotIdentical(editedField, field)
        show(first)
        XCTAssertIdentical(editedField, field)
        XCTAssertFalse(field.isHidden)
        XCTAssertEqual(made.count, 2)
        XCTAssertEqual(field.stringValue, "draft")
    }

    func testAPageThatIsNotKeptIsLetGo() throws {
        show(first)
        let field = try XCTUnwrap(made[first.id])
        pages.show(second, keep: [second.id], make: make)
        XCTAssertNil(field.superview)
    }

    func testOnlyThePageInFrontIsLaidOutAndAPlaceWithoutWidthLeavesItAsItWas() throws {
        show(first)
        show(second)
        pages.setFrameSize(NSSize(width: 300, height: 400))
        pages.layoutSubtreeIfNeeded()
        XCTAssertEqual(made[second.id]?.frame.width, 300)
        XCTAssertEqual(made[first.id]?.frame.width, 600)
        pages.setFrameSize(NSSize(width: 0, height: 400))
        pages.layoutSubtreeIfNeeded()
        XCTAssertEqual(made[second.id]?.frame.width, 300)
    }

    func testAWindowModelIsReleasedWithItsWindow() {
        weak var released: MacWindowModel?
        do {
            let model = MacWindowModel(shell: nil, destination: .inbox)
            model.tabNavigation.open(.habits, .newTab)
            model.showSemp()
            released = model
        }
        XCTAssertNil(released)
    }

    /// The field whose text has the keyboard.
    private var editedField: NSTextField? { (window.firstResponder as? NSTextView)?.delegate as? NSTextField }

    // MARK: - Pages
    private func show(_ entry: MacPageEntry) {
        pages.show(entry, keep: [first.id, second.id], make: make)
        pages.layoutSubtreeIfNeeded()
    }

    private func make(_ entry: MacPageEntry) -> NSView {
        let field = NSTextField()
        made[entry.id] = field
        return field
    }
}
