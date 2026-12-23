import CoreKit
@testable import MacCalendar
import XCTest

/// Inviting people to an event, also when what shows the choice closes before they are saved.
@MainActor
final class CalendarInvitingTests: XCTestCase {

    // MARK: - Properties
    private let asker = ScriptedCalendarAsking()
    private let guest = Invitee(address: "a@example.com", name: "A", personId: "p")

    // MARK: - Tests
    func testPeopleBeingSavedAreInvitedAfterTheDetailsClosed() async {
        let (editor, model) = editor()
        let picker = ScriptedInviteePickerScreenModel(state: InviteePickerState(saving: true))
        editor.beginInviting(picker)
        editor.close()
        XCTAssertFalse(editor.isPickingInvitees)
        XCTAssertTrue(editor.isBusy)
        picker.publish(InviteePickerState())
        picker.emit(.confirmed([guest], mailboxId: "m"))
        await wait { !editor.isBusy }
        XCTAssertEqual(model.actions, [.invite([guest], onlyOccurrence: false, mailboxId: "m")])
    }

    func testARefusalAfterTheChoiceClosedIsTold() async {
        let (editor, model) = editor()
        let picker = ScriptedInviteePickerScreenModel(state: InviteePickerState(saving: true))
        editor.beginInviting(picker)
        editor.endInviting()
        picker.publish(InviteePickerState(notice: .unavailable))
        await wait { !self.asker.told.isEmpty }
        XCTAssertEqual(asker.told, [.unavailable])
        asker.done[0]()
        XCTAssertFalse(editor.isBusy)
        XCTAssertEqual(model.actions, [])
    }

    func testAChoiceOpenedAgainWhileItsPeopleAreSavedGoesOnWithThem() async {
        let (editor, model) = editor()
        let picker = ScriptedInviteePickerScreenModel(state: InviteePickerState(saving: true))
        editor.beginInviting(picker)
        let first = editor.inviting
        editor.endInviting()
        editor.beginInviting(ScriptedInviteePickerScreenModel(state: InviteePickerState()))
        XCTAssertTrue(editor.isPickingInvitees)
        XCTAssertTrue(editor.inviting === first)
        picker.publish(InviteePickerState())
        picker.emit(.confirmed([guest], mailboxId: nil))
        await wait { !editor.isPickingInvitees }
        XCTAssertEqual(model.actions, [.invite([guest], onlyOccurrence: false, mailboxId: nil)])
    }

    func testARefusalOfAChoiceOpenedAgainStaysInIt() async {
        let (editor, _) = editor()
        let picker = ScriptedInviteePickerScreenModel(state: InviteePickerState(saving: true))
        editor.beginInviting(picker)
        editor.endInviting()
        editor.beginInviting(picker)
        picker.publish(InviteePickerState(notice: .unavailable))
        // Longer than the closed choice takes to look whether it was refused.
        try? await Task.sleep(for: .milliseconds(350))
        XCTAssertEqual(asker.told, [])
        XCTAssertTrue(editor.isPickingInvitees)
        XCTAssertNotNil(editor.inviting)
    }

    func testAChoiceThatIsClosedBeforeItIsConfirmedInvitesNobody() {
        let (editor, model) = editor()
        editor.beginInviting(ScriptedInviteePickerScreenModel(state: InviteePickerState()))
        XCTAssertTrue(editor.isPickingInvitees)
        editor.endInviting()
        XCTAssertNil(editor.inviting)
        XCTAssertFalse(editor.isBusy)
        XCTAssertEqual(model.actions, [])
    }

    func testARepeatingMeetingAsksWhichOccurrencesTheInviteesChangeOn() {
        let (editor, model) = editor(asksOccurrence: true)
        editor.change(.remove(address: "a@example.com"))
        editor.change(.invite([guest], mailboxId: nil))
        XCTAssertEqual(model.actions, [])
        XCTAssertTrue(editor.isBusy)
        asker.occurrences[0](true)
        XCTAssertTrue(editor.isBusy, "The other question is still open")
        asker.occurrences[1](nil)
        XCTAssertEqual(model.actions, [.removeAttendee(address: "a@example.com", onlyOccurrence: true)])
        XCTAssertFalse(editor.isBusy)
    }

    // MARK: - Helpers
    private func editor(asksOccurrence: Bool = false) -> (CalendarEditor, ScriptedItemDetailsScreenModel) {
        let model = ScriptedItemDetailsScreenModel(state: ItemDetailsState(
            phase: .content, kind: .event, title: "Lunch",
            attendance: ItemAttendance(
                organizer: nil, attendees: [], canInvite: true, canRemove: true, changeAsksOccurrence: asksOccurrence
            )
        ))
        return (CalendarEditor(kind: .event, key: "k", model: model, asker: asker), model)
    }

    private func wait(until condition: () -> Bool) async {
        for _ in 0..<500 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition())
    }
}
