import CoreKit
import XCTest

@testable import CollectionsFeature

final class SpaceControlsTests: XCTestCase {

    // MARK: - Properties
    private let threads = RelatedView(
        databaseId: "d1", databaseKey: DatabaseKey.threads, name: "Mail", icon: nil, color: nil, count: 3
    )
    private let tasks = RelatedView(
        databaseId: "d2", databaseKey: DatabaseKey.tasks, name: "Tasks", icon: nil, color: nil, count: 5
    )
    private let custom = RelatedView(
        databaseId: "d3", databaseKey: nil, name: "Recipes", icon: nil, color: nil, count: 1
    )

    // MARK: - Tests
    func testAPersonalScreenOffersEverythingAndASpaceOfAnEditorEverythingButThePersonalFeatures() {
        let cases: [(controls: SpaceControls, edits: Bool, personal: Bool)] = [
            (SpaceControls(), true, true),
            (SpaceControls(inSpace: true), true, false),
            (SpaceControls(inSpace: true, readOnly: true), false, false)
        ]
        for (controls, edits, personal) in cases {
            XCTAssertEqual(controls.canEdit, edits, "\(controls)")
            XCTAssertEqual(controls.showsPersonalFeatures, personal, "\(controls)")
        }
    }

    func testTheControlsFollowTheFlagsOfTheCollectionAndOfTheItem() {
        XCTAssertEqual(SpaceControls(CollectionState()), SpaceControls())
        XCTAssertEqual(SpaceControls(ItemState()), SpaceControls())
        XCTAssertEqual(
            SpaceControls(CollectionState(inSpace: true, readOnly: true)),
            SpaceControls(inSpace: true, readOnly: true)
        )
        XCTAssertEqual(
            SpaceControls(ItemState(inSpace: true, readOnly: false)),
            SpaceControls(inSpace: true, readOnly: false)
        )
    }

    func testASpaceDoesNotOfferTheMailThreadsOfAnItem() {
        let all = [threads, tasks, custom]
        XCTAssertEqual(SpaceControls().related(all), all)
        XCTAssertEqual(SpaceControls(inSpace: true).related(all), [tasks, custom])
        XCTAssertEqual(SpaceControls(inSpace: true, readOnly: true).related(all), [tasks, custom])
    }

    @MainActor
    func testTheScreenModelsTellWhetherTheMemberCanOnlyReadAndAReadOnlyScreenSendsNothingOfItsOwn() {
        let model = ScriptedItemScreenModel(state: ItemState(phase: .content, inSpace: true, readOnly: true))
        let viewModel = ItemViewModel(itemId: "i1", model: model, router: RouterSpy())
        XCTAssertTrue(viewModel.state.readOnly)
        XCTAssertTrue(viewModel.state.inSpace)
        XCTAssertTrue(model.actions.isEmpty)
    }
}
