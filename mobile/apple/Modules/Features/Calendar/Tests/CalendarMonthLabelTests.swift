#if os(iOS)
import SwiftUI
import XCTest

@testable import CalendarFeature

/// A month's name lies where its month begins; once the weeks change height it never stays where the month began.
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

            let screen = grid.contentOffset.y - CalendarMonthGridView.buffer...(
                grid.contentOffset.y + grid.bounds.height + CalendarMonthGridView.buffer
            )
            for label in grid.subviews.compactMap({ $0 as? UILabel }) {
                guard let index = grid.tops.firstIndex(of: label.frame.minY) else {
                    XCTFail("A name lies away from every month's top at height \(height)")
                    continue
                }
                let weeks = CGFloat(grid.weeks(of: grid.months[index]).count)
                let bottom = label.frame.minY + CalendarMonthGridView.labelHeight + weeks * height
                XCTAssertTrue(
                    bottom >= screen.lowerBound && label.frame.minY <= screen.upperBound,
                    "A name belongs to a month outside the laid out range at height \(height)"
                )
            }
        }
    }
}
#endif
