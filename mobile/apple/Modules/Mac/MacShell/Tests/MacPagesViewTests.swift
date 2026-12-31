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

    // MARK: - Places
    func testAPageMovedToAnotherPlaceIsTheSameViewThere() throws {
        let views = MacPageViews()
        let left = place(views)
        let right = place(views)
        left.show(first, keep: [first.id, second.id], make: make)
        let field = try XCTUnwrap(made[first.id])
        field.stringValue = "draft"
        right.show(first, keep: [first.id, second.id], make: make)
        left.show(second, keep: [first.id, second.id], make: make)
        XCTAssertIdentical(field.superview, right)
        XCTAssertFalse(field.isHidden)
        XCTAssertEqual(made.count, 2)
        XCTAssertEqual(field.stringValue, "draft")
        // Back again, after which the place it leaves is told its old page once more.
        left.show(first, keep: [first.id, second.id], make: make)
        right.show(first, keep: [first.id, second.id], make: make)
        XCTAssertIdentical(field.superview, left)
        XCTAssertFalse(field.isHidden)
    }

    func testAPaneThatTakesTheKeyboardBackGivesItOnlyToThePageInFront() throws {
        show(first)
        let field = try XCTUnwrap(made[first.id])
        window.makeFirstResponder(field)
        pages.holdsKeyboard = false
        XCTAssertNil(editedField)
        pages.holdsKeyboard = true
        XCTAssertIdentical(editedField, field)
        pages.holdsKeyboard = false
        show(second)
        pages.holdsKeyboard = true
        XCTAssertNil(editedField)
    }

    private func place(_ views: MacPageViews) -> MacPagesView {
        let place = MacPagesView(views: views)
        place.frame = NSRect(x: 0, y: 0, width: 300, height: 400)
        pages.addSubview(place)
        return place
    }

    // MARK: - Bars
    func testThePageIsToldOfTheStripAloneInAWindowAndInFullScreen() {
        // A window has a title bar over its content, one in full screen has none.
        let styles: [NSWindow.StyleMask] = [.borderless, [.titled, .fullSizeContentView]]
        for style in styles {
            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 600, height: 400), styleMask: style, backing: .buffered,
                defer: true
            )
            window.isReleasedWhenClosed = false
            window.contentView = pages
            pages.bars = MacBarInsets(top: 42, leading: 240)
            show(first)
            XCTAssertEqual(window.contentLayoutRect.height < 400, style.contains(.titled))
            XCTAssertEqual(made[first.id]?.safeAreaInsets.top, 42)
            XCTAssertEqual(made[first.id]?.safeAreaInsets.left, 240)
            XCTAssertEqual(made[first.id]?.frame, pages.bounds, "The page reaches under the bars")
            window.styleMask = style.contains(.titled) ? .borderless : [.titled, .fullSizeContentView]
            XCTAssertEqual(made[first.id]?.safeAreaInsets.top, 42)
        }
    }

    func testThePageFollowsTheSidebarAndAPlaceBesideItHasNone() {
        pages.bars = MacBarInsets(top: 42, leading: 240)
        show(first)
        pages.bars.leading = 0
        pages.layoutSubtreeIfNeeded()
        XCTAssertEqual(made[first.id]?.safeAreaInsets.left, 0)
        XCTAssertEqual(made[first.id]?.safeAreaInsets.top, 42)
    }

    func testAPageThatComesForwardHasTheBarsOfNowBeforeItShows() throws {
        pages.bars = MacBarInsets(top: 42, leading: 240)
        show(first)
        show(second)
        pages.bars.leading = 300
        pages.layoutSubtreeIfNeeded()
        let behind = try XCTUnwrap(made[first.id])
        XCTAssertEqual(behind.additionalSafeAreaInsets.left, 240, "A page behind another one is not laid out")
        pages.show(first, keep: [first.id, second.id], make: make)
        XCTAssertFalse(behind.isHidden)
        XCTAssertEqual(behind.additionalSafeAreaInsets.left, 300)
    }

    func testAWindowModelIsReleasedWithItsWindow() {
        weak var released: MacWindowModel?
        do {
            let model = MacWindowModel(shell: nil, destination: .inbox)
            model.open(.habits, .newTab)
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
