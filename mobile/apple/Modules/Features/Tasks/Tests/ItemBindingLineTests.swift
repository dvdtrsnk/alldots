import CoreKit
import XCTest

@testable import TasksFeature

final class ItemBindingLineTests: XCTestCase {

    // MARK: - Properties
    private let eva = MemberView(userId: "u3", name: "Eva", former: false)

    private func event(
        bindings: [ItemBinding] = [],
        bindingEnded: Bool = false,
        cancelled: Bool = false,
        bindingReadOnly: Bool = false,
        readOnly: Bool = false
    ) -> ItemDetailsState {
        var state = ItemDetailsState(phase: .content, kind: .event, inSpace: true, readOnly: readOnly)
        state.bindings = bindings
        state.bindingEnded = bindingEnded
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
        state.notice = Failed(kind: .unavailable)
        XCTAssertTrue(state.showsNotice)
    }

    func testAnEventWithoutABindingSaysNothing() {
        XCTAssertEqual(event().bindingLines, [])
    }

    func testAnEventSyncedWithACalendarNamesTheMemberAndIsNotLocked() {
        let state = event(bindings: [ItemBinding(role: .sourceOfTruth, member: eva)])
        XCTAssertEqual(state.bindingLines, [.synced(name: "Eva")])
        XCTAssertTrue(SpaceControls(state).canEdit)
    }

    func testAnEventSyncedWithAnotherMembersCalendarNamesThemAndTellsWhoMayChangeIt() {
        let state = event(bindings: [ItemBinding(role: .sourceOfTruth, member: eva)], bindingReadOnly: true)
        XCTAssertEqual(state.bindingLines, [.synced(name: "Eva"), .readOnly(name: "Eva")])
        XCTAssertFalse(SpaceControls(state).canEdit)
    }

    func testABindingWhoseMemberIsNotNamedSaysSoWithoutAName() {
        let state = event(bindings: [ItemBinding(role: .sourceOfTruth, member: nil)], bindingReadOnly: true)
        XCTAssertEqual(state.bindingLines, [.synced(name: nil), .readOnly(name: nil)])
    }

    func testAnEventWhoseBindingsEndedSaysItNoLongerSyncs() {
        XCTAssertEqual(event(bindingEnded: true).bindingLines, [.ended])
    }

    func testEveryActiveBindingGetsItsLineInTheOrderTheyComeIn() {
        let jana = MemberView(userId: "u1", name: "Jana", former: false)
        let state = event(bindings: [
            ItemBinding(role: .sourceOfTruth, member: eva),
            ItemBinding(role: .observer, member: jana),
            ItemBinding(role: .observer, member: nil),
            ItemBinding(role: .attendee, member: jana)
        ])
        XCTAssertEqual(
            state.bindingLines,
            [.synced(name: "Eva"), .observed(name: "Jana"), .observed(name: nil), .invited(name: "Jana")]
        )
    }

    func testEveryBindingLineHasItsOwnTextAndIdentifier() {
        let lines: [ItemBindingLine] = [
            .synced(name: "Eva"), .observed(name: "Eva"), .invited(name: "Eva"),
            .synced(name: nil), .observed(name: nil), .invited(name: nil)
        ]
        XCTAssertEqual(Set(lines.map(\.text)).count, lines.count)
        XCTAssertEqual(
            Set(lines.map(\.identifier)),
            [TasksIdentifiers.bindingSynced, TasksIdentifiers.bindingObserver, TasksIdentifiers.bindingAttendee]
        )
    }

    func testACancelledEventSaysSoFirst() {
        XCTAssertEqual(event(cancelled: true).bindingLines, [.cancelled])
        XCTAssertEqual(
            event(bindings: [ItemBinding(role: .sourceOfTruth, member: eva)], cancelled: true).bindingLines,
            [.cancelled, .synced(name: "Eva")]
        )
    }

    func testAMemberWhoOnlyReadsTheSpaceIsToldByTheReadOnlyNoticeAndNotAgain() {
        let state = event(
            bindings: [ItemBinding(role: .sourceOfTruth, member: eva)],
            bindingReadOnly: true,
            readOnly: true
        )
        XCTAssertEqual(state.bindingLines, [.synced(name: "Eva")])
    }
}
