#if os(iOS)
import SwiftUI
import XCTest

@testable import CalendarFeature

/// The month grid and the pager's mover outlive the views that hold their callbacks, so a callback left in them keeps
/// those views, and what they hold, alive.
@MainActor
final class CalendarOverlayLifetimeTests: XCTestCase {

    func testTheMonthGridLosesEveryCallbackWithItsRepresentable() {
        let grid = CalendarMonthGridView(month: "2026-10-01", rowHeight: CalendarMonthZoom.compactHeight)
        grid.onOpen = { _ in }
        grid.onOpenItem = { _ in }
        grid.onTopMonth = { _ in }
        grid.onFinger = { _ in }
        grid.onScroll = { _, _, _ in }
        grid.onMeasures = { _, _, _ in }
        grid.onRowHeight = { _ in }

        CalendarMonthGrid.dismantleUIView(grid, coordinator: ())

        XCTAssertNil(grid.onOpen)
        XCTAssertNil(grid.onOpenItem)
        XCTAssertNil(grid.onTopMonth)
        XCTAssertNil(grid.onFinger)
        XCTAssertNil(grid.onScroll)
        XCTAssertNil(grid.onMeasures)
        XCTAssertNil(grid.onRowHeight)
    }

    func testThePagerMoverLosesItsCallbacksWithItsFinder() {
        let mover = CalendarPagerMover()
        mover.onFrame = { _ in }
        mover.onCatch = {}
        let finder = CalendarPagerScrollFinder.FinderView(mover: mover, tracker: CalendarPagerTracker())

        CalendarPagerScrollFinder.dismantleUIView(finder, coordinator: ())

        XCTAssertNil(mover.onFrame)
        XCTAssertNil(mover.onCatch)
    }
}
#endif
