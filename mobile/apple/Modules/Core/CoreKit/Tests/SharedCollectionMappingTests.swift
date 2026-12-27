import SharedSDK
import XCTest

@testable import CoreKit

private func noMove() -> SharedSDK.ItemMoveView {
    SharedSDK.ItemMoveView(offer: nil, working: false, preparing: false, refusal: nil, failure: nil, events: [])
}

/// Checks every branch of the collection bridge's state mapping with Kotlin values built here: the real ViewModel
/// needs a server, which a test does not have. Both modules declare most of these type names, so each is qualified
/// with its module.
final class SharedCollectionMappingTests: XCTestCase {

    // MARK: - Enums
    @MainActor
    func testCollectionMapsEveryPhaseLayoutAndAxis() {
        let phases: [(SharedSDK.CollectionPhase, CoreKit.CollectionPhase)] =
            [(.loading, .loading), (.content, .content), (.empty, .empty), (.error, .error)]
        for (kotlin, native) in phases {
            XCTAssertEqual(SharedCollectionScreenModel.phase(kotlin), native)
        }
        let layouts: [(SharedSDK.CollectionLayout, CoreKit.CollectionLayout)] =
            [(.list, .list), (.gallery, .gallery), (.board, .board)]
        for (kotlin, native) in layouts {
            XCTAssertEqual(SharedCollectionScreenModel.layout(kotlin), native)
            XCTAssertEqual(SharedCollectionScreenModel.sharedLayout(native), kotlin)
        }
        let axes: [(SharedSDK.SortAxis, CoreKit.SortAxis)] =
            [(.title, .title), (.date, .date), (.group, .group), (.created, .created)]
        for (kotlin, native) in axes {
            XCTAssertEqual(SharedCollectionScreenModel.axis(kotlin), native)
            XCTAssertEqual(SharedCollectionScreenModel.sharedAxis(native), kotlin)
        }
    }

    @MainActor
    func testCollectionMapsEverySectionKind() {
        let kinds: [(SharedSDK.SectionKind, CoreKit.SectionKind)] = [
            (.none, CoreKit.SectionKind.none), (.option, .option), (.day, .day), (.month, .month),
            (.letter, .letter), (.past, .past), (.noValue, .noValue), (.unsorted, .unsorted)
        ]
        for (kotlin, native) in kinds {
            let section = SharedSDK.CollectionSection(
                kind: kotlin, key: "k", label: "l", color: nil, rows: [], icon: nil, tree: []
            )
            XCTAssertEqual(SharedCollectionScreenModel.section(section).kind, native)
        }
    }

    // MARK: - State
    @MainActor
    func testCollectionMapsTheHeaderTheChipsTheSortsAndTheLayouts() {
        let mapped = SharedCollectionScreenModel.state(fullState())
        XCTAssertEqual(mapped.phase, .content)
        XCTAssertEqual(mapped.header?.name, "Projects")
        XCTAssertEqual(mapped.header?.searchPlaceholder, "Search")
        XCTAssertEqual(mapped.search, "web")
        XCTAssertEqual(mapped.quickFilters, [QuickFilterChip(key: "active", label: "Active")])
        XCTAssertEqual(mapped.selectedQuickFilter, "active")
        XCTAssertEqual(mapped.sorts, [SortChoice(axis: .date, name: "Date")])
        XCTAssertEqual(mapped.selectedSort, .date)
        XCTAssertTrue(mapped.descending)
        XCTAssertEqual(mapped.layouts, [.list, .board])
        XCTAssertEqual(mapped.layout, .board)
        XCTAssertEqual(mapped.table, CollectionTable(titleKey: "name", titleName: "Name", columns: [], cells: [:]))
    }

    @MainActor
    func testCollectionMapsTheProjectsThatWereNotReadAndTheMove() {
        let state = SharedCollectionScreenModel.state(fullState(unavailableProjects: ["Garden"], working: true))

        XCTAssertEqual(state.unavailableProjects, ["Garden"])
        XCTAssertTrue(state.move.working)
    }

