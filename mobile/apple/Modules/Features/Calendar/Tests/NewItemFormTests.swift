import CoreKit
import XCTest

@testable import CalendarFeature

final class NewItemFormTests: XCTestCase {

    // MARK: - Tests
    func testStartsAtTheNextFullHourAndLastsAnHour() {
        let form = NewItemForm(day: "2026-10-16", now: at(hour: 9, minute: 30), calendar: utc)
        XCTAssertEqual(form.day, "2026-10-16")
        XCTAssertEqual(form.startMinutes, 600)
        XCTAssertEqual(form.endMinutes, 660)
        XCTAssertEqual(form.kind, .event)
        XCTAssertTrue(form.timed)
    }

    func testTheDefaultStartStaysEarlyEnoughForItsEndToFitTheDay() {
        let form = NewItemForm(day: "2026-10-16", now: at(hour: 23, minute: 10), calendar: utc)
        XCTAssertEqual(form.startMinutes, NewItemForm.latestDefaultStart)
        XCTAssertEqual(form.endMinutes, NewItemForm.latestDefaultStart + 60)
    }

    func testAGivenStartIsKeptWithinTheTimesWhoseHourFitsTheDay() {
        let cases: [(given: Int, start: Int)] = [
            (19 * 60, 19 * 60), (23 * 60, NewItemForm.latestDefaultStart), (-30, 0)
        ]
        for (given, start) in cases {
            let form = NewItemForm(day: "2026-10-16", startMinutes: given, now: at(hour: 9, minute: 30), calendar: utc)
            XCTAssertEqual(form.startMinutes, start, "given \(given)")
            XCTAssertEqual(form.endMinutes, start + 60, "given \(given)")
        }
    }

    func testOnlyATitleWithTextCanBeSubmitted() {
        var form = makeForm()
        XCTAssertFalse(form.canSubmit)
        form.title = "  \n "
        XCTAssertFalse(form.canSubmit)
        form.title = " Standup "
        XCTAssertTrue(form.canSubmit)
    }

    func testAnEventDraftCarriesItsTrimmedValuesEndAndCalendar() {
        var form = makeForm()
        form.title = " Standup "
        form.place = " Karlín "
        form.calendarId = "work"
        XCTAssertEqual(
            form.draft,
            NewItemDraft(
                kind: .event, title: "Standup", day: "2026-10-16", timed: true, startMinutes: 600, hasEnd: true,
                endMinutes: 660, place: "Karlín", calendarId: "work"
            )
        )
    }

    func testOnlyARepeatingEventCarriesTheDayItsRepeatEnds() {
        var form = makeForm()
        form.title = "Course"
        form.repeatEnd = "2026-11-20"
        XCTAssertEqual(form.draft.repeatEnd, "", "An event that does not repeat has no end of its repeat")
        form.repeatRule = .daily
        XCTAssertEqual(form.draft.repeatEnd, "2026-11-20")
        form.kind = .task
        XCTAssertEqual(form.draft.repeatEnd, "")
        form.kind = .event
        form.repeatEnd = nil
        XCTAssertEqual(form.draft.repeatEnd, "")
    }

    func testMovingTheDayPastTheRepeatEndMovesTheEndToIt() {
        var form = makeForm()
        form.repeatRule = .weekly
        form.repeatEnd = "2026-10-20"
        form.moveDay(to: "2026-10-18")
        XCTAssertEqual(form.repeatEnd, "2026-10-20")
        form.moveDay(to: "2026-10-25")
        XCTAssertEqual(form.repeatEnd, "2026-10-25")
    }

    func testAnEventWithoutATimeHasNoEnd() {
        var form = makeForm()
        form.title = "Holiday"
        form.timed = false
        XCTAssertFalse(form.draft.timed)
        XCTAssertFalse(form.draft.hasEnd)
    }

    func testATaskDraftHasNoEndPlaceOrCalendar() {
        var form = makeForm()
        form.kind = .task
        form.title = "Pay rent"
        form.place = "Bank"
        form.calendarId = "work"
        XCTAssertEqual(
            form.draft,
            NewItemDraft(
                kind: .task, title: "Pay rent", day: "2026-10-16", timed: true, startMinutes: 600, hasEnd: false,
                endMinutes: 660, place: "", calendarId: ""
            )
        )
    }

    func testATaskDraftNamesItsSpaceAndAnEventDraftNamesNone() {
        var form = makeForm()
        form.title = "Pay rent"
        form.spaceId = "family"
        form.kind = .task
        XCTAssertEqual(form.draft.spaceId, "family")
        form.spaceId = ""
        XCTAssertEqual(form.draft.spaceId, "", "A task with no space is the person's own")
        form.spaceId = "family"
        form.kind = .event
        XCTAssertEqual(form.draft.spaceId, "", "An event goes where its calendar is")
    }

