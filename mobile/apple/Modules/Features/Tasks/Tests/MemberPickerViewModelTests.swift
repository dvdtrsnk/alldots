import CoreKit
import XCTest

@testable import TasksFeature

final class MemberPickerViewModelTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedMemberPickerScreenModel(state: MemberPickerState())
        let viewModel = MemberPickerViewModel(model: model) { _ in }
        XCTAssertEqual(viewModel.state.phase, .loading)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        let eva = MemberView(userId: "u1", name: "Eva", former: false)
        model.publish(MemberPickerState(phase: .content, rows: [MemberPickerRow(member: eva, chosen: true)]))
        try await eventually { viewModel.state.phase == .content }
        XCTAssertEqual(viewModel.state.rows, [MemberPickerRow(member: eva, chosen: true)])
    }

    @MainActor
    func testIntentsAreForwardedToTheModel() {
        let model = ScriptedMemberPickerScreenModel(state: MemberPickerState())
        let viewModel = MemberPickerViewModel(model: model) { _ in }
        let actions: [MemberPickerAction] = [.retry, .toggle(userId: "u1"), .toggle(userId: "u2"), .confirm]
        actions.forEach(viewModel.send)
        XCTAssertEqual(model.actions, actions)
    }

    @MainActor
    func testTheConfirmedMembersReachTheSheetOnceAndClosePickerAlsoWhenConfirmedBeforeObservation() async throws {
        let model = ScriptedMemberPickerScreenModel(
            state: MemberPickerState(),
            effects: [.confirmed(["u1", "u3"])]
        )
        let confirmed = Confirmations()
        let viewModel = MemberPickerViewModel(model: model) { confirmed.values.append($0) }
        XCTAssertFalse(viewModel.confirmed)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { !confirmed.values.isEmpty }
        XCTAssertTrue(viewModel.confirmed)
        model.emit(.confirmed([]))
        try await eventually { confirmed.values.count == 2 }
        XCTAssertEqual(confirmed.values.first, ["u1", "u3"])
    }

    @MainActor
    func testReleasingTheViewModelReleasesItsModel() {
        weak var weakModel: ScriptedMemberPickerScreenModel?
        var viewModel: MemberPickerViewModel?
        do {
            let model = ScriptedMemberPickerScreenModel(state: MemberPickerState())
            weakModel = model
            viewModel = MemberPickerViewModel(model: model) { _ in }
        }
        XCTAssertNotNil(weakModel)
        viewModel = nil
        XCTAssertNil(weakModel)
        XCTAssertNil(viewModel)
    }

    // MARK: - Helpers
    @MainActor
    private func eventually(_ condition: @MainActor () -> Bool) async throws {
        for _ in 0..<200 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("The condition did not hold in time")
    }
}

/// The member lists the sheet received.
@MainActor
private final class Confirmations {

    // MARK: - Properties
    var values: [[String]] = []
}
