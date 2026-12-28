import CoreKit
import Foundation
import XCTest

@testable import TasksFeature

final class EventLockCopyTests: XCTestCase {

    func testEachReasonOfALockHasItsLineInBothLanguagesAndNamesNoSpace() throws {
        let keys: [EventLock: String] = [
            .organizedByOthers: "details.lock.organizedByOthers",
            .readOnlyCalendar: "details.lock.readOnlyCalendar",
            .guestsInvited: "details.lock.guestsInvited"
        ]
        XCTAssertEqual(Set(keys.keys), Set(EventLock.allCases))

        for language in ["en", "cs"] {
            let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"), language)
            let bundle = try XCTUnwrap(Bundle(path: path))
            for key in keys.values {
                let value = bundle.localizedString(forKey: key, value: "MISSING", table: nil)
                XCTAssertNotEqual(value, "MISSING", "\(language) \(key)")
                XCTAssertFalse(value.lowercased().contains("space"), "\(language) \(key)")
                XCTAssertFalse(value.lowercased().contains("prostor"), "\(language) \(key)")
            }
        }
        for (lock, key) in keys {
            XCTAssertEqual(lock.text, String(localized: String.LocalizationValue(key), bundle: .module))
        }
    }

    func testTheValuesOfALockedEventReadAsTheDayAndTimesAndAMissingOneIsEmpty() {
        XCTAssertEqual(LockedValues.day(nil), "")
        XCTAssertEqual(LockedValues.time(nil), "")
        XCTAssertEqual(LockedValues.time("24:00"), LockedValues.time("00:00"))
        XCTAssertFalse(LockedValues.day("2026-12-28").isEmpty)
        XCTAssertFalse(LockedValues.time("09:30").isEmpty)
    }
}
