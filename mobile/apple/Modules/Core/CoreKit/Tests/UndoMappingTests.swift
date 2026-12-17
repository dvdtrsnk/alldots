import SharedSDK
import XCTest

@testable import CoreKit

final class UndoMappingTests: XCTestCase {

    @MainActor
    func testEveryKotlinKindMapsToItsSwiftKind() {
        let kinds: [(SharedSDK.UndoKind, CoreKit.UndoKind)] = [
            (.addTask, .addTask), (.deleteTask, .deleteTask), (.editTask, .editTask),
            (.completeTask, .completeTask), (.flagTask, .flagTask), (.moveTask, .moveTask),
            (.editItem, .editItem), (.deleteItem, .deleteItem), (.addItem, .addItem), (.moveItem, .moveItem),
            (.markMail, .markMail), (.flagMail, .flagMail), (.archiveMail, .archiveMail), (.trashMail, .trashMail),
            (.editNote, .editNote)
        ]
        for (shared, expected) in kinds {
            XCTAssertEqual(SharedUndoModel.kind(shared), expected)
        }
        XCTAssertEqual(kinds.count, CoreKit.UndoKind.allCases.count)
    }
}
