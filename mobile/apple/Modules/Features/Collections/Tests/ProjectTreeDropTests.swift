import CoreKit
import SwiftUI
import XCTest

@testable import CollectionsFeature

final class ProjectTreeDropTests: XCTestCase {

    // MARK: - Properties
    /// The rows of one section, nested as the shared layer draws them:
    ///
    ///     a
    ///     ├ b
    ///     │ └ c
    ///     └ d
    ///     e
    ///     └ f
    private let rows = [
        ProjectTreeDropTests.row("a", depth: 0),
        ProjectTreeDropTests.row("b", depth: 1, hasParent: true),
        ProjectTreeDropTests.row("c", depth: 2, hasParent: true),
        ProjectTreeDropTests.row("d", depth: 1, hasParent: true),
        ProjectTreeDropTests.row("e", depth: 0),
        ProjectTreeDropTests.row("f", depth: 1, hasParent: true)
    ]

    private static func row(_ id: String, depth: Int, hasParent: Bool = false) -> ProjectTreeRow {
        ProjectTreeRow(
            row: CollectionRow(id: id, title: "Project \(id)", group: nil, date: nil, subtitle: [], fileType: nil),
            depth: depth,
            childCount: 0,
            expanded: false,
            dimmed: false,
            hasParent: hasParent
        )
    }

    private static func section(_ key: String, _ rows: [ProjectTreeRow]) -> CollectionSection {
        CollectionSection(
            kind: key.isEmpty ? .unsorted : .option,
            key: key,
            label: key,
            color: nil,
            rows: rows.map(\.row),
            tree: rows
        )
    }

    // MARK: - The shown subtree
    func testASubtreeIsTheProjectAndTheDeeperRowsThatFollowIt() {
        XCTAssertEqual(rows.shownSubtree(of: "a"), ["a", "b", "c", "d"])
        XCTAssertEqual(rows.shownSubtree(of: "b"), ["b", "c"])
        XCTAssertEqual(rows.shownSubtree(of: "c"), ["c"])
        XCTAssertEqual(rows.shownSubtree(of: "e"), ["e", "f"])
        XCTAssertEqual(rows.shownSubtree(of: "f"), ["f"])
    }

    func testAProjectThatIsNoRowHasNoSubtree() {
        XCTAssertEqual(rows.shownSubtree(of: "missing"), [])
        XCTAssertEqual([ProjectTreeRow]().shownSubtree(of: "a"), [])
    }

    // MARK: - Dropping on a project
    func testAProjectDoesNotAcceptItselfOrAnythingBelowItInTheSection() {
        XCTAssertFalse(rows.accepts(dragged: "a", onto: "a"))
        XCTAssertFalse(rows.accepts(dragged: "a", onto: "b"))
        XCTAssertFalse(rows.accepts(dragged: "a", onto: "c"))
        XCTAssertFalse(rows.accepts(dragged: "a", onto: "d"))
        XCTAssertFalse(rows.accepts(dragged: "b", onto: "c"))
    }

    func testAProjectAcceptsTheRowsBesideAndAboveItAndOtherBranches() {
        XCTAssertTrue(rows.accepts(dragged: "b", onto: "a"), "Its own parent: the move is the same, never harmful")
        XCTAssertTrue(rows.accepts(dragged: "b", onto: "d"))
        XCTAssertTrue(rows.accepts(dragged: "c", onto: "a"))
        XCTAssertTrue(rows.accepts(dragged: "a", onto: "e"))
        XCTAssertTrue(rows.accepts(dragged: "a", onto: "f"))
    }

    func testADragOfAProjectThatIsNotInTheSectionMayLandOnAnyRowOfIt() {
        XCTAssertTrue(rows.accepts(dragged: nil, onto: "a"))
        XCTAssertTrue(rows.accepts(dragged: "missing", onto: "a"))
    }

    // MARK: - Dropping on the top level
    func testOnlyAProjectUnderAnotherAcceptsTheTopLevel() {
        let sections = [Self.section("client", rows)]
        XCTAssertFalse(sections.acceptsTopLevel(dragged: "a"))
        XCTAssertFalse(sections.acceptsTopLevel(dragged: "e"))
        XCTAssertTrue(sections.acceptsTopLevel(dragged: "b"))
        XCTAssertTrue(sections.acceptsTopLevel(dragged: "c"))
    }

