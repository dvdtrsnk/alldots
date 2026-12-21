import CoreKit
import XCTest

@testable import TasksFeature

final class ItemBindingLineTests: XCTestCase {

    // MARK: - Properties
    private let eva = MemberView(userId: "u3", name: "Eva", former: false)

    private func event(
        binding: ItemBinding? = nil,
        cancelled: Bool = false,
        bindingReadOnly: Bool = false,
        readOnly: Bool = false
    ) -> ItemDetailsState {
        var state = ItemDetailsState(phase: .content, kind: .event, inSpace: true, readOnly: readOnly)
        state.binding = binding
        state.cancelled = cancelled
        state.bindingReadOnly = bindingReadOnly
        return state
    }

    // MARK: - Tests
    func testAChangeTheServerRefusedForTheBindingShowsTheNoticeLikeAFailedOne() {
        var state = event()
        XCTAssertFalse(state.showsNotice)
        state.bindingRefused = true
        XCTAssertTrue(state.showsNotice)
        state.bindingRefused = false
        state.notice = .unavailable
        XCTAssertTrue(state.showsNotice)
    }

    func testAnEventWithoutABindingSaysNothing() {
        XCTAssertEqual(event().bindingLines, [])
    }

    func testAnEventSyncedWithACalendarNamesTheMemberAndIsNotLocked() {
        let state = event(binding: ItemBinding(state: .active, member: eva))
        XCTAssertEqual(state.bindingLines, [.synced(name: "Eva")])
        XCTAssertTrue(SpaceControls(state).canEdit)
    }

    func testAnEventSyncedWithAnotherMembersCalendarNamesThemAndTellsWhoMayChangeIt() {
        let state = event(binding: ItemBinding(state: .active, member: eva), bindingReadOnly: true)
        XCTAssertEqual(state.bindingLines, [.synced(name: "Eva"), .readOnly(name: "Eva")])
        XCTAssertFalse(SpaceControls(state).canEdit)
    }

    func testABindingWhoseMemberIsNotNamedSaysSoWithoutAName() {
        let state = event(binding: ItemBinding(state: .active, member: nil), bindingReadOnly: true)
        XCTAssertEqual(state.bindingLines, [.synced(name: nil), .readOnly(name: nil)])
    }

    func testAnEndedBindingSaysTheEventNoLongerSyncs() {
        XCTAssertEqual(event(binding: ItemBinding(state: .ended, member: eva)).bindingLines, [.ended])
    }

    func testACancelledEventSaysSoFirst() {
        XCTAssertEqual(event(cancelled: true).bindingLines, [.cancelled])
        XCTAssertEqual(
            event(binding: ItemBinding(state: .active, member: eva), cancelled: true).bindingLines,
            [.cancelled, .synced(name: "Eva")]
        )
    }

    func testAMemberWhoOnlyReadsTheSpaceIsToldByTheReadOnlyNoticeAndNotAgain() {
        let state = event(binding: ItemBinding(state: .active, member: eva), bindingReadOnly: true, readOnly: true)
        XCTAssertEqual(state.bindingLines, [.synced(name: "Eva")])
    }
}
