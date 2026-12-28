import CoreKit
@testable import MacSharing
import XCTest

@MainActor
final class SharingContentsWordsTests: XCTestCase {

    private let everything = ProjectSharingContents(
        shared: ProjectSharedParts(
            subprojects: 1, tasks: 2, pages: 3, files: 4, fileBytes: 1_200_000, events: 5, recordings: 1,
            transcripts: 2, databases: 1, heartbeats: 1, mailThreads: 1, lockedEvents: 1, hasAgentInstructions: true
        ),
        copied: ProjectCopiedParts(people: 2, companies: 1, healthRecords: 1),
        staysYours: ProjectKeptParts(
            links: [
                ProjectKeptLinks(databaseKey: "journal", count: 2),
                ProjectKeptLinks(databaseKey: "books", count: 1),
                ProjectKeptLinks(databaseKey: "recipes", count: 1),
                ProjectKeptLinks(databaseName: "Wine", count: 3)
            ],
            trashedItems: 1, hasOlderPageVersions: true, agentRuns: 2, mcpTools: 1
        ),
        notShared: ProjectUnsharedParts(sharedSubprojects: [ProjectSharedApart(projectId: "s", name: "Garden")])
    )

    func testEverythingIsToldInItsGroups() throws {
        let groups = try words("en").groups(everything)
        XCTAssertEqual(groups.map(\.kind), [.shared, .copied, .kept, .notShared])
        XCTAssertEqual(groups[0].lines.count, 3, "the sentence, the mail and the locked events")
        XCTAssertEqual(groups[1].lines.count, 2, "people and health records")
        XCTAssertEqual(groups[2].lines.count, 1)
        XCTAssertTrue(groups[2].lines[0].contains("journal"))
        XCTAssertTrue(groups[2].lines[0].contains("Wine"))
        XCTAssertEqual(groups[2].lines[0].components(separatedBy: "other things").count, 2, "each name once")
        XCTAssertTrue(groups[2].lines[0].contains("(7)"))
        XCTAssertTrue(groups[3].lines[0].contains("Garden"))
    }

    func testAnEmptyProjectSaysOnlyThatThereIsNothing() throws {
        let groups = try words("en").groups(ProjectSharingContents())
        XCTAssertEqual(groups.map(\.kind), [.shared])
        XCTAssertNil(groups[0].heading)
        XCTAssertEqual(groups[0].lines, ["Others will see the whole project. There is nothing in it yet."])
    }

    func testAPartOfEachGroupTellsNoZeros() throws {
        let groups = try words("en").groups(ProjectSharingContents(
            shared: ProjectSharedParts(tasks: 1),
            copied: ProjectCopiedParts(healthRecords: 2),
            staysYours: ProjectKeptParts(hasOlderPageVersions: true)
        ))
        XCTAssertEqual(groups[0].lines, ["1 task"])
        XCTAssertEqual(groups[1].lines.count, 1)
        XCTAssertEqual(groups[2].lines, ["older versions of pages"])
    }

    func testPeopleAreCopiedWithBirthdaysAndNotesInBothLanguages() throws {
        let contents = ProjectSharingContents(copied: ProjectCopiedParts(people: 1))
        for (language, birthdays, notes) in [("en", "birthdays", "notes"), ("cs", "narozeninami", "poznámkami")] {
            let line = try XCTUnwrap(words(language).groups(contents).first { $0.kind == .copied }?.lines.first)
            XCTAssertTrue(line.contains(birthdays), line)
            XCTAssertTrue(line.contains(notes), line)
        }
    }

    func testTasksInCzech() throws {
        for (count, expected) in [(1, "1 úkol"), (2, "2 úkoly"), (5, "5 úkolů")] {
            let groups = try words("cs").groups(ProjectSharingContents(shared: ProjectSharedParts(tasks: count)))
            XCTAssertEqual(groups.first?.lines, [expected])
        }
    }

    private func words(_ language: String) throws -> SharingContentsWords {
        let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"), language)
        let bundle = try XCTUnwrap(Bundle(path: path), language)
        return SharingContentsWords(bundle: bundle, locale: Locale(identifier: language))
    }
}
