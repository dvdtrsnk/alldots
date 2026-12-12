import CoreKit
import XCTest

@testable import TasksFeature

final class ItemDetailsStateOccurrenceTests: XCTestCase {

    func testOnlyAnOpenTaskOrOneThatDoesNotRepeatChangesItsRepeat() {
        let cases: [(state: ItemDetailsState, lock: RepeatLock?)] = [
            (ItemDetailsState(phase: .content, repeats: .daily), nil),
            (ItemDetailsState(phase: .content, done: true, repeats: .daily), .done),
            (ItemDetailsState(phase: .content, skipped: true, repeats: .daily), .skipped),
            (ItemDetailsState(phase: .content, missed: true, repeats: .daily), .missed),
            (ItemDetailsState(phase: .content, done: true), nil),
            (ItemDetailsState(phase: .content, skipped: true), nil)
        ]
        for (index, entry) in cases.enumerated() {
            XCTAssertEqual(entry.state.repeatLock, entry.lock, "case \(index)")
        }
    }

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
