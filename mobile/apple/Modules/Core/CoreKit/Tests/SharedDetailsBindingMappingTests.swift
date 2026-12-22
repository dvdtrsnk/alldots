import SharedSDK
import XCTest

@testable import CoreKit

private typealias Details = SharedItemDetailsScreenModel

extension SharedDetailsMappingTests {

    @MainActor
    func testDetailsMapTheCalendarBindingsOfASpaceEvent() {
        let none = Details.state(detailsState(.content, kind: .event, inSpace: true))
        XCTAssertEqual(none.bindings, [])
        XCTAssertFalse(none.bindingEnded)
        XCTAssertFalse(none.responseGoesToCalendar)
        XCTAssertFalse(none.cancelled)
        XCTAssertFalse(none.bindingReadOnly)
        XCTAssertFalse(none.bindingRefused)

        let eva = SharedSDK.MemberView(userId: "u3", name: "Eva", former: false)
        let bound = Details.state(detailsState(
            .content,
            kind: .event,
            inSpace: true,
            bindings: [
                SharedSDK.ItemBinding(role: .sourceOfTruth, member: eva),
                SharedSDK.ItemBinding(role: .attendee, member: nil)
            ],
            bindingEnded: true,
            responseGoesToCalendar: true,
            cancelled: true,
            bindingReadOnly: true,
            bindingRefused: true
        ))
        XCTAssertEqual(
            bound.bindings,
            [
                ItemBinding(
                    role: .sourceOfTruth,
                    member: CoreKit.MemberView(userId: "u3", name: "Eva", former: false)
                ),
                ItemBinding(role: .attendee, member: nil)
            ]
        )
        XCTAssertTrue(bound.bindingEnded)
        XCTAssertTrue(bound.responseGoesToCalendar)
        XCTAssertTrue(bound.cancelled)
        XCTAssertTrue(bound.bindingReadOnly)
        XCTAssertTrue(bound.bindingRefused)
    }

    @MainActor
    func testDetailsMapTheZoneOfASpace() {
        XCTAssertNil(Details.state(detailsState(.content)).timezone)
        let foreign = Details.state(detailsState(.content, inSpace: true, timezone: "Europe/London"))
        XCTAssertEqual(foreign.timezone, "Europe/London")
    }

    @MainActor
    func testDetailsMapEveryBindingRole() {
        typealias Pair = (SharedSDK.ItemBindingRole, CoreKit.ItemBindingRole)
        let pairs: [Pair] = [(.sourceOfTruth, .sourceOfTruth), (.observer, .observer), (.attendee, .attendee)]
        for (shared, expected) in pairs {
            let state = Details.state(detailsState(
                .content, inSpace: true, bindings: [SharedSDK.ItemBinding(role: shared, member: nil)]
            ))
            XCTAssertEqual(state.bindings, [ItemBinding(role: expected, member: nil)])
        }
    }
}
