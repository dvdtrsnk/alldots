import CoreKit
import XCTest

@testable import CollectionsFeature

final class ProjectTreeViewModelTests: XCTestCase {

    // MARK: - Properties
    private func loaded(_ tree: ProjectTreeView?) -> CollectionState {
        CollectionState(
            phase: .content,
            header: CollectionHeader(
                databaseId: "db", key: "projects", name: "Projects", icon: nil, color: nil, searchPlaceholder: nil
            ),
            tree: tree
        )
    }

    // MARK: - Tests
    @MainActor
    func testEveryTreeActionIsForwardedToTheModelAndNothingIsRouted() {
        let model = ScriptedCollectionScreenModel(state: loaded(ProjectTreeView()))
        let router = RouterSpy()
        let viewModel = CollectionViewModel(model: model, router: router)
        viewModel.send(.tree(.toggleExpanded(projectId: "a")))
        viewModel.send(.tree(.move(projectId: "b", parentId: "a")))
        viewModel.send(.tree(.clearParent(projectId: "b")))
        viewModel.send(.tree(.openMovePicker(projectId: "b")))
        viewModel.send(.tree(.searchMovePicker("alp")))
        viewModel.send(.tree(.closeMovePicker))
        XCTAssertEqual(
            model.actions,
            [
                .tree(.toggleExpanded(projectId: "a")),
                .tree(.move(projectId: "b", parentId: "a")),
                .tree(.clearParent(projectId: "b")),
                .tree(.openMovePicker(projectId: "b")),
                .tree(.searchMovePicker("alp")),
                .tree(.closeMovePicker)
            ]
        )
        XCTAssertTrue(router.items.isEmpty && router.events.isEmpty)
    }

    @MainActor
    func testTheRefusalTheModelPublishesIsShownAndDismissingItIsForwarded() async throws {
        let model = ScriptedCollectionScreenModel(state: loaded(ProjectTreeView()))
        let viewModel = CollectionViewModel(model: model, router: RouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.publish(loaded(ProjectTreeView(refusal: .cycle)))
        try await eventually { viewModel.state.tree?.refusal == .cycle }
        viewModel.send(.dismissWriteFailure)
        XCTAssertEqual(model.actions, [.dismissWriteFailure])
    }
}
