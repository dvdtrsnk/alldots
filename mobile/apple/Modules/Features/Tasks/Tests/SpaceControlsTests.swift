import CoreKit
import XCTest

@testable import TasksFeature

final class SpaceControlsTests: XCTestCase {

    // MARK: - Tests
    func testAPersonalScreenOffersEverythingAndASpaceLeavesOutWhatItHasNoPartIn() {
        let personal = SpaceControls()
        XCTAssertTrue(personal.canEdit)
        XCTAssertFalse(personal.tapOpensDetails)
        XCTAssertTrue(personal.offersRecurrence)
        XCTAssertTrue(personal.offersDayTime)
        XCTAssertTrue(personal.offersAttendance)
        XCTAssertTrue(personal.offersSemp)
        for readOnly in [false, true] {
            let space = SpaceControls(inSpace: true, readOnly: readOnly)
            XCTAssertEqual(space.canEdit, !readOnly)
            XCTAssertEqual(space.tapOpensDetails, readOnly)
            XCTAssertFalse(space.offersRecurrence, "readOnly \(readOnly)")
            XCTAssertFalse(space.offersDayTime, "readOnly \(readOnly)")
            XCTAssertFalse(space.offersAttendance, "readOnly \(readOnly)")
            XCTAssertFalse(space.offersSemp, "readOnly \(readOnly)")
        }
    }

    func testTheMembersOwnValuesOfAnEventAreOfferedInASpaceToEveryMemberAndNowhereElse() {
        XCTAssertFalse(SpaceControls().offersOwnValues)
        XCTAssertTrue(SpaceControls(inSpace: true, readOnly: false).offersOwnValues)
        XCTAssertTrue(SpaceControls(inSpace: true, readOnly: true).offersOwnValues)
    }

    func testTheControlsFollowTheFlagsOfTheListAndOfThePodrobnosti() {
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
