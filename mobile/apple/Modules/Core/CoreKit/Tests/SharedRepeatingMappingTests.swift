import SharedSDK
import XCTest

@testable import CoreKit

/// Checks the bridges' mappings of what a repeating event adds: the question which occurrences a change is for, and
/// deleting an occurrence with the later ones.
@MainActor
final class SharedRepeatingMappingTests: XCTestCase {

    // MARK: - Calendar
    func testStateMapsTheQuestionAndARepeatingItem() {
        let day = SharedSDK.CalendarDayState(
            date: "2026-10-16",
            items: [CalendarKotlin.item(id: "s@2026-10-16", repeating: true), CalendarKotlin.item(repeating: false)],
            sleepEvening: nil,
            sleepMorning: nil
        )
        let asking = SharedCalendarScreenModel.state(
            CalendarKotlin.state(.content, days: [day], askingScope: "s@2026-10-16")
        )
        XCTAssertEqual(asking.askingScope, "s@2026-10-16")
        XCTAssertEqual(asking.days.first?.items.map(\.repeating), [true, false])
        XCTAssertNil(SharedCalendarScreenModel.state(CalendarKotlin.state(.content)).askingScope)
    }

    func testScopeGesturesMapEveryCase() throws {
        typealias Model = SharedCalendarScreenModel
        let cases: [(CoreKit.CalendarChangeScope, SharedSDK.CalendarChangeScope)] = [
            (.thisEvent, .thisEvent), (.futureEvents, .futureEvents)
        ]
        for (scope, kotlin) in cases {
            let action = try XCTUnwrap(
                Model.action(.gesture(.applyScope(scope))) as? SharedSDK.CalendarActionGestureApplyScope
            )
            XCTAssertEqual(action.scope, kotlin)
        }
        XCTAssertTrue(Model.action(.gesture(.cancelScope)) is SharedSDK.CalendarActionGestureCancelScope)
    }

    func testDeleteFollowingMapsToItsKotlinAction() {
        let action = SharedCalendarScreenModel.action(.edit(.deleteFollowing(itemId: "s@2026-10-16")))
        XCTAssertEqual((action as? SharedSDK.CalendarActionEditDeleteFollowing)?.itemId, "s@2026-10-16")
    }

    func testANewItemCarriesItsStartBothWays() throws {
        typealias Model = SharedCalendarScreenModel
        let open = try XCTUnwrap(
            Model.action(.open(.newItem(day: "d", startMinutes: 540))) as? SharedSDK.CalendarActionOpenNewItem
        )
        XCTAssertEqual(open.startMinutes?.intValue, 540)
        let noStart = try XCTUnwrap(Model.action(.open(.newItem(day: "d"))) as? SharedSDK.CalendarActionOpenNewItem)
        XCTAssertNil(noStart.startMinutes)
        XCTAssertEqual(
            Model.effect(SharedSDK.CalendarEffectOpenNewItem(day: "d", startMinutes: KotlinInt(int: 540))),
            .openNewItem(day: "d", startMinutes: 540)
        )
    }
}