    func testAProjectUnderAParentShownInAnotherSectionAcceptsTheTopLevelThere() {
        let sections = [
            Self.section("client", [Self.row("a", depth: 0), Self.row("b", depth: 1, hasParent: true)]),
            Self.section("home", [Self.row("b", depth: 0, hasParent: true), Self.row("g", depth: 0)])
        ]
        XCTAssertTrue(sections.acceptsTopLevel(dragged: "b"))
        XCTAssertFalse(sections.acceptsTopLevel(dragged: "g"))
    }

    func testADragOfAnUnknownProjectMayLandOnTheTopLevel() {
        let sections = [Self.section("client", rows)]
        XCTAssertTrue(sections.acceptsTopLevel(dragged: nil))
        XCTAssertTrue(sections.acceptsTopLevel(dragged: "missing"))
    }

    @MainActor
    func testNoParentTargetTakesAProjectThatMayNotGetAnotherParent() {
        let sections = [Self.section("client", rows)]
        for takesNewParent in [true, false] {
            let row = CollectionRow(
                id: "b", title: "Project b", group: nil, date: nil, subtitle: [], fileType: nil, rating: nil,
                takesNewParent: takesNewParent
            )
            let dragged = DraggedProject()
            dragged.lift(ProjectTreeRow(
                row: row, depth: 1, childCount: 0, expanded: false, dimmed: false, hasParent: true, closed: false
            ))

            XCTAssertEqual(dragged.mayLand(onto: "e", in: rows), takesNewParent)
            XCTAssertEqual(dragged.mayLandOnTopLevel(of: sections), takesNewParent)

            dragged.forget()
            XCTAssertTrue(dragged.mayLand(onto: "e", in: rows), "A drag that is not known may land anywhere")
        }
    }

    func testTheTopLevelHasSomethingToTakeOnlyWhenAProjectLiesUnderAnother() {
        XCTAssertTrue([Self.section("client", rows)].hasNestedProjects)
        let split = [
            Self.section("client", [Self.row("a", depth: 0)]),
            Self.section("home", [Self.row("b", depth: 0, hasParent: true)])
        ]
        XCTAssertTrue(split.hasNestedProjects, "A project whose parent is shown in another section lies under one too")
        XCTAssertFalse([Self.section("client", [Self.row("a", depth: 0), Self.row("e", depth: 0)])].hasNestedProjects)
        XCTAssertFalse([CollectionSection]().hasNestedProjects)
        XCTAssertFalse([Self.section("", [])].hasNestedProjects)
    }

    // MARK: - What a drop asks for
    func testADropOnAProjectPutsEachDroppedProjectUnderIt() {
        let dropped = [
            CollectionItemTransfer(id: "b", title: "Project b", section: ""),
            CollectionItemTransfer(id: "c", title: "Project c", section: "client")
        ]
        XCTAssertEqual(
            CollectionItemTransfer.moves(dropped, under: "e"),
            [.tree(.move(projectId: "b", parentId: "e")), .tree(.move(projectId: "c", parentId: "e"))]
        )
        XCTAssertEqual(CollectionItemTransfer.moves([], under: "e"), [])
    }

    func testADropOnTheTopLevelClearsTheParentOfEachDroppedProject() {
        let dropped = [
            CollectionItemTransfer(id: "b", title: "Project b", section: ""),
            CollectionItemTransfer(id: "c", title: "Project c", section: "client")
        ]
        XCTAssertEqual(
            CollectionItemTransfer.movesToTopLevel(dropped),
            [.tree(.clearParent(projectId: "b")), .tree(.clearParent(projectId: "c"))]
        )
        XCTAssertEqual(CollectionItemTransfer.movesToTopLevel([]), [])
    }

    func testADropOnASectionMovesAProjectWithNoParentOnlyWhenItCameFromAnotherSection() {
        let client = Self.section("client", [])
        let dropped = [
            CollectionItemTransfer(id: "a", title: "Project a", section: "client"),
            CollectionItemTransfer(id: "e", title: "Project e", section: "home")
        ]
        XCTAssertEqual(
            CollectionItemTransfer.moves(dropped, to: client),
            [.moveToSection(itemId: "e", fromSection: "home", toSection: "client")]
        )
    }

