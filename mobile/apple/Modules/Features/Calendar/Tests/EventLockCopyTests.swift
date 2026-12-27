import CoreKit
import Foundation
import XCTest

@testable import CalendarFeature

final class EventLockCopyTests: XCTestCase {

    func testEachReasonHasItsLineInBothLanguagesAndNamesNoSpace() throws {
        let keys: [EventLock: String] = [
            .organizedByOthers: "details.lock.organizedByOthers",
            .readOnlyCalendar: "details.lock.readOnlyCalendar",
            .guestsInvited: "details.lock.guestsInvited"
        ]
        XCTAssertEqual(Set(keys.keys), Set(EventLock.allCases))

        for language in ["en", "cs"] {
            let path = try XCTUnwrap(Bundle.calendarFeature.path(forResource: language, ofType: "lproj"), language)
            let bundle = try XCTUnwrap(Bundle(path: path))
            for key in keys.values {
                let value = bundle.localizedString(forKey: key, value: "MISSING", table: nil)
                XCTAssertNotEqual(value, "MISSING", "\(language) \(key)")
                XCTAssertFalse(value.lowercased().contains("space"), "\(language) \(key)")
                XCTAssertFalse(value.lowercased().contains("prostor"), "\(language) \(key)")
            }
        }
    }
}

private extension Bundle {

    static var calendarFeature: Bundle { Bundle(for: NewItemViewModel.self) }
}
