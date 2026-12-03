import CoreKit
import XCTest

@testable import TasksFeature

final class InviteePickerViewModelTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedInviteePickerScreenModel(state: InviteePickerState())
        let viewModel = InviteePickerViewModel(model: model) { _, _ in }
        XCTAssertEqual(viewModel.state.phase, .idle)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.publish(InviteePickerState(query: "eva", phase: .searching))
        try await eventually { viewModel.state.phase == .searching }
        XCTAssertEqual(viewModel.state.query, "eva")
    }

    @MainActor
    func testIntentsAreForwardedToTheModel() {
        let model = ScriptedInviteePickerScreenModel(state: InviteePickerState())
        let viewModel = InviteePickerViewModel(model: model) { _, _ in }
        let actions: [InviteePickerAction] = [
            .search("eva"), .retry, .toggle(address: "eva@x.test"), .setSaveToPeople(address: "a@x.test", save: true),
            .selectMailbox("m1"), .confirm, .dismissNotice
        ]
        actions.forEach(viewModel.send)
        XCTAssertEqual(model.actions, actions)
    }

    @MainActor
    func testTheConfirmedInviteesReachTheSheetOnceAlsoWhenConfirmedBeforeObservation() async throws {
        let eva = Invitee(address: "eva@x.test", name: "Eva", personId: "p1")
        let model = ScriptedInviteePickerScreenModel(
            state: InviteePickerState(),
            effects: [.confirmed([eva], mailboxId: "m2")]
        )
        let confirmed = Confirmations()
        let viewModel = InviteePickerViewModel(model: model) { confirmed.values.append(($0, $1)) }
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { !confirmed.values.isEmpty }
        model.emit(.confirmed([], mailboxId: nil))
        try await eventually { confirmed.values.count == 2 }
        XCTAssertEqual(confirmed.values.first?.0, [eva])
        XCTAssertEqual(confirmed.values.first?.1, "m2")
    }

    @MainActor
    func testReleasingTheViewModelReleasesItsModel() {
        weak var weakModel: ScriptedInviteePickerScreenModel?
        var viewModel: InviteePickerViewModel?
        do {
            let model = ScriptedInviteePickerScreenModel(state: InviteePickerState())
            weakModel = model
            viewModel = InviteePickerViewModel(model: model) { _, _ in }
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

/// The confirmations the sheet received.
@MainActor
private final class Confirmations {

    // MARK: - Properties
    var values: [([Invitee], String?)] = []
}
