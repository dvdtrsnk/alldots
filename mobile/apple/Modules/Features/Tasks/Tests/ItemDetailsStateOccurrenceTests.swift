import CoreKit
import XCTest

@testable import TasksFeature

final class ItemDetailsStateOccurrenceTests: XCTestCase {

    func testEveryLockSaysWhyInItsOwnWordsInEnglishAndCzech() throws {
        for language in ["en", "cs"] {
            let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"))
            let bundle = try XCTUnwrap(Bundle(path: path))
            let hints = RepeatLock.allCases.map { bundle.localizedString(forKey: $0.hintKey, value: nil, table: nil) }
            for (lock, hint) in zip(RepeatLock.allCases, hints) {
                XCTAssertNotEqual(hint, lock.hintKey, "\(language) \(lock)")
            }
            XCTAssertEqual(Set(hints).count, RepeatLock.allCases.count, language)
        }
    }
}