    @MainActor
    func testCollectionMapsTheRowsAndTheFlags() {
        let mapped = SharedCollectionScreenModel.state(fullState())
        let row = CollectionRow(
            id: "p1",
            title: "Alldots",
            group: FieldOption(key: "inProgress", label: "In progress", color: "#007AFF"),
            date: "2027-01-31",
            subtitle: [.text("t")],
            fileType: "PDF",
            rating: 4,
            subproject: "Child project",
            subprojectColor: "#AF52DE",
            color: "#30B0C7"
        )
        XCTAssertEqual(
            mapped.sections,
            [CollectionSection(kind: .option, key: "inProgress", label: "In progress", color: "#007AFF", rows: [row])]
        )
        XCTAssertEqual(mapped.activeFilterCount, 2)
        XCTAssertTrue(mapped.hasMore && mapped.loadingMore && mapped.refreshing)
        XCTAssertTrue(mapped.canCreate && mapped.canUpload && mapped.creating)
        XCTAssertEqual(mapped.writeFailure, Failed(kind: nil))
        XCTAssertEqual(mapped.uploadFailure, Failed(kind: .invalidData))
        XCTAssertEqual(mapped.closeOffer, CloseOffer(count: 2))
        XCTAssertTrue(mapped.saving)
        XCTAssertEqual(mapped.sectionPropertyKey, "status")
        XCTAssertEqual(mapped.bring, mappedBringQuestion)
    }

    @MainActor
    func testCollectionMapsTheFilterSheet() {
        let sheet = SharedCollectionScreenModel.state(fullState()).filterSheet
        XCTAssertEqual(sheet?.failure, Failed(kind: .unavailable))
        XCTAssertEqual(sheet?.loading, false)
        XCTAssertEqual(sheet?.groups.first?.kind, .select)
        XCTAssertEqual(sheet?.groups.first?.options.map(\.count), [3, nil])
        XCTAssertEqual(sheet?.groups.first?.options.map(\.selected), [true, false])
    }

    @MainActor
    func testCollectionMapsWhetherSectionsAreMovable() {
        XCTAssertTrue(SharedCollectionScreenModel.state(fullState()).sectionsMovable)
    }

    // MARK: - Project tree
    @MainActor
    func testCollectionMapsNoTreeForACollectionThatDoesNotNest() {
        XCTAssertNil(SharedCollectionScreenModel.state(fullState()).tree)
    }

    @MainActor
    func testCollectionMapsTheNestedRowsOfASection() throws {
        let mapped = SharedCollectionScreenModel.state(treeState(picker: nil, refusal: nil))
        let section = try XCTUnwrap(mapped.sections.first)
        XCTAssertEqual(section.rows.map(\.id), ["a", "b"])
        XCTAssertEqual(
            section.tree,
            [
                ProjectTreeRow(
                    row: CollectionRow(
                        id: "a", title: "Parent project", group: nil, date: nil, subtitle: [], fileType: nil
                    ),
                    depth: 0,
                    childCount: 1,
                    expanded: true,
                    dimmed: true,
                    hasParent: false,
                    closed: false
                ),
                ProjectTreeRow(
                    row: CollectionRow(
                        id: "b", title: "Child project", group: nil, date: nil, subtitle: [], fileType: nil
                    ),
                    depth: 1,
                    childCount: 0,
                    expanded: false,
                    dimmed: false,
                    hasParent: true,
                    closed: true
                )
            ]
        )
        let tree = try XCTUnwrap(mapped.tree)
        XCTAssertNil(tree.picker)
        XCTAssertNil(tree.refusal)
    }

    @MainActor
    func testCollectionMapsTheMoveUnderChoiceOfTheProjectTree() throws {
        let picker = SharedSDK.MovePicker(
            projectId: "b",
            title: "Child project",
            canClearParent: true,
            search: "par",
            candidates: [SharedSDK.MoveCandidate(id: "a", title: "Parent project", path: ["Parent project"],
                spaceId: nil, isShared: false)]
        )
        let tree = try XCTUnwrap(SharedCollectionScreenModel.state(treeState(picker: picker, refusal: nil)).tree)
        XCTAssertEqual(
            tree.picker,
            MovePicker(
                projectId: "b",
                title: "Child project",
                canClearParent: true,
                search: "par",
                candidates: [MoveCandidate(id: "a", title: "Parent project", path: ["Parent project"])]
            )
        )
    }

