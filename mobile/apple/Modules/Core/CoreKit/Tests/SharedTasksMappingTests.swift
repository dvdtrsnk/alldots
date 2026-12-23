import SharedSDK
import XCTest

@testable import CoreKit

private typealias Tasks = SharedTasksScreenModel

/// Checks every branch of the Tasks bridge's mappings between Kotlin and Swift values with Kotlin values built here.
/// Both modules declare most of these type names, so each is qualified with its module.
final class SharedTasksMappingTests: XCTestCase {

    // MARK: - Tasks state
    @MainActor
    func testTasksMapsEveryPhase() {
        XCTAssertEqual(Tasks.state(tasksState(.loading)).phase, .loading)
        XCTAssertEqual(Tasks.state(tasksState(.content)).phase, .content)
        XCTAssertEqual(Tasks.state(tasksState(.error, failure: .unauthorized)).phase, .failure(.unauthorized))
        XCTAssertEqual(Tasks.state(tasksState(.error)).phase, .failure(nil))
    }

    @MainActor
    func testTasksMapsWhetherTheyAreInASpaceAndWhetherTheMemberCanOnlyRead() {
        let flags = [(false, false), (true, false), (true, true)]
        for (inSpace, readOnly) in flags {
            let state = Tasks.state(tasksState(.content, inSpace: inSpace, readOnly: readOnly))
            XCTAssertEqual(state.inSpace, inSpace)
            XCTAssertEqual(state.readOnly, readOnly)
        }
    }

    @MainActor
    func testTasksMapsTheFilterTheCountsAndTheNotice() {
        let state = Tasks.state(
            tasksState(
                .content,
                tab: .planned,
                hideDone: true,
                projectId: "p1",
                flaggedOnly: true,
                openCount: 4,
                matchesNothing: true,
                notice: .rejected
            )
        )
        XCTAssertEqual(state.tab, .planned)
        XCTAssertTrue(state.hideDone)
        XCTAssertEqual(state.projectId, "p1")
        XCTAssertTrue(state.flaggedOnly)
        XCTAssertTrue(state.filterActive)
        XCTAssertEqual(state.openCount, 4)
        XCTAssertEqual(state.projectAllCount, 8)
        XCTAssertTrue(state.matchesNothing)
        XCTAssertEqual(state.notice, .rejected)
        let plain = Tasks.state(tasksState(.content))
        XCTAssertFalse(plain.filterActive)
        XCTAssertNil(plain.notice)
        XCTAssertNil(plain.deleted)
        let gone = SharedSDK.DeletedTask(id: "t1", title: "Nákup", count: 3)
        let deleted = Tasks.state(tasksState(.content, deleted: gone))
        XCTAssertEqual(deleted.deleted, CoreKit.DeletedTask(id: "t1", title: "Nákup", count: 3))
    }

    @MainActor
    func testTasksTakesFilterActiveFromTheKotlinState() {
        XCTAssertTrue(Tasks.state(tasksState(.content, flaggedOnly: true)).filterActive)
        let habits = Tasks.state(tasksState(.content, habitsOnly: true))
        XCTAssertTrue(habits.habitsOnly)
        XCTAssertTrue(habits.filterActive)
        XCTAssertFalse(Tasks.state(tasksState(.content)).habitsOnly)
        XCTAssertFalse(Tasks.state(tasksState(.content)).habitsEnabled)
        XCTAssertTrue(Tasks.state(tasksState(.content, habitsEnabled: true)).habitsEnabled)
        XCTAssertTrue(Tasks.state(tasksState(.content, projectId: "p1")).filterActive)
        XCTAssertFalse(Tasks.state(tasksState(.content)).filterActive)
    }

    @MainActor
    func testTasksMapsTheSearchTheSwitchingTabTheSavingAndTheDayOfANewTask() {
        let state = Tasks.state(
            tasksState(.content, search: "umýt", switching: true, newTaskDate: "2026-10-16", saving: true)
        )
        XCTAssertEqual(state.search, "umýt")
        XCTAssertTrue(state.switching)
        XCTAssertTrue(state.saving)
        XCTAssertEqual(state.newTaskDate, "2026-10-16")
        let plain = Tasks.state(tasksState(.content))
        XCTAssertEqual(plain.search, "")
        XCTAssertFalse(plain.switching)
        XCTAssertFalse(plain.saving)
        XCTAssertNil(plain.newTaskDate)
    }

    @MainActor
    func testTasksMapsEveryTab() {
        let tabs: [(SharedSDK.TasksTab, CoreKit.TasksTab)] = [
            (.today, .today), (.planned, .planned), (.all, .all), (.assignedToMe, .assignedToMe)
        ]
        for (shared, native) in tabs {
            XCTAssertEqual(Tasks.state(tasksState(.content, tab: shared)).tab, native)
            XCTAssertEqual(native.shared, shared)
        }
    }

