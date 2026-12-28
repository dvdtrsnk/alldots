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
    }

    func testAnEditorOfASpaceRepeatsATaskAndGivesItATime() {
        let editor = SpaceControls(inSpace: true, readOnly: false)
        XCTAssertTrue(editor.canEdit)
        XCTAssertFalse(editor.tapOpensDetails)
        XCTAssertTrue(editor.offersRecurrence)
        XCTAssertTrue(editor.offersDayTime)
    }

    func testAViewerOfASpaceIsOfferedNeitherRecurrenceNorATimeOfDay() {
        let viewer = SpaceControls(inSpace: true, readOnly: true)
        XCTAssertFalse(viewer.canEdit)
        XCTAssertTrue(viewer.tapOpensDetails)
        XCTAssertFalse(viewer.offersRecurrence)
        XCTAssertFalse(viewer.offersDayTime)
    }

    func testAViewerTracksTheHabitOfARepeatingTaskAndOfNoOther() {
        let viewer = SpaceControls(inSpace: true, readOnly: true)
        XCTAssertTrue(viewer.canTrackHabit(repeats: .daily))
        XCTAssertFalse(viewer.canTrackHabit(repeats: .never))
        XCTAssertTrue(SpaceControls(inSpace: true).canTrackHabit(repeats: .never))
        XCTAssertTrue(SpaceControls().canTrackHabit(repeats: .never))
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
        XCTAssertTrue(locked.canEditRelations)
        XCTAssertFalse(SpaceControls(inSpace: true, readOnly: true).canEditRelations)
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

    /// The merged list holds rows of three projects; each offers what its own project lets the person do, and the list
    /// itself stays editable and has no notice.
    func testEachRowOfAMergedListHasTheControlsOfItsOwnProject() {
        let list = TasksState(phase: .content)
        let cases: [(name: String, row: TaskRow, controls: SpaceControls)] = [
            ("personal", TaskRow(id: "a", title: "A"), SpaceControls()),
            ("editor", TaskRow(id: "b", title: "B", spaceId: "s1"), SpaceControls(inSpace: true)),
            (
                "viewer", TaskRow(id: "c", title: "C", spaceId: "s2", readOnly: true),
                SpaceControls(inSpace: true, readOnly: true)
            )
        ]
        for item in cases {
            XCTAssertEqual(SpaceControls(item.row, in: list), item.controls, item.name)
        }
        XCTAssertTrue(SpaceControls(cases[1].row, in: list).canEdit)
        XCTAssertFalse(SpaceControls(cases[2].row, in: list).canEdit)
        XCTAssertTrue(SpaceControls(cases[2].row, in: list).tapOpensDetails)
        XCTAssertFalse(SpaceControls(list).readOnly)
    }
}
