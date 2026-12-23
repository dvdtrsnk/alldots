@testable import MacCalendar
import XCTest

final class CalendarNameDraftTests: XCTestCase {

    func testANameNobodyTouchedFollowsTheStoredOneAndIsNotWritten() {
        var name = CalendarNameDraft("Work")
        XCTAssertNil(name.change)
        name.follow("Office")
        XCTAssertEqual(name.text, "Office")
        XCTAssertNil(name.change)
    }

    func testATypedNameIsKeptAndWrittenAlsoWhenTheStoredOneChangedMeanwhile() {
        var name = CalendarNameDraft("Work")
        name.text = " Studio "
        name.follow("Office")
        XCTAssertEqual(name.text, " Studio ")
        XCTAssertEqual(name.change, "Studio")
        name.follow("Studio")
        XCTAssertNil(name.change)
    }

    func testAnEmptiedNameIsNotWritten() {
        var name = CalendarNameDraft("Work")
        name.text = "  "
        XCTAssertNil(name.change)
    }
}
