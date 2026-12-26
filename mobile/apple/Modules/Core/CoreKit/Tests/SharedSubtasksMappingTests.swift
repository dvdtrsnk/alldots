import SharedSDK
import XCTest

@testable import CoreKit

/// Checks the mappings of the subtasks of a task's details and the search of a project by its path.
final class SharedSubtasksMappingTests: XCTestCase {

    @MainActor
    func testTheTaskAboveAndTheTasksBelowAreMapped() {
        let row = SharedSDK.SubtaskRow(
            id: "s1", title: "Koupit barvu", done: true, skipped: false, date: "2026-12-21", depth: 1
        )
        let state = SharedItemDetailsScreenModel.state(details(
            parent: SharedSDK.EntityRef(id: "p", title: "Vymalovat", color: nil), subtasks: [row]
        ))
        XCTAssertEqual(state.parent, CoreKit.EntityRef(id: "p", title: "Vymalovat"))
        XCTAssertTrue(state.canHaveSubtasks)
        XCTAssertEqual(state.subtasks, [
            CoreKit.SubtaskRow(id: "s1", title: "Koupit barvu", done: true, date: "2026-12-21", depth: 1)
        ])
    }

    @MainActor
    func testTheSubtaskActionsReachTheSharedOnes() throws {
        XCTAssertTrue(SharedItemDetailsScreenModel.action(.loadSubtasks) is SharedSDK.ItemDetailsActionLoadSubtasks)
        let add = SharedItemDetailsScreenModel.action(.addSubtask("Nový"))
        XCTAssertEqual(try XCTUnwrap(add as? SharedSDK.ItemDetailsActionAddSubtask).title, "Nový")
        let toggle = SharedItemDetailsScreenModel.action(.toggleSubtask(taskId: "s1"))
        XCTAssertEqual(try XCTUnwrap(toggle as? SharedSDK.ItemDetailsActionToggleSubtask).taskId, "s1")
    }

    func testAProjectIsFoundByItsNameAndByANameAboveIt() {
        let path = ["Rekonstrukce bytu", "Kuchyň"]
        XCTAssertTrue(ProjectPath.matches(path, search: "KUCHYŇ"))
        XCTAssertTrue(ProjectPath.matches(path, search: "Rekon"))
        XCTAssertTrue(ProjectPath.matches(path, search: ""))
        XCTAssertFalse(ProjectPath.matches(path, search: "zahrada"))
    }

    // MARK: - Private
    private func details(parent: SharedSDK.EntityRef?, subtasks: [SharedSDK.SubtaskRow]) -> SharedSDK.ItemDetailsState {
        SharedSDK.ItemDetailsState(
            phase: .content, failure: nil, kind: .task, title: "", done: false, skipped: false, missed: false,
            history: [], description: "", place: "", flagged: false, reminder: .off, date: nil, endDate: nil,
            timeFrom: nil, timeTo: nil, allDay: false, lengthMinutes: nil, repeat: .none, repeatRule: nil,
            repeatRevision: 0, seriesEnd: nil, canSkipOccurrence: false, project: nil, people: [], files: [],
            hostEvents: [], company: nil, projectLink: nil, peopleLink: nil, choices: .idle, projectChoices: [],
            projectSearch: "", personChoices: [], ownPersonChoices: [], bring: nil, notice: nil, attendance: nil, repeating: false, askingScope: false,
            sentAnswer: nil, canTrackHabit: false, habit: false, habitSaving: false,
            parent: parent, canHaveSubtasks: true, subtasks: subtasks, calendar: nil,
            alertMinutes: nil, travelMinutes: nil, url: "", saving: false,
            inSpace: false, readOnly: false, ownValuesOfSeries: false, assignees: [], attribution: nil,
            response: nil, privateNote: "", inMyDay: nil, canShare: false,
            shareSpaces: [], shareProjectsSpaceId: nil, shareProjects: [], shareProjectsPhase: .idle, sharing: false,
            shareRefusal: nil, mergeProposals: [], merging: false, mergeRefusal: nil, bindings: [],
            bindingEnded: false, responseGoesToCalendar: false, cancelled: false, bindingReadOnly: false,
            calendarLock: nil, bindingRefused: false, refusal: nil, timezone: nil, offersReminder: true,
            move: SharedSDK.ItemMoveView(
                offer: nil, working: false, preparing: false, refusal: nil, failure: nil, events: []
            )
        )
    }
}
