import SharedSDK
import XCTest

@testable import CoreKit

private typealias Details = SharedItemDetailsScreenModel

/// Checks every branch of the Podrobnosti bridge's mappings between Kotlin and Swift values with Kotlin values
/// built here. Both modules declare most of these type names, so each is qualified with its module.
final class SharedDetailsMappingTests: XCTestCase {

    // MARK: - Podrobnosti state
    @MainActor
    func testDetailsMapsEveryPhase() {
        XCTAssertEqual(Details.state(detailsState(.loading)).phase, .loading)
        XCTAssertEqual(Details.state(detailsState(.content)).phase, .content)
        XCTAssertEqual(
            Details.state(detailsState(.error, failure: .notFound)).phase,
            .failure(.notFound)
        )
        XCTAssertEqual(Details.state(detailsState(.error)).phase, .failure(nil))
    }

    @MainActor
    func testDetailsMapsATaskWithEverythingItHas() {
        let state = Details.state(
            detailsState(
                .content,
                kind: .task,
                title: "Odeslat fakturu",
                description: "Za září",
                flagged: true,
                date: "2026-10-16",
                timeFrom: "14:00",
                timeTo: "15:30",
                lengthMinutes: 90,
                repeat: .weekdays,
                project: ProjectKotlin.topLevel(id: "p1", title: "Účetnictví", color: "#8E8E93"),
                people: [SharedSDK.EntityRef(id: "u1", title: "Karel", color: nil)],
                files: [SharedSDK.EntityRef(id: "f1", title: "Faktura.pdf", color: nil)],
                hostEvents: [SharedSDK.EntityRef(id: "e1", title: "Zubař", color: nil)],
                projectLink: SharedSDK.ValueLink(state: .inherited, sourceTitle: "Schůzka", brokenBySemp: false),
                peopleLink: SharedSDK.ValueLink(state: .broken, sourceTitle: nil, brokenBySemp: true)
            )
        )
        XCTAssertEqual(state.kind, .task)
        XCTAssertEqual(state.title, "Odeslat fakturu")
        XCTAssertEqual(state.description, "Za září")
        XCTAssertTrue(state.flagged)
        XCTAssertEqual([state.date, state.timeFrom, state.timeTo], ["2026-10-16", "14:00", "15:30"])
        XCTAssertTrue(state.lengthMinutes == 90 && state.repeats == .weekdays)
        XCTAssertEqual([state.canTrackHabit, state.habit, state.habitSaving, state.saving], [true, true, false, true])
        XCTAssertEqual(state.project, CoreKit.ProjectRef(id: "p1", title: "Účetnictví", color: "#8E8E93"))
        XCTAssertEqual(state.people, [CoreKit.EntityRef(id: "u1", title: "Karel")])
        XCTAssertEqual(state.files, [CoreKit.EntityRef(id: "f1", title: "Faktura.pdf")])
        XCTAssertEqual(state.hostEvents, [CoreKit.EntityRef(id: "e1", title: "Zubař")])
        XCTAssertEqual(state.projectLink, CoreKit.ValueLink(state: .inherited, sourceTitle: "Schůzka"))
        XCTAssertEqual(state.peopleLink, CoreKit.ValueLink(state: .broken, brokenBySemp: true))
    }

    @MainActor
    func testDetailsMapsAnEventAndEmptyOptionalValues() {
        let state = Details.state(
            detailsState(
                .content,
                kind: .event,
                place: "Kancelář",
                endDate: "2026-10-18",
                allDay: true,
                company: SharedSDK.EntityRef(id: "c1", title: "Novák Web", color: nil),
                projectLink: SharedSDK.ValueLink(state: .derived, sourceTitle: nil, brokenBySemp: false)
            )
        )
        XCTAssertEqual(state.kind, .event)
        XCTAssertEqual(state.place, "Kancelář")
        XCTAssertEqual(state.endDate, "2026-10-18")
        XCTAssertTrue(state.allDay)
        XCTAssertEqual(state.company, CoreKit.EntityRef(id: "c1", title: "Novák Web"))
        XCTAssertEqual(state.projectLink?.state, .derived)
        XCTAssertNil(state.lengthMinutes)
        XCTAssertNil(state.project)
        XCTAssertNil(state.peopleLink)
        XCTAssertNil(state.notice)
    }

