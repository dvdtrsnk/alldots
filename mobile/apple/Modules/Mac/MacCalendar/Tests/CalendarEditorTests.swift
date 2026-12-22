import CoreKit
@testable import MacCalendar
import XCTest

@MainActor
final class CalendarEditorTests: XCTestCase {

    private func editor(asking: Bool = false) -> (CalendarEditor, ScriptedItemDetailsScreenModel) {
        let model = ScriptedItemDetailsScreenModel(state: ItemDetailsState(
            phase: .content, kind: .event, title: "Lunch", repeating: true, askingScope: asking
        ))
        return (CalendarEditor(kind: .event, key: "k", model: model), model)
    }

    func testAnotherChangeWritesWhatWasTypedFirst() {
        let (editor, model) = editor()
        editor.binding(.title).wrappedValue = " Dinner "
        editor.send(.setAllDay(true))
        XCTAssertEqual(model.actions, [.setTitle("Dinner"), .setAllDay(true)])
    }

    func testChangesWaitWhileARepeatingEventAsksWhichOccurrencesTheyAreFor() {
        let (editor, model) = editor(asking: true)
        editor.binding(.place).wrappedValue = "Prague"
        editor.close()
        XCTAssertEqual(model.actions, [])
    }

    func testAnEmptiedTitleAndAnUnchangedPlaceAreNotWritten() {
        let (editor, model) = editor()
        editor.binding(.title).wrappedValue = "  "
        editor.binding(.place).wrappedValue = ""
        editor.close()
        XCTAssertEqual(model.actions, [])
        XCTAssertEqual(editor.text(.title), "Lunch")
    }
}
