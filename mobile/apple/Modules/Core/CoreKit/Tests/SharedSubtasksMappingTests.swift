import SharedSDK
import XCTest

@testable import CoreKit

/// Checks the mappings of the subtasks of a task's details, of an event's span and the search of a project by its path.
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

    @MainActor
    func testTheEditsOfAnEventsSpanReachTheSharedOnes() {
        let day = SharedItemDetailsScreenModel.action(.setEventDay("2026-10-17"))
        XCTAssertEqual((day as? SharedSDK.ItemDetailsActionSetEventDay)?.date, "2026-10-17")
        let lastDay = SharedItemDetailsScreenModel.action(.setEventLastDay("2026-10-18"))
        XCTAssertEqual((lastDay as? SharedSDK.ItemDetailsActionSetEventLastDay)?.date, "2026-10-18")
        let start = SharedItemDetailsScreenModel.action(.setEventStart("22:00"))
        XCTAssertEqual((start as? SharedSDK.ItemDetailsActionSetEventStart)?.time, "22:00")
        let end = SharedItemDetailsScreenModel.action(.setEventEnd("01:00"))
        XCTAssertEqual((end as? SharedSDK.ItemDetailsActionSetEventEnd)?.time, "01:00")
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
            seriesEnd: nil, canSkipOccurrence: false, project: nil, people: [], files: [], hostEvents: [],
            company: nil, projectLink: nil, peopleLink: nil, choices: .idle, projectChoices: [], projectSearch: "",
            personChoices: [], notice: nil, attendance: nil, repeating: false, askingScope: false, sentAnswer: nil,
            canTrackHabit: false, habit: false, habitSaving: false,
            parent: parent, canHaveSubtasks: true, subtasks: subtasks
        )
    }
}
