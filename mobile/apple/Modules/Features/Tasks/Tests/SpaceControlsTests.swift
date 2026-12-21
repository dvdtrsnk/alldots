import CoreKit
import XCTest

@testable import TasksFeature

final class SpaceControlsTests: XCTestCase {

    // MARK: - Tests
    func testAPersonalScreenOffersEverything() {
        let personal = SpaceControls()
        XCTAssertTrue(personal.canEdit)
        XCTAssertFalse(personal.tapOpensDetails)
        XCTAssertTrue(personal.offersRecurrence)
        XCTAssertTrue(personal.offersDayTime)
        XCTAssertTrue(personal.offersHabits)
        XCTAssertTrue(personal.offersAttendance)
        XCTAssertTrue(personal.offersSemp)
    }

    func testAnEditorOfASpaceRepeatsATaskAndGivesItATimeButHasNoHabitsInvitationsOrSemp() {
        let editor = SpaceControls(inSpace: true, readOnly: false)
        XCTAssertTrue(editor.canEdit)
        XCTAssertFalse(editor.tapOpensDetails)
        XCTAssertTrue(editor.offersRecurrence)
        XCTAssertTrue(editor.offersDayTime)
        XCTAssertFalse(editor.offersHabits)
        XCTAssertFalse(editor.offersAttendance)
        XCTAssertFalse(editor.offersSemp)
    }

    func testAViewerOfASpaceIsOfferedNeitherRecurrenceNorATimeOfDay() {
        let viewer = SpaceControls(inSpace: true, readOnly: true)
        XCTAssertFalse(viewer.canEdit)
        XCTAssertTrue(viewer.tapOpensDetails)
        XCTAssertFalse(viewer.offersRecurrence)
        XCTAssertFalse(viewer.offersDayTime)
        XCTAssertFalse(viewer.offersHabits)
        XCTAssertFalse(viewer.offersAttendance)
        XCTAssertFalse(viewer.offersSemp)
    }

    func testTheMembersOwnValuesOfAnEventAreOfferedInASpaceToEveryMemberAndNowhereElse() {
        XCTAssertFalse(SpaceControls().offersOwnValues)
        XCTAssertTrue(SpaceControls(inSpace: true, readOnly: false).offersOwnValues)
        XCTAssertTrue(SpaceControls(inSpace: true, readOnly: true).offersOwnValues)
    }

    func testAnEventSyncedWithAnotherMembersCalendarKeepsItsContentReadOnlyButNotItsOwnValues() {
        let locked = SpaceControls(inSpace: true, readOnly: false, bindingReadOnly: true)
        XCTAssertFalse(locked.canEdit)
        XCTAssertFalse(locked.offersRecurrence)
        XCTAssertFalse(locked.offersDayTime)
        XCTAssertFalse(locked.canAssign)
        XCTAssertTrue(locked.offersOwnValues)
        XCTAssertTrue(SpaceControls(inSpace: true, readOnly: false, bindingReadOnly: false).canEdit)
    }

    func testTheControlsFollowTheFlagsOfTheListAndOfThePodrobnosti() {
        var locked = ItemDetailsState(inSpace: true, readOnly: false)
        locked.bindingReadOnly = true
        XCTAssertEqual(SpaceControls(locked), SpaceControls(inSpace: true, readOnly: false, bindingReadOnly: true))
        XCTAssertEqual(SpaceControls(TasksState()), SpaceControls())
        XCTAssertEqual(SpaceControls(ItemDetailsState()), SpaceControls())
        XCTAssertEqual(
            SpaceControls(TasksState(inSpace: true, readOnly: true)),
            SpaceControls(inSpace: true, readOnly: true)
        )
        XCTAssertEqual(
            SpaceControls(ItemDetailsState(inSpace: true, readOnly: false)),
            SpaceControls(inSpace: true, readOnly: false)
        )
    }
}
