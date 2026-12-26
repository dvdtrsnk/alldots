import CoreKit
import XCTest

@testable import CollectionsFeature

final class ProjectNoteRouterTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testASubpageOpensWithItsTrailUnderTheProjectAndTheFocusOfItsTitle() {
        for focusTitle in [false, true] {
            let collections = RouterSpy()
            let router = ProjectNoteRouter(router: collections) { "Garden" }
            router.showPage(pageId: "n1", title: "Beds", trail: ["Notes", "Plans"], focusTitle: focusTitle)
            XCTAssertEqual(collections.pages, [.init(itemId: "n1", trail: ["Garden", "Plans"], focusTitle: focusTitle)])
        }
    }

    @MainActor
    func testTheTrailBeginsWithTheTitleTheProjectHasWhenItsSubpageOpens() async throws {
        let collections = RouterSpy()
        let model = ScriptedItemScreenModel(state: project(titled: "Garden"))
        let viewModel = ItemViewModel(itemId: "p1", model: model, router: collections)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }

        viewModel.noteRouter.showPage(pageId: "n1", title: "Beds", trail: ["Notes"], focusTitle: false)
        model.publish(project(titled: "Orchard"))
        try await eventually { viewModel.state.header?.title == "Orchard" }
        viewModel.noteRouter.showPage(pageId: "n1", title: "Beds", trail: ["Notes"], focusTitle: false)

        XCTAssertEqual(collections.pages.map(\.trail), [["Garden"], ["Orchard"]])
    }

    // MARK: - Helpers
    private func project(titled title: String) -> ItemState {
        ItemState(
            phase: .content,
            header: ItemHeader(
                itemId: "p1",
                databaseId: "projects",
                databaseKey: "projects",
                databaseName: "Projects",
                icon: nil,
                color: nil,
                title: title
            )
        )
    }
}
