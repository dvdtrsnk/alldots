import CoreKit
import MacKit
@testable import MacShell
import XCTest

@MainActor
final class MacProjectEditsTests: XCTestCase {

    // MARK: - Properties
    private let ready = ItemState(phase: .content)
    private let failure = ItemWriteFailure(propertyKey: nil, kind: .rejected)
    private var alerts: [MacAlert] = []
    private var isConfirming = true
    /// The model of an edit, which only the edit keeps.
    private weak var written: ScriptedItemScreenModel?

    // MARK: - Writes
    func testARenameNamesTheTitleItWasTypedOver() async throws {
        let model = ScriptedItemScreenModel(state: ready)
        let edits = edits(model)
        edits.rename("p", in: nil, to: "New", over: "Old")
        try await wait { model.actions == [.edit(.rename("New", shown: "Old"))] }
    }

    func testRenamingAndPinningWriteTheProjectAndTellNothing() async throws {
        let model = ScriptedItemScreenModel(state: ItemState(phase: .loading))
        let edits = edits(model)
        edits.rename("p", in: nil, to: "New")
        try await wait { model.observations == 1 }
        XCTAssertEqual(model.actions, [])
        model.publish(ready)
        try await wait { model.actions == [.edit(.rename("New"))] }
        edits.setPinned("p", in: nil, true)
        try await wait { model.actions.last == .edit(.setFlag(propertyKey: "pinned", isOn: true)) }
        XCTAssertEqual(alerts, [])
    }

    func testAWriteAndAProjectThatFailAreTold() async throws {
        let refused = ScriptedItemScreenModel(state: ItemState(phase: .content, writeFailure: failure))
        edits(refused).rename("p", in: nil, to: "New")
        try await wait { alerts.count == 1 }
        let unread = ScriptedItemScreenModel(state: ItemState(phase: .error, failure: .notFound))
        edits(unread).rename("p", in: nil, to: "New")
        try await wait { alerts.count == 2 }
        let words = [FailureKind.rejected, .notFound].map { Optional($0).macMessage }
        XCTAssertEqual(alerts.map(\.message), words)
        XCTAssertEqual(unread.actions, [])
    }

