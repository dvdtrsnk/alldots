@testable import MacCollections
import XCTest

final class ItemMarksTests: XCTestCase {

    func testAFileSaysItsTypeElseTheEndingOfItsName() {
        XCTAssertEqual(ItemBadge.fileLabel(type: "DOC", name: "a.pdf"), "DOC")
        XCTAssertEqual(ItemBadge.fileLabel(type: nil, name: "a.pdf"), "PDF")
        XCTAssertNil(ItemBadge.fileLabel(type: nil, name: "a"))
        XCTAssertNil(ItemBadge.fileLabel(type: nil, name: "a.numbers"))
    }

    func testAnIconIsASymbolOrAnEmoji() {
        XCTAssertTrue(AreaStyle.isSymbol("list.bullet"))
        XCTAssertFalse(AreaStyle.isSymbol("🏠"))
        XCTAssertFalse(AreaStyle.isSymbol(""))
        XCTAssertEqual(AreaStyle.firstEmoji(in: "Home 🏠🏡"), "🏠")
        XCTAssertNil(AreaStyle.firstEmoji(in: "Home 1"))
    }

    func testOnlyAWholeNumberOfStarsWithinTheScaleIsARating() {
        XCTAssertEqual(RatingStars.rating(of: 4), 4)
        XCTAssertNil(RatingStars.rating(of: 0))
        XCTAssertNil(RatingStars.rating(of: 6))
    }

    func testAMissingPageIsAskedForThreeMoreTimes() {
        XCTAssertTrue(LaunchRetry.isPending(2))
        XCTAssertFalse(LaunchRetry.isPending(3))
    }
}
