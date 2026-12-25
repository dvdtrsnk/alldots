import XCTest

@testable import CollectionsFeature

final class ProjectNoteRouterTests: XCTestCase {

    @MainActor
    func testASubpageOpensWithTheTitlesAboveItAndTheFocusOfItsTitle() {
        for focusTitle in [false, true] {
            let collections = RouterSpy()
            let router = ProjectNoteRouter(router: collections)
            router.showPage(pageId: "n1", title: "Beds", trail: ["Garden"], focusTitle: focusTitle)
            XCTAssertEqual(collections.pages, [.init(itemId: "n1", trail: ["Garden"], focusTitle: focusTitle)])
        }
    }

    @MainActor
    func testTheNotesOfAnItemOpenTheirSubpagesThroughTheRouterOfItsScreen() {
        let collections = RouterSpy()
        let viewModel = ItemViewModel(
            itemId: "p1",
            model: ScriptedItemScreenModel(state: ItemState()),
            router: collections
        )
        viewModel.noteRouter.showPage(pageId: "n1", title: "Beds", trail: ["Garden"], focusTitle: false)
        XCTAssertEqual(collections.pages, [.init(itemId: "n1", trail: ["Garden"], focusTitle: false)])
    }
}