    @MainActor
    func testDetailsMapsTheCrossAndTheHistory() {
        let entries: [(SharedSDK.ItemHistoryKind, CoreKit.ItemHistoryKind)] = [
            (.planned, .planned), (.notDone, .notDone), (.dateChanged, .dateChanged), (.timeChanged, .timeChanged),
            (.reopened, .reopened), (.hosted, .hosted), (.unhosted, .unhosted), (.done, .done), (.wontDo, .wontDo)
        ]
        let history = entries.map {
            SharedSDK.ItemHistoryEntry(
                kind: $0.0, day: "2026-11-30", otherDay: "2026-11-28", time: "18:00", eventName: "Focus"
            )
        }
        let state = SharedItemDetailsScreenModel.state(detailsState(.content, skipped: true, history: history))
        XCTAssertTrue(state.skipped)
        XCTAssertFalse(state.missed)
        XCTAssertTrue(SharedItemDetailsScreenModel.state(detailsState(.content, missed: true)).missed)
        XCTAssertEqual(state.history.map(\.kind), entries.map(\.1))
        XCTAssertEqual(
            state.history.first,
            CoreKit.ItemHistoryEntry(
                kind: .planned, day: "2026-11-30", otherDay: "2026-11-28", time: "18:00", eventName: "Focus"
            )
        )
    }

    @MainActor
    func testDetailsMapsEveryRepeatAndLinkState() {
        let repeats: [(SharedSDK.TaskRepeat, CoreKit.TaskRepeat)] = [
            (.none, .never), (.daily, .daily), (.weekdays, .weekdays), (.weekly, .weekly),
            (.monthly, .monthly), (.yearly, .yearly), (.custom, .custom)
        ]
        for (shared, native) in repeats {
            XCTAssertEqual(Details.state(detailsState(.content, repeat: shared)).repeats, native)
            XCTAssertEqual(native.shared, shared)
        }
        let links: [(SharedSDK.LinkState, CoreKit.LinkState)] = [
            (.inherited, .inherited), (.broken, .broken), (.derived, .derived)
        ]
        for (shared, native) in links {
            XCTAssertEqual(CoreKit.LinkState(shared), native)
        }
        XCTAssertEqual(CoreKit.ItemKind(.task), .task)
        XCTAssertEqual(CoreKit.ItemKind.event.shared, .event)
        XCTAssertEqual(CoreKit.ItemKind.task.shared, .task)
    }

    @MainActor
    func testDetailsMapsTheChoicesAndTheNotice() {
        let phases: [(SharedSDK.ChoicesPhase, CoreKit.ChoicesPhase)] = [
            (.idle, .idle), (.loading, .loading), (.ready, .ready), (.error, .failed)
        ]
        for (shared, native) in phases {
            XCTAssertEqual(Details.state(detailsState(.content, choices: shared)).choices, native)
        }
        let state = Details.state(
            detailsState(
                .content,
                choices: .ready,
                projectChoices: [ProjectKotlin.topLevel(id: "p1", title: "iOS")],
                projectSearch: "io",
                personChoices: [SharedSDK.EntityRef(id: "u1", title: "Karel", color: "#FF9500")],
                notice: SharedSDK.Failed(kind: .unavailable)
            )
        )
        XCTAssertEqual(state.projectChoices, [CoreKit.ProjectRef(id: "p1", title: "iOS")])
        XCTAssertEqual(state.projectSearch, "io")
        XCTAssertEqual(state.personChoices, [CoreKit.EntityRef(id: "u1", title: "Karel", color: "#FF9500")])
        XCTAssertEqual(state.notice, Failed(kind: .unavailable))
    }

    @MainActor
    func testDetailsMapsTheAttendanceAndTheSentAnswer() {
        let attendance = SharedSDK.ItemAttendance(
            organizer: nil,
            attendees: [
                SharedSDK.AttendanceAttendee(name: "Me", address: nil, status: .accepted, isSelf: true, personId: nil)
            ],
            canRespond: true, recurring: false, answer: .accept,
            canInvite: false, canRemove: false, invitesByMail: false, changeAsksOccurrence: false
        )
        let state = Details.state(detailsState(.content, kind: .event, attendance: attendance, sentAnswer: .accept))
        XCTAssertEqual(
            state.attendance,
            CoreKit.ItemAttendance(
                organizer: nil,
                attendees: [CoreKit.AttendanceAttendee(name: "Me", address: nil, status: .accepted, isSelf: true)],
                canRespond: true,
                answer: .accept
            )
        )
        XCTAssertEqual(state.sentAnswer, .accept)
        let none = Details.state(detailsState(.content))
        XCTAssertNil(none.attendance)
        XCTAssertNil(none.sentAnswer)
    }

