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

    func testAWrittenTextStaysInItsFieldUntilTheDetailsHaveIt() async {
        let (editor, model) = editor()
        let observing = Task { await editor.store.observe() }
        editor.binding(.title).wrappedValue = "Dinner"
        editor.commit(.title)
        XCTAssertEqual(editor.text(.title), "Dinner")
        // The field hands its text back when it loses the focus.
        editor.binding(.title).wrappedValue = "Dinner"
        editor.send(.setAllDay(true))
        XCTAssertEqual(model.actions, [.setTitle("Dinner"), .setAllDay(true)])
        while model.observations == 0 { await Task.yield() }
        for title in ["Dinner", "Renamed elsewhere"] {
            model.publish(ItemDetailsState(phase: .content, kind: .event, title: title))
            while editor.store.state.title != title { await Task.yield() }
        }
        XCTAssertEqual(editor.text(.title), "Renamed elsewhere")
        XCTAssertEqual(model.actions.count, 2)
        observing.cancel()
    }
}
