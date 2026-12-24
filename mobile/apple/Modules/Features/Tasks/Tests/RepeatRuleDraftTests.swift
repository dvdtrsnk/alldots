import Foundation
import XCTest

@testable import TasksFeature

final class RepeatRuleDraftTests: XCTestCase {

    // MARK: - Specific dates
    func testASpecificDateIsPickedAndSavedAsTheSameGregorianDay() throws {
        let picked = try XCTUnwrap(RepeatRuleDraft.components("2026-12-10"))
        XCTAssertEqual(picked.calendar?.identifier, .gregorian)
        XCTAssertEqual(RepeatRuleDraft.day(picked), "2026-12-10")
    }

    func testADayPickedInAnotherCalendarIsSavedAsItsGregorianDay() throws {
        var buddhist = Calendar(identifier: .buddhist)
        buddhist.timeZone = .current
        let picked = DateComponents(calendar: buddhist, year: 2569, month: 12, day: 10)
        XCTAssertEqual(RepeatRuleDraft.day(picked), "2026-12-10")
    }
}