    @MainActor
    func testCollectionMapsEveryRefusalOfTheProjectTree() throws {
        let refusals: [(SharedSDK.ProjectTreeRefusal, CoreKit.ProjectTreeRefusal)] = [
            (.ownParent, .ownParent), (.systemNotNestable, .systemNotNestable), (.cycle, .cycle),
            (.depthExceeded, .depthExceeded)
        ]
        for (kotlin, native) in refusals {
            XCTAssertEqual(SharedCollectionScreenModel.refusal(kotlin), native)
            let tree = try XCTUnwrap(SharedCollectionScreenModel.state(treeState(picker: nil, refusal: kotlin)).tree)
            XCTAssertEqual(tree.refusal, native)
        }
    }

    @MainActor
    func testCollectionMapsWhetherItIsInASpaceAndWhetherTheMemberCanOnlyRead() {
        let flags = [(false, false), (true, false), (true, true)]
        for (inSpace, readOnly) in flags {
            let state = SharedCollectionScreenModel.state(
                treeState(picker: nil, refusal: nil, inSpace: inSpace, readOnly: readOnly)
            )
            XCTAssertEqual(state.inSpace, inSpace)
            XCTAssertEqual(state.readOnly, readOnly)
        }
    }

    @MainActor
    func testCollectionMapsWhyChosenItemsWereNotDeleted() {
        XCTAssertNil(SharedCollectionScreenModel.state(treeState(picker: nil, refusal: nil)).refusal)
        let refused = SharedCollectionScreenModel.state(treeState(picker: nil, refusal: nil, lockRefusal: .eventLocked))
        XCTAssertEqual(refused.refusal, .eventLocked)
    }

    @MainActor
    func testCollectionMapsAFailureAndTheInitialState() {
        let failed = SharedSDK.CollectionState(
            phase: .error,
            failure: .unauthorized,
            header: nil,
            search: "",
            quickFilters: [],
            selectedQuickFilter: nil,
            sorts: [],
            selectedSort: nil,
            descending: false,
            layouts: [.list],
            layout: .list,
            sections: [],
            filterSheet: nil,
            sectionsMovable: false,
            sectionPropertyKey: nil,
            activeFilterCount: 0,
            hasMore: false,
            loadingMore: false,
            refreshing: false,
            canCreate: false,
            canUpload: false,
            creating: false,
            saving: false,
            writeFailure: nil,
            uploadFailure: nil,
            tree: nil,
            inSpace: false,
            readOnly: false,
            table: nil,
            closeOffer: nil,
            unavailableProjects: [], move: noMove(), refusal: nil, bring: nil
        )
        let mapped = SharedCollectionScreenModel.state(failed)
        XCTAssertEqual(mapped, CollectionState(phase: .error, failure: .unauthorized))
    }
}

// MARK: - Helpers
private extension SharedCollectionMappingTests {

    func fullState(unavailableProjects: [String] = [], working: Bool = false) -> SharedSDK.CollectionState {
        let option = SharedSDK.OptionView(key: "inProgress", label: "In progress", color: "#007AFF", icon: nil)
        let row = SharedSDK.CollectionRow(
            id: "p1",
            title: "Alldots",
            group: option,
            date: "2027-01-31",
            subtitle: [SharedSDK.FieldContentText(text: "t")],
            fileType: "PDF",
            rating: KotlinInt(int: 4),
            subproject: "Child project",
            subprojectColor: "#AF52DE", color: "#30B0C7",
            spaceId: nil, isShared: false, readOnly: false, takesNewParent: true, takesNewSection: true
        )
        return SharedSDK.CollectionState(
            phase: .content,
            failure: nil,
            header: SharedSDK.CollectionHeader(
                databaseId: "db",
                key: "projects",
                name: "Projects",
                icon: "folder",
                color: "#AF52DE",
                searchPlaceholder: "Search"
            ),
            search: "web",
            quickFilters: [SharedSDK.QuickFilterChip(key: "active", label: "Active")],
            selectedQuickFilter: "active",
            sorts: [SharedSDK.SortChoice(axis: .date, name: "Date")], selectedSort: .date, descending: true,
            layouts: [.list, .board],
            layout: .board,
            sections: [
                SharedSDK.CollectionSection(
                    kind: .option, key: "inProgress", label: "In progress", color: "#007AFF", rows: [row],
                    icon: nil, tree: []
                )
            ],
            filterSheet: sheet(),
            sectionsMovable: true,
            sectionPropertyKey: "status",
            activeFilterCount: 2,
            hasMore: true, loadingMore: true, refreshing: true,
            canCreate: true, canUpload: true, creating: true, saving: true,
            writeFailure: SharedSDK.Failed(kind: nil), uploadFailure: SharedSDK.Failed(kind: .invalidData),
            tree: nil, inSpace: false, readOnly: false,
            table: SharedSDK.CollectionTable(titleKey: "name", titleName: "Name", columns: [], rows: [], sort: nil),
            closeOffer: SharedSDK.CloseOffer(status: "done", count: 2),
            unavailableProjects: unavailableProjects,
            move: SharedSDK.ItemMoveView(
                offer: nil, working: working, preparing: false, refusal: nil, failure: nil, events: []
            ),
            refusal: nil, bring: kotlinBringQuestion
        )
    }

