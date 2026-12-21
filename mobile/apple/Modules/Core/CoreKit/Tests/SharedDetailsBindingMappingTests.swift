import SharedSDK
import XCTest

@testable import CoreKit

private typealias Details = SharedItemDetailsScreenModel

extension SharedDetailsMappingTests {

    @MainActor
    func testDetailsMapTheCalendarBindingOfASpaceEvent() {
        let none = Details.state(detailsState(.content, kind: .event, inSpace: true))
        XCTAssertNil(none.binding)
        XCTAssertFalse(none.cancelled)
        XCTAssertFalse(none.bindingReadOnly)
        XCTAssertFalse(none.bindingRefused)

        let member = SharedSDK.MemberView(userId: "u3", name: "Eva", former: false)
        let active = Details.state(detailsState(
            .content,
            kind: .event,
            inSpace: true,
            binding: SharedSDK.ItemBinding(state: .active, member: member),
            cancelled: true,
            bindingReadOnly: true,
            bindingRefused: true
        ))
        XCTAssertEqual(
            active.binding,
            ItemBinding(state: .active, member: CoreKit.MemberView(userId: "u3", name: "Eva", former: false))
        )
        XCTAssertTrue(active.cancelled)
        XCTAssertTrue(active.bindingReadOnly)
        XCTAssertTrue(active.bindingRefused)
    }

    @MainActor
    func testDetailsMapEveryBindingState() {
        typealias Pair = (SharedSDK.ItemBindingState, CoreKit.ItemBindingState)
        let pairs: [Pair] = [(.active, .active), (.ended, .ended)]
        for (shared, expected) in pairs {
            let state = Details.state(detailsState(
                .content, inSpace: true, binding: SharedSDK.ItemBinding(state: shared, member: nil)
            ))
            XCTAssertEqual(state.binding, ItemBinding(state: expected, member: nil))
        }
    }
}
