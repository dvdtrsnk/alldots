import AppKit
@testable import MacKit
import SwiftUI
import XCTest

@MainActor
final class MacGlassTests: XCTestCase {

    func testAGroupIsAsWideAsItsButtonsAndNothingWithoutAny() {
        XCTAssertEqual(size(MacGlassGroup { EmptyView() }), .zero)
        XCTAssertEqual(size(MacGlassGroup { ConditionalButtons(count: 0) }), .zero)
        XCTAssertEqual(size(MacGlassGroup { ConditionalButtons(count: 1) }), CGSize(width: 30, height: 28))
        let three = MacGlassGroup { ConditionalButtons(count: 2, hasMore: true) }
        XCTAssertEqual(size(three), CGSize(width: 82, height: 28))
    }

    func testAViewWithItsOwnGlassStandsBesideTheButtonsAndNotInTheirCapsule() {
        for (count, width) in [(1, 138), (0, 100)] {
            let header = HStack(spacing: 8) {
                MacGlassGroup {
                    ConditionalButtons(count: count)
                    Color.clear.frame(width: 100).macOwnGlass()
                }
            }
            XCTAssertEqual(size(header), CGSize(width: width, height: 28))
        }
    }

    func testAFloatingBarHasOneHeightForALineAndGrowsWithMore() {
        XCTAssertEqual(size(MacFloatingBar { Text(verbatim: "One") }).height, 40)
        XCTAssertEqual(size(MacFloatingBar { Button("One") {}.buttonStyle(.macPrimary) }).height, 40)
        XCTAssertGreaterThan(size(MacFloatingBar { Text(verbatim: "One\nTwo\nThree") }).height, 40)
    }

    func testNothingIsAnimatedWithReduceMotion() {
        XCTAssertNil(MacMetrics.motion(.default, isReduced: true))
        XCTAssertEqual(MacMetrics.motion(.default, isReduced: false), .default)
    }

    private func size(_ view: some View) -> CGSize { NSHostingView(rootView: view).fittingSize }
}

/// Actions of a page that show only under a condition of their own.
private struct ConditionalButtons: View {

    let count: Int
    var hasMore = false

    var body: some View {
        ForEach(0..<count, id: \.self) { _ in Button {} label: { Image(systemName: "plus") } }
        if hasMore { Button {} label: { Image(systemName: "ellipsis") } }
    }
}
