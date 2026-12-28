import CoreKit
@testable import MacCollections
import MacKit
import XCTest

@MainActor
final class ItemPageTests: XCTestCase {

    // MARK: - Related collections
    func testARelatedCollectionOpensWhereItsItemsLive() {
        let project = RelatedTarget(itemId: "p1", isProject: true, includesSubprojects: true)
        let person = RelatedTarget(itemId: "h1", isProject: false, includesSubprojects: true)
        func open(_ target: RelatedTarget, _ key: String, filter: String? = "{}", relation: String? = nil)
            -> MacDestination? {
            target.destination(databaseId: "db", databaseKey: key, filterJson: filter, relationKey: relation)
        }
        XCTAssertEqual(open(project, "tasks"), .tasks(TasksStart(tab: .all, projectId: "p1")))
        XCTAssertEqual(open(project, "threads"), .mail(MailListStart(projectId: "p1")))
        XCTAssertEqual(
            open(project, "files"),
            .collection(.matching(
                databaseKey: "files",
                databaseId: "db",
                filterJson: "{}",
                subtreeOf: "p1",
                relatedTo: "p1"
            ))
        )
        XCTAssertEqual(
            open(project, "files", filter: nil, relation: "projects"),
            .collection(.ofItem(
                databaseKey: "files",
                relationKey: "projects",
                itemId: "p1",
                includeSubprojects: true
            ))
        )
        XCTAssertEqual(
            open(person, "tasks"),
            .collection(.matching(databaseKey: "tasks", databaseId: "db", filterJson: "{}", relatedTo: "h1"))
        )
        XCTAssertNil(open(person, "threads", filter: nil))
    }

    func testARelatedCollectionOfASharedProjectOpensInItsTenantAndTheTasksInTheMergedList() {
        let project = RelatedTarget(itemId: "p1", isProject: true, includesSubprojects: false, spaceId: "s")
        let matching = project.destination(databaseId: "db", databaseKey: "books", filterJson: "{}", relationKey: nil)
        let related = project.destination(databaseId: "db", databaseKey: "books", filterJson: nil, relationKey: "r")
        for destination in [matching, related] {
            guard case .collection(_, spaceId: "s") = destination else {
                return XCTFail(String(describing: destination))
            }
        }
        XCTAssertEqual(
            project.destination(databaseId: "db", databaseKey: "tasks", filterJson: nil, relationKey: nil),
            .tasks(TasksStart(tab: .all, projectId: "p1", includeSubprojects: false))
        )
    }

    // MARK: - Breadcrumb
    func testTheBreadcrumbOfASharedProjectLeadsToTheMergedListsAndAPersonalParentOpensPersonally() {
        func header(_ key: String) -> ItemHeader {
            ItemHeader(
                itemId: "i", databaseId: "db", databaseKey: key, databaseName: key, icon: nil, color: nil, title: "i"
            )
        }
        let cases: [(String, String?, MacDestination)] = [
            ("projects", "s", .collection(.whole(databaseKey: "projects", databaseId: nil))),
            ("files", "s", .collection(.whole(databaseKey: "files", databaseId: nil))),
            ("books", "s", .collection(.whole(databaseKey: "books", databaseId: "db"), spaceId: "s")),
            ("projects", nil, .collection(.whole(databaseKey: "projects", databaseId: "db")))
        ]
        for (key, spaceId, expected) in cases {
            let crumbs = MacItemPage.breadcrumb(header(key), parent: nil, spaceId: spaceId)
            XCTAssertEqual(crumbs.map(\.destination), [expected], "\(key) \(spaceId ?? "-")")
        }
        for parentSpace in [nil, "s"] {
            let parent = ProjectLine(id: "p", title: "Home", color: nil, closed: false, spaceId: parentSpace)
            let crumbs = MacItemPage.breadcrumb(header("projects"), parent: parent, spaceId: "s")
            XCTAssertEqual(crumbs.last?.destination, .project(id: "p", spaceId: parentSpace))
        }
    }

    func testACollectionNamesTheItemItIsConnectedTo() {
        let whole = CollectionTarget.whole(databaseKey: "files", databaseId: nil)
        let own = CollectionTarget.matching(databaseKey: "files", databaseId: nil, filterJson: "{}", relatedTo: "p1")
        let below = CollectionTarget.matching(databaseKey: "files", databaseId: nil, filterJson: "{}", subtreeOf: "p1")
        XCTAssertEqual([whole, own, below].map(\.filteredItemId), [nil, "p1", nil])
        XCTAssertEqual([whole, own, below].map(\.ownerItemId), [nil, nil, "p1"])
    }

    // MARK: - Properties
    func testThePageListsWhatIsFilledInAndHidesEmptyExtras() {
        let layout = PropertyLayout(
            [field("contact"), field("birthday"), field("birthdayYearKnown", .checkbox), field("nickname", .text)],
            databaseKey: "people"
        )
        XCTAssertEqual(layout.primary.map(\.propertyKey), ["birthday", "contact"])
        XCTAssertEqual(layout.more.map(\.propertyKey), ["birthdayYearKnown", "nickname"])
    }

    func testAProjectListsNoSwitchesOfItsModulesAndABookNoCoverData() {
        let project = PropertyLayout(
            [field("pinned", .checkbox, .flag(true)), field("status")],
            databaseKey: "projects"
        )
        XCTAssertEqual(project.primary.map(\.propertyKey), ["status"])
        XCTAssertTrue(project.more.isEmpty)
        let book = PropertyLayout(
            [field("coverSource", .select, .choices([])), field("author", .text)],
            databaseKey: "books"
        )
        XCTAssertEqual(book.primary.map(\.propertyKey), ["author"])
    }

    // MARK: - Contacts
    func testAnAddressAndANumberBecomeLinks() {
        XCTAssertEqual(ContactLine.url(of: "Jana <a@b.cz>", isMail: true)?.absoluteString, "mailto:a@b.cz")
        XCTAssertEqual(ContactLine.url(of: "50%a?b@c.cz", isMail: true)?.absoluteString, "mailto:50%25a%3Fb@c.cz")
        XCTAssertEqual(ContactLine.url(of: "+420 601 111", isMail: false)?.absoluteString, "tel:+420601111")
        XCTAssertNil(ContactLine.url(of: "home", isMail: false))
    }

    // MARK: - Deletion
    func testADeletionNamesWhatItReaches() {
        let impact = ImpactView(
            related: [ImpactEntry(databaseKey: "files", count: 3)],
            nestedItems: 0,
            nestedPages: 0,
            takenOverValues: 0,
            seriesInstances: 0,
            attachments: 0,
            hostEvents: 0
        )
        let lines = DeletionSummary(title: "Alma", impact: impact, names: ["files": "Soubory"]).message
            .split(separator: "\n")
        XCTAssertEqual(lines.count, 2)
        XCTAssertTrue(lines[0].contains("Alma"))
        XCTAssertEqual(lines[1], "Soubory: 3")
    }

    // MARK: - Helpers
    private func field(
        _ key: String,
        _ kind: FieldKind = .select,
        _ content: FieldContent = .empty
    ) -> FieldView {
        FieldView(propertyKey: key, name: key, kind: kind, content: content, options: [], editable: true, origin: nil)
    }
}