    @MainActor
    func testTasksMapsEveryGroupKindAndTheRows() {
        let kinds: [(SharedSDK.TaskSectionKind, CoreKit.TaskSectionKind)] = [
            (.late, .late), (.today, .today), (.tomorrow, .tomorrow), (.week, .week), (.later, .later), (.none, .noDate)
        ]
        let groups = kinds.map { SharedSDK.TaskGroup(kind: $0.0, rows: []) }
        let state = Tasks.state(tasksState(.content, groups: groups))
        XCTAssertEqual(state.groups.map(\.kind), kinds.map(\.1))

        let row = fullKotlinRow()
        let mapped = Tasks.state(
            tasksState(.content, groups: [SharedSDK.TaskGroup(kind: .today, rows: [row])])
        ).groups[0].rows[0]
        XCTAssertEqual(
            mapped,
            CoreKit.TaskRow(
                id: "t1",
                title: "Odeslat fakturu",
                notes: "Dvě věty.",
                done: true,
                flagged: true,
                date: "2026-10-16",
                timeFrom: "14:00",
                timeTo: "15:30",
                movedFrom: "2026-10-13",
                projectId: "p-acc",
                projectTitle: "Účetnictví",
                repeats: .daily,
                habit: true,
                overdue: true,
                missed: true,
                skipped: true,
                depth: 2,
                parentTrail: ["Finance", "Faktury"],
                hasSubtasks: true,
                canIndent: true,
                nestTargets: ["t2"],
                canOutdent: true
            )
        )
    }

    @MainActor
    func testTasksMapsATaskOfASubprojectWithItsChipAndTheOwnOnesWithout() {
        let row = { (fromSubproject: Bool) in
            SharedSDK.TaskRow(
                id: "t1",
                title: "Paint the wall",
                notes: "",
                done: false,
                flagged: false,
                date: nil,
                timeFrom: nil,
                timeTo: nil,
                movedFrom: nil,
                projectId: "p-paint",
                projectTitle: "Painting",
                projectColor: "#34C759",
                repeat: .none,
                repeatRule: nil,
                habit: false,
                overdue: false,
                missed: false,
                skipped: false,
                fromSubproject: fromSubproject,
                depth: 0,
                parentTrail: [],
                hasSubtasks: false,
                spaceId: nil,
                readOnly: false,
                canDelete: true,
                canIndent: false,
                nestTargets: [],
                canOutdent: false
            )
        }
        let map = { (fromSubproject: Bool) in
            Tasks.state(
                self.tasksState(
                    .content,
                    groups: [SharedSDK.TaskGroup(kind: .today, rows: [row(fromSubproject)])]
                )
            ).groups[0].rows[0]
        }
        XCTAssertTrue(map(true).fromSubproject)
        XCTAssertEqual(map(true).projectTitle, "Painting")
        XCTAssertFalse(map(false).fromSubproject)
    }

    @MainActor
    func testTasksMapsTheTasksOfEachSpaceAndTheSpacesThatDidNotAnswer() {
        let row = { (id: String, spaceId: String, readOnly: Bool) in
            SharedSDK.TaskRow(
                id: id, title: "Water", notes: "", done: false, flagged: false, date: "2026-10-16", timeFrom: nil,
                timeTo: nil, movedFrom: nil, projectId: nil, projectTitle: nil, projectColor: nil, repeat: .none,
                repeatRule: nil, habit: false, overdue: false, missed: false, skipped: false, fromSubproject: false,
                depth: 0, parentTrail: [], hasSubtasks: false, spaceId: spaceId, readOnly: readOnly, canDelete: false,
                canIndent: false, nestTargets: [], canOutdent: false
            )
        }
        let state = Tasks.state(
            tasksState(
                .content,
                spaceGroups: [
                    SharedSDK.SpaceTaskGroup(
                        spaceId: "s1", spaceName: "Family", readOnly: false, rows: [row("t1", "s1", false)]
                    ),
                    SharedSDK.SpaceTaskGroup(
                        spaceId: "s2", spaceName: "Team", readOnly: true, rows: [row("t2", "s2", true)]
                    )
                ],
                unavailableSpaces: ["Club"]
            )
        )
        XCTAssertEqual(state.spaceGroups.map(\.spaceId), ["s1", "s2"])
        XCTAssertEqual(state.spaceGroups.map(\.spaceName), ["Family", "Team"])
        XCTAssertEqual(state.spaceGroups.map(\.readOnly), [false, true])
        XCTAssertEqual(state.spaceGroups.flatMap(\.rows).map(\.spaceId), ["s1", "s2"])
        XCTAssertEqual(state.spaceGroups.flatMap(\.rows).map(\.readOnly), [false, true])
        XCTAssertEqual(state.spaceGroups.flatMap(\.rows).map(\.canDelete), [false, false])
        XCTAssertEqual(state.unavailableSpaces, ["Club"])
        XCTAssertEqual(Tasks.state(tasksState(.content)).spaceGroups, [])
        let personal = Tasks.state(
            tasksState(.content, groups: [SharedSDK.TaskGroup(kind: .today, rows: [fullKotlinRow()])])
        )
        XCTAssertNil(personal.groups[0].rows[0].spaceId)
        XCTAssertTrue(personal.groups[0].rows[0].canDelete)
    }