    // MARK: - Podrobnosti actions and effects
    @MainActor
    func testDetailsMapsTheReminderOfferAndTheMove() {
        let plain = Details.state(detailsState(.content))
        XCTAssertTrue(plain.offersReminder)
        XCTAssertEqual(plain.move, CoreKit.ItemMoveView())
        let other = Details.state(detailsState(.content, offersReminder: false, working: true))
        XCTAssertFalse(other.offersReminder)
        XCTAssertEqual(other.move, CoreKit.ItemMoveView(working: true))
        XCTAssertTrue(Details.action(.confirmMove) is SharedSDK.ItemDetailsActionConfirmMove)
        XCTAssertTrue(Details.action(.dismissMove) is SharedSDK.ItemDetailsActionDismissMove)
        XCTAssertEqual(
            Details.effect(SharedSDK.ItemDetailsEffectMoved(itemId: "t1", spaceId: "s1")),
            .moved(itemId: "t1", spaceId: "s1")
        )
        XCTAssertEqual(
            Details.effect(SharedSDK.ItemDetailsEffectMoved(itemId: "t1", spaceId: nil)),
            .moved(itemId: "t1", spaceId: nil)
        )
    }

    @MainActor
    func testDetailsMapsTheActionsWithoutAnArgument() {
        XCTAssertTrue(Details.action(.retry) is SharedSDK.ItemDetailsActionRetry)
        XCTAssertTrue(Details.action(.dismissNotice) is SharedSDK.ItemDetailsActionDismissNotice)
        XCTAssertTrue(Details.action(.loadChoices) is SharedSDK.ItemDetailsActionLoadChoices)
        XCTAssertTrue(Details.action(.toggleDone) is SharedSDK.ItemDetailsActionToggleDone)
        XCTAssertTrue(Details.action(.skip) is SharedSDK.ItemDetailsActionSkip)
        XCTAssertTrue(Details.action(.skipOccurrence) is SharedSDK.ItemDetailsActionSkipOccurrence)
        XCTAssertTrue(Details.action(.delete) is SharedSDK.ItemDetailsActionDelete)
    }

    @MainActor
    func testDetailsMapsTheTextAndSwitchActions() throws {
        let title = try XCTUnwrap(Details.action(.setTitle("A")) as? SharedSDK.ItemDetailsActionSetTitle)
        XCTAssertEqual(title.title, "A")
        let description = try XCTUnwrap(
            Details.action(.setDescription("D")) as? SharedSDK.ItemDetailsActionSetDescription
        )
        XCTAssertEqual(description.text, "D")
        let place = try XCTUnwrap(Details.action(.setPlace("P")) as? SharedSDK.ItemDetailsActionSetPlace)
        XCTAssertEqual(place.text, "P")
        let flagged = try XCTUnwrap(
            Details.action(.setFlagged(true)) as? SharedSDK.ItemDetailsActionSetFlagged
        )
        XCTAssertTrue(flagged.flagged)
        let timed = try XCTUnwrap(Details.action(.setTimed(true)) as? SharedSDK.ItemDetailsActionSetTimed)
        XCTAssertTrue(timed.timed)
        let ended = try XCTUnwrap(Details.action(.setEnded(false)) as? SharedSDK.ItemDetailsActionSetEnded)
        XCTAssertFalse(ended.ended)
        let allDay = try XCTUnwrap(Details.action(.setAllDay(true)) as? SharedSDK.ItemDetailsActionSetAllDay)
        XCTAssertTrue(allDay.allDay)
        let repeats = try XCTUnwrap(
            Details.action(.setRepeat(.monthly)) as? SharedSDK.ItemDetailsActionSetRepeat
        )
        XCTAssertEqual(repeats.repeat, .monthly)
    }

