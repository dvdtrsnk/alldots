import AppKit
import CoreKit
import MacKit
@testable import MacShell
import XCTest

/// The pages of a window lie under its bars, know where these are, and get no click meant for them.
@MainActor
final class MacShellBarsTests: MacShellViewTestCase {

    func testAPageLiesUnderTheBarsAndIsToldWhereTheyAre() async throws {
        let model = try await show()
        model.open(.item(kind: .task, id: "page"), .current)
        let page = try await field()
        let sidebar = CGFloat(MacShellPreferences.sidebarDefault)
        try await wait { freeArea(of: page) == CGRect(x: sidebar, y: 0, width: 1500 - sidebar, height: 758) }
        XCTAssertEqual(place(of: page), CGRect(x: 0, y: 0, width: 1500, height: 800))
    }

    func testAPageHasTheWholeWidthWhileTheSidebarIsHidden() async throws {
        MacShellPreferences(defaults: defaults).isSidebarHidden = true
        let model = try await show()
        model.open(.item(kind: .task, id: "page"), .current)
        let page = try await field()
        try await wait { freeArea(of: page) == CGRect(x: 0, y: 0, width: 1500, height: 758) }
    }

    func testThePeekHasTheStripOverItAndNoSidebar() async throws {
        let model = try await show()
        model.open(.item(kind: .task, id: "peek"), .peek)
        let peek = try await field()
        let width = CGFloat(MacShellPreferences.peekDefault)
        try await wait { freeArea(of: peek) == CGRect(x: 1500 - width, y: 0, width: width, height: 758) }
        XCTAssertEqual(place(of: peek), CGRect(x: 1500 - width, y: 0, width: width, height: 800))
    }

    func testTheEmptyPartsOfTheStripAndOfTheSidebarTakeTheirClicksFromThePage() async throws {
        let model = try await show()
        model.open(.item(kind: .task, id: "page"), .current)
        let page = try await field()
        let place = try XCTUnwrap(pagesView(around: page))
        let frame = try XCTUnwrap(window.contentView?.superview)
        for point in [NSPoint(x: 1300, y: 780), NSPoint(x: 100, y: 780), NSPoint(x: 4, y: 400)] {
            let hit = try XCTUnwrap(frame.hitTest(point))
            XCTAssertFalse(hit.isDescendant(of: place), "\(point) hits \(hit)")
        }
        XCTAssertTrue(try XCTUnwrap(frame.hitTest(NSPoint(x: 900, y: 400))).isDescendant(of: place))
    }

    /// The part of the page of `field` that no bar covers, in the window from its bottom leading corner. The field is
    /// as wide as that part and in the middle of its height.
    private func freeArea(of field: NSView) -> CGRect {
        let frame = rect(of: field)
        return CGRect(x: frame.minX, y: 0, width: frame.width, height: frame.midY * 2)
    }

    private func rect(of view: NSView) -> CGRect { view.convert(view.bounds, to: nil) }

    private func place(of view: NSView) -> CGRect? { pagesView(around: view).map(rect) }

    private func pagesView(around view: NSView) -> MacPagesView? {
        sequence(first: view, next: \.superview).lazy.compactMap { $0 as? MacPagesView }.first
    }
}
