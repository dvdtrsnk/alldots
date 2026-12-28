import CoreKit
import XCTest

@testable import TasksFeature

final class OwnValuesTests: XCTestCase {

    // MARK: - Choices
    func testTheChoicesStayAsTheyAreWhenTheMemberHoldsOneOfThemOrNone() {
        XCTAssertEqual(OwnValues.choices(OwnValues.alertChoices, including: nil), OwnValues.alertChoices)
        XCTAssertEqual(OwnValues.choices(OwnValues.alertChoices, including: 15), OwnValues.alertChoices)
        XCTAssertEqual(OwnValues.choices(OwnValues.travelChoices, including: 45), OwnValues.travelChoices)
    }

    func testAValueOutsideTheChoicesIsAddedInItsPlace() {
        XCTAssertEqual(OwnValues.choices([5, 15, 60], including: 20), [5, 15, 20, 60])
        XCTAssertEqual(OwnValues.choices([5, 15, 60], including: 90), [5, 15, 60, 90])
    }

    func testTheOfferedChoicesAreInIncreasingOrderAndInsideTheRangesOfTheServer() {
        XCTAssertEqual(OwnValues.alertChoices, OwnValues.alertChoices.sorted())
        XCTAssertEqual(OwnValues.travelChoices, OwnValues.travelChoices.sorted())
        XCTAssertTrue(OwnValues.alertChoices.allSatisfy { (0...40_320).contains($0) })
        XCTAssertTrue(OwnValues.travelChoices.allSatisfy { (1...1_440).contains($0) })
    }

    // MARK: - Names
    func testEveryAnswerAndNoAnswerHaveTheirOwnName() {
        let keys = ([nil] + EventResponse.allCases.map { Optional($0) }).map(OwnValues.titleKey)
        XCTAssertEqual(Set(keys).count, EventResponse.allCases.count + 1)
    }

    func testALengthOfTimeIsWrittenInTheLargestFittingUnits() {
        XCTAssertFalse(OwnValues.duration(15).isEmpty)
        XCTAssertNotEqual(OwnValues.duration(60), OwnValues.duration(1))
        XCTAssertNotEqual(OwnValues.duration(1_440), OwnValues.duration(60))
    }
}