    func testMovingTheStartKeepsTheDuration() {
        var form = makeForm()
        form.endMinutes = 690
        form.moveStart(to: 840)
        XCTAssertEqual(form.startMinutes, 840)
        XCTAssertEqual(form.endMinutes, 930)
    }

    func testMovingTheStartLateStopsTheEndAtTheLastTimeOfTheDay() {
        var form = makeForm()
        form.moveStart(to: 23 * 60 + 30)
        XCTAssertEqual(form.endMinutes, NewItemForm.latestEnd)
    }

    func testAnEndBeforeTheStartBecomesAnHourAfterTheMovedStart() {
        var form = makeForm()
        form.endMinutes = 540
        form.moveStart(to: 720)
        XCTAssertEqual(form.endMinutes, 780)
    }

    func testDaysConvertToLocalMidnightsAndBack() throws {
        var pacific = Calendar(identifier: .gregorian)
        pacific.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
        let date = NewItemForm.date(ofDay: "2026-03-08", calendar: pacific)
        XCTAssertEqual(pacific.dateComponents([.hour, .minute], from: date), DateComponents(hour: 0, minute: 0))
        XCTAssertEqual(NewItemForm.day(of: date, calendar: pacific), "2026-03-08")
        XCTAssertEqual(NewItemForm.day(of: date.addingTimeInterval(23 * 3_600 - 1), calendar: pacific), "2026-03-08")
    }

    func testDaysKeepTheirGregorianYearOnTheDeviceWhateverCalendarTheRegionUses() {
        let date = NewItemForm.date(ofDay: "2026-12-10")
        XCTAssertEqual(NewItemForm.day(of: date), "2026-12-10")
        XCTAssertEqual(IsoDay.string(from: date), "2026-12-10")
        XCTAssertEqual(NewItemForm.days(from: "2026-12-10", to: "2026-12-12"), 2)
    }

    func testAnEventEndsBeforeItsStartWhenTheTimesSnapToTheSameQuarterHour() {
        let cases: [(start: Int, end: Int, endsBeforeStart: Bool)] = [
            (605, 607, true), (600, 608, false), (600, 600, true), (600, 599, true), (600, 615, false),
            (1_439, 1_440, false), (1_439, 1_430, true)
        ]
        for (start, end, endsBeforeStart) in cases {
            var form = makeForm()
            form.title = "Standup"
            form.startMinutes = start
            form.endMinutes = end
            XCTAssertEqual(form.endsBeforeStart, endsBeforeStart, "\(start) to \(end)")
            XCTAssertEqual(form.canSubmit, !endsBeforeStart, "\(start) to \(end)")
        }
    }

    func testAnAllDayEventAndATaskNeverEndBeforeTheirStart() {
        var allDay = makeForm()
        allDay.timed = false
        allDay.startMinutes = 605
        allDay.endMinutes = 607
        XCTAssertFalse(allDay.endsBeforeStart)

        var task = makeForm()
        task.kind = .task
        task.startMinutes = 605
        task.endMinutes = 607
        XCTAssertFalse(task.endsBeforeStart)
    }

    func testAKeyThatIsNoDayGivesToday() {
        let date = NewItemForm.date(ofDay: "soon", calendar: utc)
        XCTAssertEqual(date, utc.startOfDay(for: Date()))
    }

    func testTimesConvertToMinutesAndBack() {
        for minutes in [0, 545, 1_435] {
            let time = NewItemForm.time(minutes: minutes, calendar: utc)
            XCTAssertEqual(NewItemForm.minutes(of: time, calendar: utc), minutes)
        }
    }

    // MARK: - Project
    private var projects: [ProjectRef] {
        [
            ProjectRef(id: "own", title: "Domov", color: "#007AFF"),
            ProjectRef(id: "shared", title: "Chata", color: "#AF52DE", spaceId: "s1", isShared: true),
            ProjectRef(id: "sub", title: "Střecha", spaceId: "s1"),
            ProjectRef(id: "other", title: "Byt", spaceId: "s2", isShared: true)
        ]
    }

