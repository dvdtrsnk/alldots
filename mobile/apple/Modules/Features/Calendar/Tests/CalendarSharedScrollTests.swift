import XCTest

@testable import CalendarFeature

@MainActor
final class CalendarSharedScrollTests: XCTestCase {

    func testTheFirstDayStaysAtItsStartHourWhateverTopItReportsItself() {
        let scroll = CalendarSharedScroll()
        XCTAssertNil(scroll.restingY(opensAtStart: true, hasScrolled: false))
        scroll.contentY = 0
        XCTAssertNil(scroll.restingY(opensAtStart: true, hasScrolled: false))
        scroll.contentY = 480
        XCTAssertNil(scroll.restingY(opensAtStart: true, hasScrolled: false))
    }

    func testTheFirstDayKeepsThePlaceThePersonScrolledItTo() {
        let scroll = CalendarSharedScroll()
        scroll.contentY = 480
        XCTAssertEqual(scroll.restingY(opensAtStart: true, hasScrolled: true), 480)
    }

    func testAnyOtherDayTakesTheSharedPlaceAndItsStartHourBeforeThereIsOne() {
        for hasScrolled in [true, false] {
            let scroll = CalendarSharedScroll()
            XCTAssertNil(scroll.restingY(opensAtStart: false, hasScrolled: hasScrolled))
            scroll.contentY = 480
            XCTAssertEqual(scroll.restingY(opensAtStart: false, hasScrolled: hasScrolled), 480)
        }
    }
}