    /// A row of a section with only its title, which is all the nested rows of a test need.
    func treeRow(_ id: String, _ title: String) -> SharedSDK.CollectionRow {
        SharedSDK.CollectionRow(
            id: id, title: title, group: nil, date: nil, subtitle: [], fileType: nil, rating: nil,
            subproject: nil, subprojectColor: nil, color: nil, spaceId: nil, isShared: false, readOnly: false,
            takesNewParent: true, takesNewSection: true
        )
    }

    /// A section whose nested rows are a dimmed parent, open, and its child.
    func treeSection() -> SharedSDK.CollectionSection {
        SharedSDK.CollectionSection(
            kind: .option,
            key: "a",
            label: "A",
            color: nil,
            rows: [treeRow("a", "Parent project"), treeRow("b", "Child project")],
            icon: nil,
            tree: [
                SharedSDK.ProjectTreeRow(
                    row: treeRow("a", "Parent project"),
                    depth: 0,
                    childCount: 1,
                    expanded: true,
                    dimmed: true,
                    hasParent: false,
                    closed: false
                ),
                SharedSDK.ProjectTreeRow(
                    row: treeRow("b", "Child project"),
                    depth: 1,
                    childCount: 0,
                    expanded: false,
                    dimmed: false,
                    hasParent: true,
                    closed: true
                )
            ]
        )
    }

    /// The Projects database's state with that section and the given picker and refusal.
    func treeState(
        picker: SharedSDK.MovePicker?,
        refusal: SharedSDK.ProjectTreeRefusal?,
        inSpace: Bool = false,
        readOnly: Bool = false,
        lockRefusal: SharedSDK.LockRefusal? = nil
    ) -> SharedSDK.CollectionState {
        let section = treeSection()
        let tree = SharedSDK.ProjectTreeView(picker: picker, refusal: refusal)
        return SharedSDK.CollectionState(
            phase: .content,
            failure: nil,
            header: nil,
            search: "",
            quickFilters: [],
            selectedQuickFilter: nil,
            sorts: [],
            selectedSort: nil,
            descending: false,
            layouts: [.list],
            layout: .list,
            sections: [section],
            filterSheet: nil,
            sectionsMovable: false,
            sectionPropertyKey: nil,
            activeFilterCount: 0,
            hasMore: false, loadingMore: false, refreshing: false,
            canCreate: false, canUpload: false, creating: false, saving: false,
            writeFailure: nil,
            uploadFailure: nil,
            tree: tree,
            inSpace: inSpace,
            readOnly: readOnly,
            table: nil,
            closeOffer: nil,
            unavailableProjects: [], move: noMove(), refusal: lockRefusal, bring: nil
        )
    }

    func sheet() -> SharedSDK.FilterSheet {
        let done = SharedSDK.FilterOption(
            value: "done", label: "Done", color: nil, count: KotlinInt(int: 3), selected: true
        )
        let today = SharedSDK.FilterOption(value: "today", label: "today", color: nil, count: nil, selected: false)
        let group = SharedSDK.FilterGroup(
            propertyKey: "status",
            name: "Status",
            kind: .select,
            options: [done, today]
        )
        return SharedSDK.FilterSheet(loading: false, failure: SharedSDK.Failed(kind: .unavailable), groups: [group])
    }
}
