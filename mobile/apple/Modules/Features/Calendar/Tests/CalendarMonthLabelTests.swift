#if os(iOS)
import SwiftUI
import XCTest

@testable import CalendarFeature

/// A month's name lies where its month begins; once the weeks change height it never stays where the month used to begin.
@MainActor
final class CalendarMonthLabelTests: XCTestCase {

    func testNoMonthNameStaysBehindWhenWeeksGrowAndShrink() {
        let grid = CalendarMonthGridView(month: "2026-12-01", rowHeight: CalendarMonthZoom.compactHeight)
        grid.frame = CGRect(x: 0, y: 0, width: 390, height: 700)
        grid.layoutIfNeeded()

        for height in [100, 180, 260, 345, 200, 69] as [CGFloat] {
            grid.rowHeight = height
            grid.relayHeights()
            grid.layOutVisible()

            let screen = grid.contentOffset.y...(grid.contentOffset.y + grid.bounds.height)
            for label in grid.subviews.compactMap({ $0 as? UILabel }) {
                let index = grid.tops.firstIndex(of: label.frame.minY)
                XCTAssertNotNil(index, "A name lies away from every month's top at height \(height)")
                let bottom = label.frame.minY + CalendarMonthGridView.labelHeight
                XCTAssertTrue(
                    bottom >= screen.lowerBound - CalendarMonthGridView.buffer
                        && label.frame.minY <= screen.upperBound + CalendarMonthGridView.buffer,
                    "A name lies outside the laid out range at height \(height)"
                )
            }
        }
    }
}
#endif
