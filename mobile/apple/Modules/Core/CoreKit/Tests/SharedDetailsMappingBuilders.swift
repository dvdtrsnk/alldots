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
        skipped: Bool = false,
        missed: Bool = false,
        history: [SharedSDK.ItemHistoryEntry] = [],
        choices: SharedSDK.ChoicesPhase = .idle,
        projectChoices: [SharedSDK.ProjectRef] = [],
        projectSearch: String = "",
        personChoices: [SharedSDK.EntityRef] = [],
        notice: SharedSDK.FailureKind? = nil,
        attendance: SharedSDK.ItemAttendance? = nil,
        sentAnswer: SharedSDK.AttendanceReply? = nil,
        repeating: Bool = false,
        seriesEnd: String? = nil,
        askingScope: Bool = false,
        inSpace: Bool = false,
        readOnly: Bool = false,
        assignees: [SharedSDK.MemberView] = [],
        attribution: SharedSDK.Attribution? = nil
    ) -> SharedSDK.ItemDetailsState {
        SharedSDK.ItemDetailsState(
            phase: phase,
            failure: failure,
            kind: kind,
            title: title,
            done: false,
            skipped: skipped,
            missed: missed,
            history: history,
            description: description,
            place: place,
            flagged: flagged,
            reminder: reminder,
            date: date,
            endDate: endDate,
            timeFrom: timeFrom,
            timeTo: timeTo,
            allDay: allDay,
            lengthMinutes: lengthMinutes.map { KotlinInt(int: $0) },
            repeat: repeats,
            repeatRule: nil,
            seriesEnd: seriesEnd,
            canSkipOccurrence: false,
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
            personChoices: personChoices,
            notice: notice,
            attendance: attendance,
            repeating: repeating,
            askingScope: askingScope,
            sentAnswer: sentAnswer,
            canTrackHabit: true, habit: true, habitSaving: false,
            inSpace: inSpace,
            readOnly: readOnly,
            assignees: assignees,
            attribution: attribution
        )
    }
}
