import SharedSDK
import XCTest

@testable import CoreKit

private typealias Details = SharedItemDetailsScreenModel

/// The Kotlin Podrobnosti state the mapping tests map, and the tests of a space.
extension SharedDetailsMappingTests {

    @MainActor
    func testDetailsMapsWhetherItIsInASpaceAndWhetherTheMemberCanOnlyRead() {
        let flags = [(false, false), (true, false), (true, true)]
        for (inSpace, readOnly) in flags {
            let state = Details.state(detailsState(.content, inSpace: inSpace, readOnly: readOnly))
            XCTAssertEqual(state.inSpace, inSpace)
            XCTAssertEqual(state.readOnly, readOnly)
        }
    }

    @MainActor
    func testDetailsMapsWhetherTheOwnValuesCoverTheSeries() {
        for covers in [false, true] {
            let state = Details.state(detailsState(.content, inSpace: true, readOnly: true, ownValuesOfSeries: covers))
            XCTAssertEqual(state.ownValuesOfSeries, covers)
        }
    }

    @MainActor
    func testDetailsMapsTheAssigneesAndWhoCreatedAndLastChangedTheItem() {
        let plain = Details.state(detailsState(.content))
        XCTAssertEqual(plain.assignees, [])
        XCTAssertNil(plain.attribution)

        let shared = Details.state(
            detailsState(
                .content,
                assignees: [SharedSDK.MemberView(userId: "u1", name: "Eva", former: false)],
                attribution: SharedSDK.Attribution(
                    createdBy: SharedSDK.MemberView(userId: "u1", name: "Eva", former: false),
                    lastChangedBy: nil
                )
            )
        )
        XCTAssertEqual(shared.assignees, [MemberView(userId: "u1", name: "Eva", former: false)])
        XCTAssertEqual(
            shared.attribution,
            Attribution(createdBy: MemberView(userId: "u1", name: "Eva", former: false), lastChangedBy: nil)
        )
    }

    @MainActor
    func testDetailsMapsTheMembersOwnValuesOfAnEvent() {
        let plain = Details.state(detailsState(.content))
        XCTAssertNil(plain.alertMinutes)
        XCTAssertNil(plain.travelMinutes)
        XCTAssertNil(plain.response)
        XCTAssertEqual(plain.privateNote, "")

        let answers: [(SharedSDK.EventResponse, CoreKit.EventResponse)] = [
            (.accepted, .accepted), (.tentative, .tentative), (.declined, .declined)
        ]
        for (shared, native) in answers {
            let state = Details.state(
                detailsState(
                    .content,
                    kind: .event,
                    alertMinutes: 15,
                    travelMinutes: 30,
                    response: shared,
                    privateNote: "Bring the model"
                )
            )
            XCTAssertEqual(state.alertMinutes, 15)
            XCTAssertEqual(state.travelMinutes, 30)
            XCTAssertEqual(state.response, native)
            XCTAssertEqual(state.privateNote, "Bring the model")
        }
    }

    @MainActor
    func testDetailsActionsSendTheMembersOwnValues() throws {
        let alert = try XCTUnwrap(Details.action(.setAlert(10)) as? SharedSDK.ItemDetailsActionSetAlert)
        XCTAssertEqual(alert.minutes?.intValue, 10)
        let noAlert = try XCTUnwrap(Details.action(.setAlert(nil)) as? SharedSDK.ItemDetailsActionSetAlert)
        XCTAssertNil(noAlert.minutes)
        let travel = try XCTUnwrap(Details.action(.setTravel(45)) as? SharedSDK.ItemDetailsActionSetTravel)
        XCTAssertEqual(travel.minutes?.intValue, 45)
        let noTravel = try XCTUnwrap(Details.action(.setTravel(nil)) as? SharedSDK.ItemDetailsActionSetTravel)
        XCTAssertNil(noTravel.minutes)
        let answers: [(CoreKit.EventResponse, SharedSDK.EventResponse)] = [
            (.accepted, .accepted), (.tentative, .tentative), (.declined, .declined)
        ]
        for (native, shared) in answers {
            let sent = try XCTUnwrap(Details.action(.setResponse(native)) as? SharedSDK.ItemDetailsActionSetResponse)
            XCTAssertEqual(sent.response, shared)
        }
        let taken = try XCTUnwrap(Details.action(.setResponse(nil)) as? SharedSDK.ItemDetailsActionSetResponse)
        XCTAssertNil(taken.response)
        let note = try XCTUnwrap(Details.action(.setPrivateNote("Mine")) as? SharedSDK.ItemDetailsActionSetPrivateNote)
        XCTAssertEqual(note.text, "Mine")
    }