    func testADropOnASectionMovesAProjectUnderAnotherWhicheverSectionItCameFrom() {
        let client = Self.section("client", [])
        let home = Self.section("home", [])
        let nested = CollectionItemTransfer(id: "b", title: "Project b", section: "client", hasParent: true)
        XCTAssertEqual(
            CollectionItemTransfer.moves([nested], to: client),
            [.moveToSection(itemId: "b", fromSection: "client", toSection: "client")],
            "It leaves its parent; the shared layer writes no tags for a drop on the section it came from"
        )
        XCTAssertEqual(
            CollectionItemTransfer.moves([nested], to: home),
            [.moveToSection(itemId: "b", fromSection: "client", toSection: "home")]
        )
    }

    func testADraggedProjectCarriesItsIdTitleSectionAndWhetherItHasAParent() {
        let section = Self.section("client", rows)
        XCTAssertEqual(
            CollectionItemTransfer(rows[1], in: section),
            CollectionItemTransfer(id: "b", title: "Project b", section: "client", hasParent: true)
        )
        XCTAssertEqual(
            CollectionItemTransfer(rows[0], in: section),
            CollectionItemTransfer(id: "a", title: "Project a", section: "client", hasParent: false)
        )
    }

    func testARowWithOneOfTheTwoRightsIsLiftedAndADropOfTheOtherKindSendsNothing() {
        let client = Self.section("client", [])
        for (parent, section) in [(true, false), (false, true), (false, false)] {
            let row = CollectionRow(
                id: "a", title: "Project a", group: nil, date: nil, subtitle: [], fileType: nil, rating: nil,
                takesNewParent: parent, takesNewSection: section
            )
            let home = CollectionSection(kind: .option, key: "home", label: "Home", color: nil, rows: [row])
            let dropped = [CollectionItemTransfer(row, in: home)]

            XCTAssertEqual(row.isLiftable, parent || section)
            XCTAssertEqual(CollectionItemTransfer.moves(dropped, under: "e").count, parent ? 1 : 0)
            XCTAssertEqual(CollectionItemTransfer.movesToTopLevel(dropped).count, parent ? 1 : 0)
            XCTAssertEqual(CollectionItemTransfer.moves(dropped, to: client).count, section ? 1 : 0)
        }
    }

    // MARK: - Answering a drag
    func testAViewTheDraggedProjectMayLandOnProposesAMoveAndLightsUp() {
        XCTAssertEqual(ProjectDropAnswer.proposal(accepts: true).operation, .move)
        XCTAssertTrue(ProjectDropAnswer.highlights(accepts: true))
    }

    func testAViewTheDraggedProjectMayNotLandOnAnswersForbiddenInsteadOfStandingAsideAndStaysDark() {
        XCTAssertEqual(ProjectDropAnswer.proposal(accepts: false).operation, .forbidden)
        XCTAssertFalse(ProjectDropAnswer.highlights(accepts: false))
    }

    func testADropIsPerformedOnlyWhereTheProjectMayLandAndTheDropCarriesAProject() {
        XCTAssertTrue(ProjectDropAnswer.performs(accepts: true, hasProviders: true))
        XCTAssertFalse(ProjectDropAnswer.performs(accepts: true, hasProviders: false), "Nothing was dropped")
        XCTAssertFalse(
            ProjectDropAnswer.performs(accepts: false, hasProviders: true),
            "A project dropped on itself or on a row below it is not performed, so it leaves no parent"
        )
        XCTAssertFalse(ProjectDropAnswer.performs(accepts: false, hasProviders: false))
    }

    // MARK: - Lifting
    func testLiftingAProjectTellsTheListOnceAndCarriesTheProject() {
        let section = Self.section("client", rows)
        var lifted = 0
        let transfer = CollectionItemTransfer.lifted(rows[1], in: section) { lifted += 1 }
        XCTAssertEqual(lifted, 1)
        XCTAssertEqual(transfer, CollectionItemTransfer(rows[1], in: section))
    }

    @MainActor
    func testDrawingARowDoesNotLiftIt() {
        let section = Self.section("client", rows)
        var lifted = 0
        let renderer = ImageRenderer(
            content: Text("Alpha").projectDraggable(rows[0], in: section) { lifted += 1 }
        )
        XCTAssertNotNil(renderer.cgImage, "The row is drawn")
        XCTAssertEqual(lifted, 0, "Only a drag that is lifted reads what the row carries")
    }
}
