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

    // MARK: - A shared project
    func testTheProjectOfANewItemIsSentAndTheAssigneesOnlyOfATaskOfASharedOne() throws {
        for (projectId, kind, picked, sent) in [
            ("shared", NewItemKind.task, ["1", "2"] as [String]?, ["1", "2"] as [String]?),
            ("shared", .task, nil, nil),
            ("shared", .task, [], []),
            ("shared", .event, ["1"], nil),
            ("own", .task, ["1"], nil),
            ("", .task, ["1"], nil)
        ] {
            let (form, model) = projectForm()
            form.title = "Fence"
            form.kind = kind
            form.choose(projectId: projectId)
            form.assignees = picked
            form.submit(CalendarDraft(day: day, endDay: day))
            let draft = try created(by: model)
            XCTAssertEqual(draft.projectId, projectId)
            XCTAssertEqual(draft.assignees, sent, "\(projectId) \(kind) \(String(describing: picked))")
        }
    }

    func testAProjectOfAnotherTenantDropsThePickedPeople() {
        let (form, _) = projectForm()
        form.choose(projectId: "shared")
        form.assignees = ["1"]
        form.choose(projectId: "shared")
        XCTAssertEqual(form.assignees, ["1"])
        form.choose(projectId: "own")
        XCTAssertNil(form.assignees)
    }

    func testAProjectThatIsGoneIsLeftOutAndWhatWasTypedStays() async throws {
        let (form, model) = projectForm()
        form.title = "Fence"
        form.choose(projectId: "shared")
        for _ in 0..<300 where model.observations == 0 {
            form.followAlone(asker: ScriptedCalendarAsking())
            try await Task.sleep(for: .milliseconds(10))
        }
        model.publish(NewItemState(phase: .editing, defaultDay: day.key))
        for _ in 0..<300 where !form.projectId.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(form.projectId, "")
        XCTAssertEqual(form.title, "Fence")
    }

    private func projectForm() -> (CalendarNewItem, ScriptedNewItemScreenModel) {
        let model = ScriptedNewItemScreenModel(state: NewItemState(
            phase: .editing, defaultDay: day.key,
            projects: [
                ProjectRef(id: "own", title: "Home"),
                ProjectRef(id: "shared", title: "Cottage", spaceId: "s", isShared: true)
            ]
        ))
        return (CalendarNewItem(model: model), model)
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
