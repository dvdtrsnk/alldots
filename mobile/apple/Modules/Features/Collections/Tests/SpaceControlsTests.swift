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

    func testARowOfTheMergedListSaysWhatThePersonMayDoWithIt() {
        let cases = [
            RowCase(name: "personal", spaceId: nil, shared: false, readOnly: false, edits: true, moves: true),
            RowCase(name: "root for a viewer", spaceId: "s1", shared: true, readOnly: true, edits: false, moves: true),
            RowCase(
                name: "subproject for a viewer", spaceId: "s1", shared: false, readOnly: true, edits: false,
                moves: false
            ),
            RowCase(name: "root for an editor", spaceId: "s1", shared: true, readOnly: false, edits: true, moves: true),
            RowCase(
                name: "subproject for an editor", spaceId: "s1", shared: false, readOnly: false, edits: true,
                moves: true
            )
        ]
        for row in cases {
            let item = collectionRow(spaceId: row.spaceId, shared: row.shared, readOnly: row.readOnly)
            let controls = SpaceControls().controls(of: item)
            XCTAssertEqual(controls.canEdit, row.edits, row.name)
            XCTAssertEqual(controls.showsPersonalFeatures, row.spaceId == nil, row.name)
            XCTAssertEqual(item.canMove, row.moves, row.name)
        }
    }

    func testTheSempTargetOfARowNamesItsTenant() {
        let appearance = CollectionAppearance(databaseKey: "projects", color: nil)
        XCTAssertNil(appearance.sempTarget(of: collectionRow()).spaceId)
        XCTAssertEqual(appearance.sempTarget(of: collectionRow(spaceId: "s1")).spaceId, "s1")
    }

    private struct RowCase {
        let name: String
        let spaceId: String?
        let shared: Bool
        let readOnly: Bool
        let edits: Bool
        let moves: Bool
    }

    private func collectionRow(spaceId: String? = nil, shared: Bool = false, readOnly: Bool = false) -> CollectionRow {
        CollectionRow(
            id: "p1",
            title: "Cottage",
            group: nil,
            date: nil,
            subtitle: [],
            fileType: nil,
            spaceId: spaceId,
            isShared: shared,
            readOnly: readOnly
        )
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
