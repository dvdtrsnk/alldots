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
        XCTAssertTrue(personal.offersAttendance)
    }

    func testAnEditorOfASpaceRepeatsATaskAndGivesItATimeButHasNoInvitations() {
        let editor = SpaceControls(inSpace: true, readOnly: false)
        XCTAssertTrue(editor.canEdit)
        XCTAssertFalse(editor.tapOpensDetails)
        XCTAssertTrue(editor.offersRecurrence)
        XCTAssertTrue(editor.offersDayTime)
        XCTAssertFalse(editor.offersAttendance)
    }

    func testAViewerOfASpaceIsOfferedNeitherRecurrenceNorATimeOfDay() {
        let viewer = SpaceControls(inSpace: true, readOnly: true)
        XCTAssertFalse(viewer.canEdit)
        XCTAssertTrue(viewer.tapOpensDetails)
        XCTAssertFalse(viewer.offersRecurrence)
        XCTAssertFalse(viewer.offersDayTime)
        XCTAssertFalse(viewer.offersAttendance)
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

    /// A row is dropped onto another only of its own tenant, and never by or under one the person only reads.
    func testARowIsNestedOnlyInItsOwnTenantAndByAPersonWhoMayChangeIt() {
        func row(_ id: String, space: String?, readOnly: Bool = false) -> TaskRow {
            TaskRow(id: id, title: id, nestTargets: ["t"], spaceId: space, readOnly: readOnly)
        }
        let cases: [(name: String, task: TaskRow, target: TaskRow, nests: Bool)] = [
            ("same tenant", row("a", space: "s1"), row("t", space: "s1"), true),
            ("other tenant", row("a", space: "s1"), row("t", space: nil), false),
            ("read-only task", row("a", space: "s1", readOnly: true), row("t", space: "s1"), false),
            ("read-only target", row("a", space: "s1"), row("t", space: "s1", readOnly: true), false),
            ("not a target", row("a", space: "s1"), row("u", space: "s1"), false)
        ]
        for item in cases {
            XCTAssertEqual(TasksScreen.canNest(item.task, under: item.target), item.nests, item.name)
        }
    }
}