    @MainActor
    func testDetailsMapsTheScheduleAndRelationActions() throws {
        let date = try XCTUnwrap(Details.action(.setDate("2026-10-16")) as? SharedSDK.ItemDetailsActionSetDate)
        XCTAssertEqual(date.date, "2026-10-16")
        let noDate = try XCTUnwrap(Details.action(.setDate(nil)) as? SharedSDK.ItemDetailsActionSetDate)
        XCTAssertNil(noDate.date)
        let from = try XCTUnwrap(Details.action(.setTimeFrom("09:00")) as? SharedSDK.ItemDetailsActionSetTimeFrom)
        XCTAssertEqual(from.time, "09:00")
        let end = try XCTUnwrap(Details.action(.setTimeTo("10:00")) as? SharedSDK.ItemDetailsActionSetTimeTo)
        XCTAssertEqual(end.time, "10:00")
        let project = try XCTUnwrap(Details.action(.selectProject("p1")) as? SharedSDK.ItemDetailsActionSelectProject)
        XCTAssertEqual(project.projectId, "p1")
        let search = try XCTUnwrap(Details.action(.searchProjects("par")) as? SharedSDK.ItemDetailsActionSearchProjects)
        XCTAssertEqual(search.text, "par")
        let noProject = try XCTUnwrap(Details.action(.selectProject(nil)) as? SharedSDK.ItemDetailsActionSelectProject)
        XCTAssertNil(noProject.projectId)
        let person = try XCTUnwrap(
            Details.action(.togglePerson("u1")) as? SharedSDK.ItemDetailsActionTogglePerson
        )
        XCTAssertEqual(person.personId, "u1")
        let file = try XCTUnwrap(Details.action(.removeFile("f1")) as? SharedSDK.ItemDetailsActionRemoveFile)
        XCTAssertEqual(file.fileId, "f1")
        let unlink = try XCTUnwrap(Details.action(.unlink(.project)) as? SharedSDK.ItemDetailsActionUnlink)
        XCTAssertEqual(unlink.value, .project)
        let relink = try XCTUnwrap(Details.action(.relink(.people)) as? SharedSDK.ItemDetailsActionRelink)
        XCTAssertEqual(relink.value, .people)
    }

    @MainActor
    func testDetailsMapsTheAttendanceAnswer() throws {
        let replies: [(CoreKit.AttendanceReply, SharedSDK.AttendanceReply)] = [
            (.accept, .accept), (.tentative, .tentative), (.decline, .decline)
        ]
        for (native, shared) in replies {
            for onlyOccurrence in [true, false] {
                let action = try XCTUnwrap(
                    Details.action(.answerAttendance(native, onlyOccurrence: onlyOccurrence))
                        as? SharedSDK.ItemDetailsActionAnswerAttendance
                )
                XCTAssertEqual(action.reply, shared)
                XCTAssertEqual(action.onlyOccurrence, onlyOccurrence)
            }
        }
    }

    @MainActor
    func testDetailsMapRepeatingAndDeleteFollowing() {
        XCTAssertTrue(Details.state(detailsState(.content, kind: .event, repeating: true)).repeating)
        XCTAssertFalse(Details.state(detailsState(.content)).repeating)
        XCTAssertTrue(Details.action(.deleteFollowing) is SharedSDK.ItemDetailsActionDeleteFollowing)
    }

    @MainActor
    func testDetailsMapsTheDeletedEffect() {
        XCTAssertEqual(Details.effect(SharedSDK.ItemDetailsEffectDeleted.shared), .deleted)
    }
}

// MARK: - Typed over
extension SharedDetailsMappingTests {

    @MainActor
    func testDetailsMapsTheTextAFieldShowedWhenTypingBegan() throws {
        for shown in [nil, "Old"] {
            let title = Details.action(.setTitle("A", shown: shown))
            XCTAssertEqual(try XCTUnwrap(title as? SharedSDK.ItemDetailsActionSetTitle).shown, shown)
            let description = Details.action(.setDescription("A", shown: shown))
            XCTAssertEqual(try XCTUnwrap(description as? SharedSDK.ItemDetailsActionSetDescription).shown, shown)
            let place = Details.action(.setPlace("A", shown: shown))
            XCTAssertEqual(try XCTUnwrap(place as? SharedSDK.ItemDetailsActionSetPlace).shown, shown)
            let url = Details.action(.setUrl("A", shown: shown))
            XCTAssertEqual(try XCTUnwrap(url as? SharedSDK.ItemDetailsActionSetUrl).shown, shown)
        }
    }
}

// MARK: - Reminder
extension SharedDetailsMappingTests {

    @MainActor
    func testDetailsMapAndSendEveryWayATaskReminds() throws {
        typealias Pair = (SharedSDK.TaskReminder, CoreKit.TaskReminder)
        let pairs: [Pair] = [(.off, .off), (.notification, .notification), (.alarm, .alarm)]
        for (shared, expected) in pairs {
            XCTAssertEqual(Details.state(detailsState(.content, reminder: shared)).reminder, expected)
            let sent = Details.action(.setReminder(expected))
            let action = try XCTUnwrap(sent as? SharedSDK.ItemDetailsActionSetReminder)
            XCTAssertEqual(action.reminder, shared)
        }
    }
}

// MARK: - Series
extension SharedDetailsMappingTests {