    func testEveryEditOfARowOfASharedProjectGoesToTheModelOfItsTenant() async throws {
        let asked = ItemState(
            phase: .content, deletion: DeletionView(loading: false, failure: nil, impact: nil, deleting: false)
        )
        let edited: [(ItemState, (MacProjectEdits) -> Void, ItemAction)] = [
            (ready, { $0.rename("p", in: "s", to: "New") }, .edit(.rename("New"))),
            (ready, { $0.setPinned("p", in: "s", true) }, .edit(.setFlag(propertyKey: "pinned", isOn: true))),
            (ready, { $0.setStatus("p", in: "s", "done") }, .edit(.setChoices(propertyKey: "status", keys: ["done"]))),
            (asked, { $0.trash("p", in: "s", title: "Alldots", share: {}) }, .deletion(.request))
        ]
        for (state, change, action) in edited {
            let models = ScriptedScreenModelFactory()
            let own = ScriptedItemScreenModel(state: state)
            let shared = ScriptedItemScreenModel(state: state)
            models.item = { _, _ in own }
            models.projectSharing = { _ in
                ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .none))
            }
            models.space = { spaceId in
                let space = ScriptedSpaceScreenModelFactory(spaceId)
                space.item = { _, _ in shared }
                return space
            }
            change(MacProjectEdits(models: models) { _, _ in true })
            try await wait { shared.actions.first == action }
            XCTAssertEqual(own.actions, [])
        }
    }

    // MARK: - Closing
    func testClosingAProjectOffersToCloseTheSubprojectsAndTellsWhenThatFails() async throws {
        let offered = ItemState(phase: .content, project: project(offer: 2))
        let model = ScriptedItemScreenModel(state: offered)
        edits(model).setStatus("p", in: nil, "done")
        try await wait { model.actions.last == .project(.closeSubprojects) }
        XCTAssertEqual(model.actions.first, .edit(.setChoices(propertyKey: "status", keys: ["done"])))
        try await wait { alerts.count == 1 }
        XCTAssertNotNil(alerts.first?.confirm)
    }

    func testARefusedCloseOfTheSubprojectsIsTold() async throws {
        let model = ScriptedItemScreenModel(state: ItemState(phase: .content, project: project(offer: 2)))
        // The shared flow says at once that it is closing; the refusal leaves the offer.
        let edits = edits(model) {
            model.publish(ItemState(phase: .content, project: self.project(offer: 2, closing: true)))
        }
        edits.setStatus("p", in: nil, "done")
        try await wait { model.observations == 1 }
        model.publish(ItemState(phase: .content, project: project(offer: 2), writeFailure: failure))
        try await wait { alerts.count == 2 }
        XCTAssertEqual(alerts.last?.message, FailureKind?.some(.rejected).macMessage)
    }

    func testKeepingTheSubprojectsOpenDismissesTheOffer() async throws {
        isConfirming = false
        let model = ScriptedItemScreenModel(state: ItemState(phase: .content, project: project(offer: 1)))
        edits(model).setStatus("p", in: nil, "archived")
        try await wait { model.actions.last == .project(.dismissCloseOffer) }
    }

    // MARK: - Trash
    func testAProjectGoesToTheTrashOnlyAfterThePersonConfirmed() async throws {
        let asked = ItemState(
            phase: .content, deletion: DeletionView(loading: false, failure: nil, impact: nil, deleting: false)
        )
        for (isConfirming, last) in [(true, ItemAction.deletion(.confirm)), (false, .deletion(.cancel))] {
            self.isConfirming = isConfirming
            let model = ScriptedItemScreenModel(state: asked)
            edits(model).trash("p", in: nil, title: "Alldots", share: {})
            try await wait { model.actions == [.deletion(.request), last] }
        }
        XCTAssertEqual(alerts.map(\.isDestructive), [true, true])
    }

    func testATrashThatFailsIsToldBeforeAndAfterTheQuestion() async throws {
        let failed = DeletionView(loading: false, failure: .init(kind: .unavailable), impact: nil, deleting: false)
        let model = ScriptedItemScreenModel(state: ItemState(phase: .content, deletion: failed))
        edits(model).trash("p", in: nil, title: "Alldots", share: {})
        try await wait { alerts.count == 1 }
        XCTAssertNil(alerts.first?.confirm)
        XCTAssertEqual(model.actions, [.deletion(.request)])
    }

    func testASharedProjectIsNeverDeletedAsAnItem() async throws {
        for role in [SpaceRole.owner, .editor] {
            alerts = []
            isConfirming = false
            let model = ScriptedItemScreenModel(state: ready)
            let shared = edits(model, sharing: ProjectSharingState(phase: .shared, role: role))
            shared.trash("p", in: nil, title: "Alldots", share: {})
            try await wait { alerts.count == 1 }
            try await Task.sleep(for: .milliseconds(20))
            XCTAssertEqual(model.actions, [])
        }
    }

    func testAProjectWhoseSharingCannotBeReadIsDeletedWithTheUsualQuestion() async throws {
        let asked = ItemState(
            phase: .content, deletion: DeletionView(loading: false, failure: nil, impact: nil, deleting: false)
        )
        let model = ScriptedItemScreenModel(state: asked)
        edits(model, sharing: ProjectSharingState(phase: .error)).trash("p", in: nil, title: "Alldots", share: {})
        try await wait { model.actions == [.deletion(.request), .deletion(.confirm)] }
    }

    // MARK: - Silence and the end of the session
    func testAWriteAndATrashThatDoNotEndAreTold() async throws {
        let saving = ScriptedItemScreenModel(state: ItemState(phase: .content, saving: true))
        edits(saving, patience: .milliseconds(20)).rename("p", in: nil, to: "New")
        try await wait { alerts.count == 1 }
        let pending = "The server has not answered yet. The change may still go through."
        XCTAssertEqual(alerts.first?.message, pending, "It may be written later, so it did not fail")
        let asked = ItemState(
            phase: .content, deletion: DeletionView(loading: false, failure: nil, impact: nil, deleting: false)
        )
        let unanswered = "Nothing was changed. Try it again in a moment."
        for (state, last, message) in [
            (ready, ItemAction.deletion(.cancel), unanswered), (asked, .deletion(.confirm), pending)
        ] {
            alerts = []
            let model = ScriptedItemScreenModel(state: state)
            edits(model, patience: .milliseconds(20)).trash("p", in: nil, title: "Alldots", share: {})
            try await wait { alerts.last?.message == message }
            try await wait { model.actions == [.deletion(.request), last] }
        }
    }

    func testASlowWriteKeepsItsModelAndTellsWhenItFailsLate() async throws {
        let models = ScriptedScreenModelFactory()
        models.item = { [self] _, _ in
            let model = ScriptedItemScreenModel(state: ItemState(phase: .content, saving: true))
            written = model
            return model
        }
        let edits = MacProjectEdits(models: models, patience: .milliseconds(20)) { [self] alert, _ in
            alerts.append(alert)
            return true
        }
        edits.rename("p", in: nil, to: "New")
        try await wait { alerts.count == 1 }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertNotNil(written, "Letting go of the model would cancel the write")
        written?.publish(ItemState(phase: .content, writeFailure: failure))
        try await wait { alerts.count == 2 }
        XCTAssertEqual(alerts.last?.message, FailureKind?.some(.rejected).macMessage)
        try await wait { written == nil }
    }

    func testTheEndOfTheSessionStopsTheEditsAndTellsNothing() async throws {
        let waiting = ScriptedItemScreenModel(state: ItemState(phase: .loading))
        let edits = edits(waiting)
        edits.rename("p", in: nil, to: "New")
        try await wait { waiting.observations == 1 }
        edits.end()
        waiting.publish(ready)
        let asked = ItemState(
            phase: .content, deletion: DeletionView(loading: false, failure: nil, impact: nil, deleting: false)
        )
        let model = ScriptedItemScreenModel(state: asked)
        var asking: MacProjectEdits?
        asking = self.edits(model) { asking?.end() }
        asking?.trash("p", in: nil, title: "Alldots", share: {})
        try await wait { alerts.count == 1 }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(alerts.map(\.isDestructive), [true])
        XCTAssertEqual(model.actions, [.deletion(.request)])
        XCTAssertEqual(waiting.actions, [])
    }

    // MARK: - Refused moves
    func testEveryRefusalOfAMoveHasItsOwnWords() {
        let refusals: [ProjectTreeRefusal] = [.ownParent, .systemNotNestable, .cycle, .depthExceeded]
        let words = refusals.map { MacShellModel.refusal(CollectionState(tree: ProjectTreeView(refusal: $0))) }
        XCTAssertEqual(Set(words.compactMap(\.self)).count, refusals.count)
        XCTAssertFalse(words.contains { $0?.hasPrefix("project.") ?? true })
        XCTAssertNil(MacShellModel.refusal(CollectionState(tree: ProjectTreeView())))
    }

    // MARK: - Helpers
    private func edits(
        _ model: ScriptedItemScreenModel,
        patience: Duration = .seconds(20),
        sharing: ProjectSharingState = ProjectSharingState(phase: .none),
        onAnswer: @escaping @MainActor () -> Void = {}
    ) -> MacProjectEdits {
        let models = ScriptedScreenModelFactory()
        models.item = { _, _ in model }
        let shared = ScriptedProjectSharingScreenModel(state: sharing)
        models.projectSharing = { _ in shared }
        return MacProjectEdits(models: models, patience: patience) { [self] alert, _ in
            alerts.append(alert)
            if alert.confirm != nil { onAnswer() }
            return isConfirming
        }
    }

    private func project(offer: Int, closing: Bool = false) -> ProjectView {
        ProjectView(
            parent: nil, subprojects: [], includeSubprojects: false, closeOffer: CloseOffer(count: offer),
            closing: closing
        )
    }

    private func wait(_ holds: () -> Bool) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds())
    }
}
