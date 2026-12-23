import CoreKit
@testable import MacCalendar
import XCTest

@MainActor
final class CalendarNewItemTests: XCTestCase {

    // MARK: - Properties
    private let day = CalDay(year: 2026, month: 12, day: 22)

    // MARK: - Handing over
    func testAnEventIsHandedOverWithEverythingFilledIn() {
        let (form, model) = form()
        fill(form)
        form.submit(CalendarDraft(day: day, endDay: day + 1, start: 1380, end: 60))
        XCTAssertEqual(model.actions, [.create(NewItemDraft(
            kind: .event, title: "Trip", day: "2026-12-22", timed: true, startMinutes: 1380, hasEnd: true,
            endMinutes: 60, place: "Brno", calendarId: "own", endDay: "2026-12-23", notes: "Notes", url: "a.cz",
            alertMinutes: 10, travelMinutes: 30, repeatRule: .weekly, repeatEnd: "2027-01-31"
        ))])
    }

    func testAnAllDayEventHasNoEndTimeAndNoTravel() throws {
        let (form, model) = form()
        fill(form)
        form.submit(CalendarDraft(day: day, endDay: day, allDay: true))
        let draft = try created(by: model)
        XCTAssertFalse(draft.timed)
        XCTAssertFalse(draft.hasEnd)
        XCTAssertNil(draft.travelMinutes)
        XCTAssertEqual(draft.endDay, "")
    }

    func testATaskLeavesOutWhatOnlyAnEventHas() {
        let (form, model) = form()
        fill(form)
        form.kind = .task
        form.isFlagged = true
        form.submit(CalendarDraft(day: day, endDay: day, start: 600, end: 660))
        XCTAssertEqual(model.actions, [.create(NewItemDraft(
            kind: .task, title: "Trip", day: "2026-12-22", timed: true, startMinutes: 600, hasEnd: false,
            endMinutes: 660, place: "", calendarId: "", notes: "Notes", repeatRule: .weekly, flagged: true
        ))])
    }

    func testNothingIsHandedOverWithoutATitleNorTwice() {
        let (empty, unnamed) = form()
        empty.title = "  "
        empty.submit(CalendarDraft(day: day, endDay: day))
        XCTAssertEqual(unnamed.actions, [])
        let (saving, sent) = form(.saving)
        saving.title = "Trip"
        saving.submit(CalendarDraft(day: day, endDay: day))
        XCTAssertEqual(sent.actions, [])
    }

    // MARK: - Editing
    func testARepeatEndsNoEarlierThanItBeginsAndAnEventNeverRepeatsYearly() {
        let (form, model) = form()
        form.repeatRule = .yearly
        form.repeatEnd = "2026-12-01"
        form.edited(CalendarDraft(day: day, endDay: day))
        XCTAssertEqual(form.repeatEnd, "2026-12-22")
        XCTAssertEqual(form.repeatRule, .never)
        form.kind = .task
        form.repeatRule = .yearly
        form.edited(CalendarDraft(day: day, endDay: day))
        XCTAssertEqual(form.repeatRule, .yearly)
        XCTAssertEqual(model.actions, [.edited, .edited])
    }

    // MARK: - Without a page
    func testARefusalOfAFormWhosePageIsGoneIsTold() async throws {
        let (form, model) = form(.saving)
        let asker = ScriptedCalendarAsking()
        form.followAlone(asker: asker)
        XCTAssertEqual(asker.told, [])
        for _ in 0..<300 where model.observations == 0 { try await Task.sleep(for: .milliseconds(10)) }
        model.publish(NewItemState(phase: .failed(.rejected), defaultDay: day.key))
        for _ in 0..<300 where asker.told.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(asker.told, [.rejected])
        XCTAssertTrue(form.isTelling)
        asker.done[0]()
        XCTAssertFalse(form.isTelling)
    }

    func testAFormIsDoneOnceTheItemExistsThoughItsPhaseStaysSaving() async throws {
        let desk = CalendarDesk()
        let (form, model) = form(.saving)
        desk.finish(form)
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertEqual(desk.forms.count, 1)
        model.emit(.created(itemId: "made"))
        for _ in 0..<300 where !desk.forms.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(desk.forms.count, 0)
        XCTAssertEqual(form.store.state.phase, .saving)
    }

    // MARK: - Helpers
    private func form(_ phase: NewItemPhase = .editing) -> (CalendarNewItem, ScriptedNewItemScreenModel) {
        let own = NewItemCalendar(id: "own", name: "Own", color: "#FF0000", isDefault: true)
        let model = ScriptedNewItemScreenModel(state: NewItemState(
            phase: phase, groups: [NewItemCalendarGroup(calendars: [own])], defaultDay: day.key
        ))
        return (CalendarNewItem(model: model), model)
    }

    private func fill(_ form: CalendarNewItem) {
        form.title = " Trip "
        form.place = "Brno"
        form.notes = "Notes"
        form.url = "a.cz"
        form.alertMinutes = 10
        form.travelMinutes = 30
        form.repeatRule = .weekly
        form.repeatEnd = "2027-01-31"
    }

    private func created(by model: ScriptedNewItemScreenModel) throws -> NewItemDraft {
        let drafts = model.actions.compactMap { action in
            if case .create(let draft) = action { draft } else { nil }
        }
        return try XCTUnwrap(drafts.last)
    }
}
