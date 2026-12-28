import CoreKit
import MacKit
@testable import MacShell
import XCTest

final class MacPaletteTests: XCTestCase {

    func testATypedTextMatchesTheStartsOfWordsWithoutCaseAndAccents() {
        let expected: [(String, String, Bool)] = [
            ("ukol", "Nový úkol", true), ("nov uko", "Nový úkol", true), ("kol", "Nový úkol", false),
            ("SEMP", "Go to Semp", true), ("", "Go to Semp", false)
        ]
        for (query, title, matches) in expected {
            XCTAssertEqual(MacPaletteQuery(query).matches(title), matches, "\(query) in \(title)")
        }
    }

    func testTheTypedWordsAreEmphasised() {
        let text = MacPaletteQuery("vlt").emphasised("Vltava a vltavín")
        let strong = text.runs.filter { $0.inlinePresentationIntent == .stronglyEmphasized }
        XCTAssertEqual(strong.map { String(text[$0.range].characters) }, ["Vlt", "vlt"])
    }

    func testAResultOpensThePageOfItsKind() {
        let journal = MacDestination.journal(JournalPageRef(kind: .week, period: "2026-W42"))
        let expected: [(SearchEffect, MacDestination?)] = [
            (result(.task, item: "i"), .item(kind: .task, id: "i")),
            (result(.event, item: "i"), .item(kind: .event, id: "i")),
            (result(.project, item: "i"), .project(id: "i")),
            (result(.contact, item: "i", database: "companies"), .collectionItem(id: "i", databaseKey: "companies")),
            (result(.mail, thread: "t"), .mailThread(id: "t")),
            (result(.mail, item: "i"), nil),
            (result(.task, item: "i", space: "s1"), .item(id: "i", databaseKey: "tasks", spaceId: "s1")),
            (result(.event, item: "i", space: "s1"), .item(id: "i", databaseKey: "events", spaceId: "s1")),
            (result(.project, item: "i", space: "s1"), .project(id: "i", spaceId: "s1")),
            (result(.file, item: "i", space: "s1"), .item(id: "i", databaseKey: "files", spaceId: "s1")),
            (
                result(.contact, item: "i", database: "people", space: "s1"),
                .item(id: "i", databaseKey: "people", spaceId: "s1")
            ),
            // The project of a shared space that the sidebar has not read is not known.
            (result(.mail, thread: "t", space: "s1"), nil),
            (result(.journal, space: "s1"), nil),
            (result(.mail, thread: "t", space: "s1"), nil),
            (result(.chat, thread: "t", space: "s1"), nil),
            (result(.chat, thread: "t"), .semp(.thread(id: "t"))),
            (result(.journal, page: JournalPageRef(kind: .week, period: "2026-W42")), journal),
            (result(.journal), .journal())
        ]
        for (effect, destination) in expected { XCTAssertEqual(MacDestination(effect), destination, "\(effect)") }
    }

    func testAMailOfASharedProjectOpensItsPageAndAPersonalOneTheMail() {
        let roots = ["s1": "p"]
        XCTAssertEqual(
            MacDestination(result(.mail, thread: "t", space: "s1"), projectOfSpace: { roots[$0] }),
            .projectMail(projectId: "p", spaceId: "s1", thread: "t")
        )
        XCTAssertEqual(
            MacDestination(result(.mail, thread: "t"), projectOfSpace: { roots[$0] }), .mailThread(id: "t")
        )
    }

    private func result(
        _ type: SearchGroupType,
        item: String? = nil,
        thread: String? = nil,
        database: String? = nil,
        page: JournalPageRef? = nil,
        space: String? = nil
    ) -> SearchEffect {
        .openResult(
            type: type, itemId: item, threadId: thread, databaseKey: database, journalPage: page,
            spaceId: space
        )
    }
}