    @MainActor
    func testTasksMapsWhetherTheListHoldsTheSubprojects() {
        XCTAssertTrue(Tasks.state(tasksState(.content)).includeSubprojects)
        XCTAssertFalse(Tasks.state(tasksState(.content, includeSubprojects: false)).includeSubprojects)
    }

    @MainActor
    func testTasksMapsTheFilterOptions() {
        let state = Tasks.state(
            tasksState(
                .content,
                projectOptions: [
                    SharedSDK.TaskFilterOption(
                        id: "p1", title: "iOS", color: "#007AFF", count: 2, ancestors: ["Agency"]
                    )
                ]
            )
        )
        let option = CoreKit.TaskFilterOption(
            id: "p1", title: "iOS", color: "#007AFF", count: 2, ancestors: ["Agency"]
        )
        XCTAssertEqual(state.projectOptions, [option])
        XCTAssertEqual(state.projectOptions.first?.path, ["Agency", "iOS"])
    }

    // MARK: - Today
    func testIsoDayWritesAndReadsDaysInTheCalendarOfTheDevice() throws {
        let date = try XCTUnwrap(IsoDay.date(from: "2026-10-16"))
        XCTAssertEqual(IsoDay.string(from: date), "2026-10-16")
        XCTAssertEqual(IsoDay.string(from: try XCTUnwrap(IsoDay.date(from: "2024-02-29"))), "2024-02-29")
        XCTAssertNil(IsoDay.date(from: "tomorrow"))
        XCTAssertNil(IsoDay.date(from: "2026-10"))
        XCTAssertEqual(IsoDay.today().count, 10)
    }
}

// MARK: - Builders
private extension SharedTasksMappingTests {

    /// A Kotlin row with every field set.
    func fullKotlinRow() -> SharedSDK.TaskRow {
        SharedSDK.TaskRow(
            id: "t1",
            title: "Odeslat fakturu",
            notes: "Dvě věty.",
            done: true,
            flagged: true,
            date: "2026-10-16",
            timeFrom: "14:00",
            timeTo: "15:30",
            movedFrom: "2026-10-13",
            projectId: "p-acc",
            projectTitle: "Účetnictví",
            projectColor: nil,
            repeat: .daily,
            repeatRule: nil,
            habit: true,
            overdue: true,
            missed: true,
            skipped: true,
            fromSubproject: false,
            depth: 2,
            parentTrail: ["Finance", "Faktury"],
            hasSubtasks: true,
            spaceId: nil,
            readOnly: false,
            canDelete: true,
            canIndent: true,
            nestTargets: ["t2"],
            canOutdent: true
        )
    }

    func tasksState(
        _ phase: SharedSDK.TasksPhase,
        failure: SharedSDK.FailureKind? = nil,
        tab: SharedSDK.TasksTab = .today,
        hideDone: Bool = false,
        projectId: String? = nil,
        flaggedOnly: Bool = false,
        habitsOnly: Bool = false,
        habitsEnabled: Bool = false,
        includeSubprojects: Bool = true,
        search: String = "",
        switching: Bool = false,
        newTaskDate: String? = nil,
        saving: Bool = false,
        groups: [SharedSDK.TaskGroup] = [],
        spaceGroups: [SharedSDK.SpaceTaskGroup] = [],
        unavailableSpaces: [String] = [],
        openCount: Int32 = 0,
        projectOptions: [SharedSDK.TaskFilterOption] = [],
        matchesNothing: Bool = false,
        notice: SharedSDK.FailureKind? = nil,
        deleted: SharedSDK.DeletedTask? = nil,
        inSpace: Bool = false,
        readOnly: Bool = false
    ) -> SharedSDK.TasksState {
        SharedSDK.TasksState(
            phase: phase,
            failure: failure,
            tab: tab,
            hideDone: hideDone,
            projectId: projectId,
            flaggedOnly: flaggedOnly,
            habitsOnly: habitsOnly,
            habitsEnabled: habitsEnabled,
            includeSubprojects: includeSubprojects,
            search: search,
            switching: switching,
            newTaskDate: newTaskDate,
            saving: saving,
            groups: groups,
            spaceGroups: spaceGroups,
            unavailableSpaces: unavailableSpaces,
            openCount: openCount,
            projectOptions: projectOptions,
            projectAllCount: 8,
            matchesNothing: matchesNothing,
            notice: notice,
            deleted: deleted,
            inSpace: inSpace,
            readOnly: readOnly
        )
    }
}