    @MainActor
    func testDetailsMapsWhetherAnItemOfASpaceIsInTheMembersDay() throws {
        XCTAssertNil(Details.state(detailsState(.content)).inMyDay)
        XCTAssertEqual(Details.state(detailsState(.content, inMyDay: true)).inMyDay, true)
        XCTAssertEqual(Details.state(detailsState(.content, inMyDay: false)).inMyDay, false)
        let enabled = try XCTUnwrap(Details.action(.setInMyDay(true)) as? SharedSDK.ItemDetailsActionSetInMyDay)
        XCTAssertTrue(enabled.on)
        let disabled = try XCTUnwrap(Details.action(.setInMyDay(false)) as? SharedSDK.ItemDetailsActionSetInMyDay)
        XCTAssertFalse(disabled.on)
    }

    @MainActor
    func testDetailsMapsTheOwnPeopleToChooseAndTheQuestionBeforeOneIsBrought() {
        let state = Details.state(
            detailsState(
                .content,
                ownPersonChoices: [SharedSDK.EntityRef(id: "o1", title: "Jana", color: nil)],
                bring: kotlinBringQuestion
            )
        )
        XCTAssertEqual(state.ownPersonChoices, [EntityRef(id: "o1", title: "Jana", color: nil)])
        XCTAssertEqual(state.bring, mappedBringQuestion)
    }