    @MainActor
    func testDetailsMapsWhatLocksTheRepeatRule() {
        XCTAssertEqual(Details.state(detailsState(.content, repeat: .weekly, done: true)).repeatLock, .done)
        XCTAssertEqual(Details.state(detailsState(.content, repeat: .weekly, skipped: true)).repeatLock, .skipped)
        XCTAssertEqual(Details.state(detailsState(.content, repeat: .weekly, missed: true)).repeatLock, .missed)
        XCTAssertNil(Details.state(detailsState(.content, repeat: .weekly)).repeatLock)
        XCTAssertTrue(Details.state(detailsState(.content, repeat: .weekly, readOnly: true)).takesHabitSwitch)
        XCTAssertFalse(Details.state(detailsState(.content, readOnly: true)).takesHabitSwitch)
        XCTAssertEqual(Details.state(detailsState(.content, repeat: .weekly)).repeatRevision, 3)
        XCTAssertNil(Details.state(detailsState(.content, done: true)).repeatLock)
    }

    @MainActor
    func testDetailsMapTheIdTheItemIsStoredUnder() {
        for id in ["t1", nil] {
            XCTAssertEqual(Details.state(detailsState(.content, storedId: id)).storedId, id)
        }
    }

    @MainActor
    func testDetailsMapWhatOnlyAnEventHas() throws {
        let state = Details.state(detailsState(.content, kind: .event, alertMinutes: 15, travelMinutes: 30))
        XCTAssertEqual(state.calendar, CoreKit.EntityRef(id: "k1", title: "Práce", color: "#007AFF"))
        XCTAssertEqual([state.alertMinutes, state.travelMinutes], [15, 30])
        XCTAssertEqual(state.url, "https://example.test")
        let start = Details.action(.setStart(date: "2026-10-16", time: "10:00")) as? SharedSDK.ItemDetailsActionSetStart
        XCTAssertEqual([start?.date, start?.time], ["2026-10-16", "10:00"])
        let end = Details.action(.setEnd(date: "2026-10-17", time: nil)) as? SharedSDK.ItemDetailsActionSetEnd
        XCTAssertEqual([end?.date, end?.time], ["2026-10-17", nil])
        let time = Details.action(.setEnd(date: nil, time: "01:00")) as? SharedSDK.ItemDetailsActionSetEnd
        XCTAssertEqual([time?.date, time?.time], [nil, "01:00"])
        XCTAssertEqual((Details.action(.setAlert(5)) as? SharedSDK.ItemDetailsActionSetAlert)?.minutes, 5)
        XCTAssertNil(try XCTUnwrap(Details.action(.setAlert(nil)) as? SharedSDK.ItemDetailsActionSetAlert).minutes)
        XCTAssertEqual((Details.action(.setTravel(60)) as? SharedSDK.ItemDetailsActionSetTravel)?.minutes, 60)
        XCTAssertNil(try XCTUnwrap(Details.action(.setTravel(nil)) as? SharedSDK.ItemDetailsActionSetTravel).minutes)
        XCTAssertEqual((Details.action(.setUrl("u")) as? SharedSDK.ItemDetailsActionSetUrl)?.url, "u")
        XCTAssertEqual(
            (Details.action(.selectCalendar("k2")) as? SharedSDK.ItemDetailsActionSelectCalendar)?.calendarId, "k2"
        )
    }

    @MainActor
    func testDetailsMapTheSeriesEndAndTheScopeQuestion() throws {
        let asked = Details.state(detailsState(.content, kind: .event, seriesEnd: "2026-12-16", askingScope: true))
        XCTAssertEqual(asked.seriesEnd, "2026-12-16")
        XCTAssertTrue(asked.askingScope)
        let plain = Details.state(detailsState(.content))
        XCTAssertNil(plain.seriesEnd)
        XCTAssertFalse(plain.askingScope)
        let end = try XCTUnwrap(Details.action(.setSeriesEnd("2026-12-16")) as? SharedSDK.ItemDetailsActionSetSeriesEnd)
        XCTAssertEqual(end.date, "2026-12-16")
        let never = try XCTUnwrap(Details.action(.setSeriesEnd(nil)) as? SharedSDK.ItemDetailsActionSetSeriesEnd)
        XCTAssertNil(never.date)
        let future = try XCTUnwrap(
            Details.action(.applyScope(.futureEvents)) as? SharedSDK.ItemDetailsActionApplyScope
        )
        XCTAssertEqual(future.scope, .futureEvents)
        let this = try XCTUnwrap(Details.action(.applyScope(.thisEvent)) as? SharedSDK.ItemDetailsActionApplyScope)
        XCTAssertEqual(this.scope, .thisEvent)
        XCTAssertTrue(Details.action(.cancelScope) is SharedSDK.ItemDetailsActionCancelScope)
    }
}
