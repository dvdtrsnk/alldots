import CoreKit
@testable import MacCollections
import MacKit
import XCTest

@MainActor
final class ItemPageTests: XCTestCase {

    func testAFilterByOneRelationNamesTheItemItIsFor() {
        func item(_ filter: String) -> String? {
            CollectionTarget.matching(databaseKey: "files", databaseId: nil, filterJson: filter).filteredItemId
        }
        XCTAssertEqual(item(#"{"type":"relation_contains","property":"project","value":"p1"}"#), "p1")
        XCTAssertNil(item(#"{"type":"equals","property":"status","value":"done"}"#))
        XCTAssertNil(item(#"{"type":"and","nodes":[]}"#))
        XCTAssertNil(CollectionTarget.whole(databaseKey: "files", databaseId: nil).filteredItemId)
    }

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
            .collection(.matching(databaseKey: "files", databaseId: "db", filterJson: "{}", subtreeOf: "p1"))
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
            .collection(.matching(databaseKey: "tasks", databaseId: "db", filterJson: "{}"))
        )
        XCTAssertNil(open(person, "threads", filter: nil))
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
        XCTAssertEqual(ContactLine.lines(of: "a@b.cz\n c@d.cz ;"), ["a@b.cz", "c@d.cz"])
        XCTAssertEqual(ContactLine.url(of: "Jana <a@b.cz>", isMail: true)?.absoluteString, "mailto:a@b.cz")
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
