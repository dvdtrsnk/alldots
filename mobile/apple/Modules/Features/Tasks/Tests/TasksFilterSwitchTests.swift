import CoreKit
import XCTest

@testable import DesignSystem
@testable import TasksFeature

/// "Only this project" in the Tasks filter is on while the chosen project does not stand for its subprojects.
final class TasksFilterSwitchTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testTheSwitchIsOffWhileTheProjectStandsForItsSubprojects() {
        let state = TasksState(phase: .content, includeSubprojects: true)
        XCTAssertFalse(TasksFilterMenu.ownItemsOnly(of: state, send: { _ in }).wrappedValue)
    }

    @MainActor
    func testTheSwitchIsOnWhenTheProjectStandsForItselfAlone() {
        let state = TasksState(phase: .content, includeSubprojects: false)
        XCTAssertTrue(TasksFilterMenu.ownItemsOnly(of: state, send: { _ in }).wrappedValue)
    }

    @MainActor
    func testTurningTheSwitchOnLeavesTheSubprojectsOut() {
        var sent: [TasksAction] = []
        let state = TasksState(phase: .content, includeSubprojects: true)
        TasksFilterMenu.ownItemsOnly(of: state, send: { sent.append($0) }).wrappedValue = true
        XCTAssertEqual(sent, [.setIncludeSubprojects(false)])
    }

    @MainActor
    func testTurningTheSwitchOffCountsTheSubprojectsAgain() {
        var sent: [TasksAction] = []
        let state = TasksState(phase: .content, includeSubprojects: false)
        TasksFilterMenu.ownItemsOnly(of: state, send: { sent.append($0) }).wrappedValue = false
        XCTAssertEqual(sent, [.setIncludeSubprojects(true)])
    }
}

/// The entry "Assigned to me" and the entry of a shared project in the Tasks filter.
final class TasksFilterEntriesTests: XCTestCase {

    @MainActor
    func testAssignedToMeIsOfferedOnlyWithASharedProjectAndSendsItsOpposite() throws {
        XCTAssertNil(entry(TasksIdentifiers.filterAssignedToMe, in: TasksState(phase: .content)) { _ in })
        for chosen in [false, true] {
            var sent: [TasksAction] = []
            let state = TasksState(phase: .content, assignedToMeOnly: chosen, offersAssignedToMe: true)
            let found = try XCTUnwrap(entry(TasksIdentifiers.filterAssignedToMe, in: state) { sent.append($0) })
            XCTAssertEqual(found.isSelected, chosen)
            XCTAssertEqual(found.systemImage, "person.crop.circle")
            guard case .action(let run) = found.kind else { return XCTFail("Not an action") }
            run()
            XCTAssertEqual(sent, [.setAssignedToMeOnly(!chosen)])
        }
    }

    @MainActor
    func testASharedProjectCarriesItsImageAndSaysItIsShared() throws {
        let state = TasksState(phase: .content, projectOptions: [
            TaskFilterOption(id: "shared", title: "Chata", count: 2, spaceId: "s1", isShared: true),
            TaskFilterOption(id: "own", title: "Domov", count: 1)
        ])
        let shared = try XCTUnwrap(entry("shared", in: state) { _ in })
        XCTAssertEqual(shared.systemImage, "person.2.fill")
        XCTAssertEqual(shared.accessibilityLabel?.hasPrefix("Chata (2), "), true)
        let own = try XCTUnwrap(entry("own", in: state) { _ in })
        XCTAssertNil(own.systemImage)
        XCTAssertNil(own.accessibilityLabel)
    }

    @MainActor
    private func entry(_ id: String, in state: TasksState, send: @escaping (TasksAction) -> Void) -> BarMenuEntry? {
        guard case .menu(let entries) = TasksFilterMenu.item(state: state, send: send).kind else { return nil }
        func find(_ entries: [BarMenuEntry]) -> BarMenuEntry? {
            for entry in entries {
                if entry.id == id { return entry }
                if case .group(_, let children) = entry.kind, let found = find(children) { return found }
            }
            return nil
        }
        return find(entries)
    }
}