    func testTheDraftHoldsTheProjectForAnEventAndATaskAndThePeopleForATaskOnly() {
        for project in ["", "own", "shared"] {
            var form = makeForm()
            form.title = "Barva"
            form.calendarId = "work"
            form.setProject(project, in: projects)
            form.assignees = project == "shared" ? ["u1"] : nil
            XCTAssertEqual(form.draft.projectId, project)
            XCTAssertEqual(form.draft.calendarId, "work", "The calendar stays chosen")
            XCTAssertNil(form.draft.assignees, "An event has no people")
            form.kind = .task
            XCTAssertEqual(form.draft.projectId, project)
            XCTAssertEqual(form.draft.assignees, form.assignees)
        }
    }

    func testOnlyASharedProjectHidesTheCalendarAndNoProjectBringsItBack() {
        var form = makeForm()
        form.calendarId = "work"
        XCTAssertNil(form.sharedProject(in: projects))
        form.setProject("own", in: projects)
        XCTAssertNil(form.sharedProject(in: projects))
        form.setProject("shared", in: projects)
        XCTAssertEqual(form.sharedProject(in: projects)?.spaceId, "s1")
        form.setProject("", in: projects)
        XCTAssertNil(form.sharedProject(in: projects))
        XCTAssertEqual(form.calendarId, "work")
    }

    func testTheLaterChoiceOfAPersonalProjectOrASpaceWins() {
        let space = NewItemSpace(id: "s1", name: "Family")
        let groups = [
            NewItemCalendarGroup(calendars: [NewItemCalendar(id: "work", name: "Work", color: "#0B8043")]),
            NewItemCalendarGroup(calendars: [NewItemCalendar(id: "f", name: "Family", color: "#007AFF", space: space)])
        ]
        var form = makeForm()

        form.setSpace("s1", in: projects)
        form.setCalendar("f", in: projects, groups: groups)
        form.setProject("own", in: projects)
        XCTAssertEqual([form.shownSpaceId(in: projects), form.shownCalendarId(in: projects, groups: groups)], ["", ""])
        form.setProject("", in: projects)
        XCTAssertEqual([form.spaceId, form.calendarId], ["s1", "f"], "No project brings them back")

        form.setProject("own", in: projects)
        form.setSpace("s1", in: projects)
        XCTAssertEqual([form.projectId, form.shownSpaceId(in: projects)], ["", "s1"])

        form.setProject("own", in: projects)
        form.setCalendar("f", in: projects, groups: groups)
        XCTAssertEqual([form.projectId, form.shownCalendarId(in: projects, groups: groups)], ["", "f"])

        form.setCalendar("work", in: projects, groups: groups)
        form.setProject("own", in: projects)
        XCTAssertEqual([form.projectId, form.calendarId], ["own", "work"], "An own calendar goes with the project")
    }

    @MainActor
    func testTheBarHasTheColorTheCalendarWillDraw() {
        let work = NewItemCalendar(id: "work", name: "Work", color: "#0B8043", isDefault: true)
        // The colour of the person's area of the project, which differs from the project's own.
        let shared = ProjectRef(id: "s", title: "Chata", color: "#AF52DE", spaceId: "s1", eventColor: "#111111")
        XCTAssertEqual(NewItemFormView.barColor(shared: shared, calendar: work), "#111111")
        XCTAssertEqual(NewItemFormView.barColor(shared: nil, calendar: work), "#0B8043")
    }

    func testThePeoplePickedAreForgottenByAProjectOfAnotherTenant() {
        let cases: [(project: String, kept: [String]?)] = [("sub", ["u2"]), ("other", nil), ("own", nil), ("", nil)]
        for item in cases {
            var form = makeForm()
            form.setProject("shared", in: projects)
            XCTAssertNil(form.assignees, "Untouched")
            form.assignees = ["u2"]
            form.setProject(item.project, in: projects)
            XCTAssertEqual(form.assignees, item.kept, item.project)
        }
    }

    func testAChosenProjectThatDisappearsLeavesNoProjectAndKeepsWhatWasTyped() {
        var form = makeForm()
        form.title = "Barva"
        form.setProject("shared", in: projects)
        form.assignees = []
        form.keep(projects, previous: projects)
        XCTAssertEqual(form.projectId, "shared")
        form.keep(projects.filter { $0.id != "shared" }, previous: projects)
        XCTAssertEqual(form.projectId, "")
        XCTAssertNil(form.assignees)
        XCTAssertEqual(form.title, "Barva")
    }

    // MARK: - Helpers
    private var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC") ?? .gmt
        return calendar
    }

    private func at(hour: Int, minute: Int) -> Date {
        utc.date(from: DateComponents(year: 2026, month: 10, day: 16, hour: hour, minute: minute)) ?? Date()
    }

    private func makeForm() -> NewItemForm {
        NewItemForm(day: "2026-10-16", now: at(hour: 9, minute: 0), calendar: utc)
    }
}
