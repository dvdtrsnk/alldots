import SharedSDK
import XCTest

@testable import CoreKit

/// The calendars sheet's mapping of the shared spaces' calendars and sections.
@MainActor
final class SharedCalendarSpaceSheetMappingTests: XCTestCase {

    func testASpaceRowMapsItsSpaceAndWhatItCannotDo() {
        XCTAssertEqual(
            CoreKit.CalendarRow(CalendarKotlin.spaceRow()),
            CoreKit.CalendarRow(
                id: "k1", name: "Family", color: "#0B8043", group: .space, canRename: false, canDelete: false,
                spaceId: "s1", canRecolor: false
            )
        )
        XCTAssertTrue(CoreKit.CalendarRow(CalendarKotlin.row()).canRecolor)
        XCTAssertNil(CoreKit.CalendarRow(CalendarKotlin.row()).spaceId)
    }

    func testTheListMapsItsSpaceSections() {
        let state = SharedCalendarListScreenModel.state(CalendarKotlin.listState(.content))
        XCTAssertEqual(state.spaces, [CoreKit.CalendarSpaceSection(id: "s1", name: "Home")])
    }
}