    func detailsState(
        _ phase: SharedSDK.ItemDetailsPhase,
        failure: SharedSDK.FailureKind? = nil,
        kind: SharedSDK.ItemKind = .task,
        title: String = "",
        description: String = "",
        place: String = "",
        flagged: Bool = false,
        reminder: SharedSDK.TaskReminder = .off,
        date: String? = nil,
        endDate: String? = nil,
        timeFrom: String? = nil,
        timeTo: String? = nil,
        allDay: Bool = false,
        lengthMinutes: Int32? = nil,
        repeat repeats: SharedSDK.TaskRepeat = .none,
        project: SharedSDK.ProjectRef? = nil,
        people: [SharedSDK.EntityRef] = [],
        files: [SharedSDK.EntityRef] = [],
        hostEvents: [SharedSDK.EntityRef] = [],
        company: SharedSDK.EntityRef? = nil,
        projectLink: SharedSDK.ValueLink? = nil,
        peopleLink: SharedSDK.ValueLink? = nil,
        done: Bool = false,
        skipped: Bool = false,
        missed: Bool = false,
        history: [SharedSDK.ItemHistoryEntry] = [],
        choices: SharedSDK.ChoicesPhase = .idle,
        projectChoices: [SharedSDK.ProjectRef] = [],
        projectSearch: String = "",
        personChoices: [SharedSDK.EntityRef] = [],
        ownPersonChoices: [SharedSDK.EntityRef] = [],
        bring: SharedSDK.BringQuestion? = nil,
        notice: SharedSDK.Failed? = nil,
        attendance: SharedSDK.ItemAttendance? = nil,
        sentAnswer: SharedSDK.AttendanceReply? = nil,
        repeating: Bool = false,
        seriesEnd: String? = nil,
        askingScope: Bool = false,
        inSpace: Bool = false,
        readOnly: Bool = false,
        ownValuesOfSeries: Bool = false,
        assignees: [SharedSDK.MemberView] = [],
        attribution: SharedSDK.Attribution? = nil,
        alertMinutes: Int32? = nil,
        travelMinutes: Int32? = nil,
        response: SharedSDK.EventResponse? = nil,
        privateNote: String = "",
        inMyDay: Bool? = nil,
        canShare: Bool = false,
        shareSpaces: [SharedSDK.ShareSpace] = [],
        shareProjectsSpaceId: String? = nil,
        shareProjects: [SharedSDK.ProjectRef] = [],
        shareProjectsPhase: SharedSDK.ChoicesPhase = .idle,
        sharing: Bool = false,
        shareRefusal: SharedSDK.EventShareRefusal? = nil,
        mergeProposals: [SharedSDK.ItemMergeProposal] = [],
        merging: Bool = false,
        mergeRefusal: SharedSDK.EventMergeRefusal? = nil,
        bindings: [SharedSDK.ItemBinding] = [],
        bindingEnded: Bool = false,
        responseGoesToCalendar: Bool = false,
        cancelled: Bool = false,
        bindingReadOnly: Bool = false,
        bindingRefused: Bool = false,
        calendarLock: SharedSDK.EventLock? = nil,
        refusal: SharedSDK.LockRefusal? = nil,
        timezone: String? = nil,
        offersReminder: Bool = true,
        working: Bool = false
    ) -> SharedSDK.ItemDetailsState {
        SharedSDK.ItemDetailsState(
            phase: phase, failure: failure,
            kind: kind, title: title,
            done: done,
            skipped: skipped,
            missed: missed,
            history: history,
            description: description,
            place: place,
            flagged: flagged,
            reminder: reminder,
            date: date, endDate: endDate,
            timeFrom: timeFrom, timeTo: timeTo,
            allDay: allDay,
            lengthMinutes: lengthMinutes.map { KotlinInt(int: $0) },
            repeat: repeats,
            repeatRule: nil, repeatRevision: 3, seriesEnd: seriesEnd, canSkipOccurrence: false,
            project: project,
            people: people,
            files: files,
            hostEvents: hostEvents,
            company: company,
            projectLink: projectLink,
            peopleLink: peopleLink,
            choices: choices,
            projectChoices: projectChoices,
            projectSearch: projectSearch,
            personChoices: personChoices, ownPersonChoices: ownPersonChoices, bring: bring,
            notice: notice,
            attendance: attendance,
            repeating: repeating, askingScope: askingScope,
            sentAnswer: sentAnswer,
            canTrackHabit: true, habit: true, habitSaving: false,
            parent: nil, canHaveSubtasks: false, subtasks: [],
            calendar: SharedSDK.EntityRef(id: "k1", title: "Práce", color: "#007AFF"),
            alertMinutes: alertMinutes.map { KotlinInt(int: $0) },
            travelMinutes: travelMinutes.map { KotlinInt(int: $0) },
            url: "https://example.test", saving: true,
            inSpace: inSpace, readOnly: readOnly, ownValuesOfSeries: ownValuesOfSeries,
            assignees: assignees,
            attribution: attribution,
            response: response,
            privateNote: privateNote,
            inMyDay: inMyDay.map { KotlinBoolean(bool: $0) },
            canShare: canShare, shareSpaces: shareSpaces, shareProjectsSpaceId: shareProjectsSpaceId,
            shareProjects: shareProjects, shareProjectsPhase: shareProjectsPhase, sharing: sharing,
            shareRefusal: shareRefusal, mergeProposals: mergeProposals, merging: merging, mergeRefusal: mergeRefusal,
            bindings: bindings, bindingEnded: bindingEnded, responseGoesToCalendar: responseGoesToCalendar,
            cancelled: cancelled, bindingReadOnly: bindingReadOnly, calendarLock: calendarLock,
            bindingRefused: bindingRefused, refusal: refusal, timezone: timezone,
            offersReminder: offersReminder,
            move: SharedSDK.ItemMoveView(
                offer: nil, working: working, preparing: false, refusal: nil, failure: nil, events: []
            )
        )
    }
}
