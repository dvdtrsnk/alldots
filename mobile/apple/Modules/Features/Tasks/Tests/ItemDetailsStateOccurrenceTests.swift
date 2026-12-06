import CoreKit
import XCTest

@testable import TasksFeature

final class ItemDetailsStateOccurrenceTests: XCTestCase {

    func testOnlyAnOpenTaskOrOneThatDoesNotRepeatChangesItsRepeat() {
        let cases: [(state: ItemDetailsState, locked: Bool)] = [
            (ItemDetailsState(phase: .content, repeats: .daily), false),
            (ItemDetailsState(phase: .content, done: true, repeats: .daily), true),
            (ItemDetailsState(phase: .content, skipped: true, repeats: .daily), true),
            (ItemDetailsState(phase: .content, missed: true, repeats: .daily), true),
            (ItemDetailsState(phase: .content, done: true), false)
        ]
        for (index, entry) in cases.enumerated() {
            XCTAssertEqual(entry.state.repeatIsLocked, entry.locked, "case \(index)")
        }
    }
}
