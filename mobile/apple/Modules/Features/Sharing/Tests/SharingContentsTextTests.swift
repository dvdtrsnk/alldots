import CoreKit
import XCTest

@testable import SharingFeature

final class SharingContentsTextTests: XCTestCase {

    // MARK: - Helpers
    private func sections(
        _ contents: ProjectSharingContents,
        _ language: String
    ) throws -> [SharingContentsText.Section] {
        SharingContentsText(bundle: try bundle(language), locale: Locale(identifier: language)).sections(contents)
    }

    private func text(_ kind: SharingContentsText.Kind, of parts: ProjectSharingContents, _ language: String = "en")
        throws -> String? {
        try sections(parts, language).first { $0.kind == kind }?.text
    }

    private func shared(_ parts: ProjectSharedParts) -> ProjectSharingContents {
        ProjectSharingContents(shared: parts)
    }

    // MARK: - Tests
    func testAFullContentsNamesEveryPartInOrder() throws {
        let contents = ProjectSharingContents(
            shared: ProjectSharedParts(
                subprojects: 1, tasks: 2, pages: 3, files: 4, fileBytes: 2_000_000, events: 5, recordings: 6,
                transcripts: 7, databases: 8, heartbeats: 9, mailThreads: 10, lockedEvents: 11,
                hasAgentInstructions: true
            ),
            copied: ProjectCopiedParts(people: 2, companies: 1),
            staysYours: ProjectKeptParts(
                links: [ProjectKeptLinks(databaseKey: "journal", count: 2)],
                trashedItems: 1, hasOlderPageVersions: true, agentRuns: 2, mcpTools: 5
            ),
            notShared: ProjectUnsharedParts(sharedSubprojects: [ProjectSharedApart(projectId: "p", name: "Zahrada")])
        )

        let all = try sections(contents, "en")

        XCTAssertEqual(all.map(\.kind), [.shared, .copied, .kept, .unshared, .limits])
        let paragraph = try XCTUnwrap(all.first).text
        for piece in [
            "1 subproject", "2 tasks", "3 pages", "4 files (", "5 events", "6 recordings", "7 transcripts",
            "8 collections", "9 automations for Semp", "10 mail conversations", "instructions for Semp"
        ] {
            XCTAssertTrue(paragraph.contains(piece), piece)
        }
        XCTAssertEqual(all[2].text.contains("links: Diary (2)"), true)
        XCTAssertTrue(all[2].text.contains("1 item in the trash"))
        XCTAssertTrue(all[2].text.contains("older versions of pages"))
        XCTAssertTrue(all[2].text.contains("2 runs of Semp"))
        XCTAssertTrue(all[2].text.contains("5 connected tools of Semp"))
        XCTAssertEqual(all[3].text, "subprojects that are shared on their own: Zahrada")
    }

    func testAnEmptyContentsSaysSoAndHasOnlyTheFixedSections() throws {
        for language in ["en", "cs"] {
            let all = try sections(ProjectSharingContents(), language)
            XCTAssertEqual(all.map(\.kind), [.shared, .limits], language)
        }
        XCTAssertEqual(try text(.shared, of: ProjectSharingContents()), "There is nothing in the project yet.")
    }

    func testEachSinglePieceIsNamedAloneAndACountOfZeroIsNot() throws {
        let pieces: [(ProjectSharedParts, String)] = [
            (ProjectSharedParts(subprojects: 1), "1 subproject"),
            (ProjectSharedParts(tasks: 1), "1 task"),
            (ProjectSharedParts(pages: 1), "1 page"),
            (ProjectSharedParts(files: 1), "1 file"),
            (ProjectSharedParts(events: 1), "1 event"),
            (ProjectSharedParts(recordings: 1), "1 recording"),
            (ProjectSharedParts(transcripts: 1), "1 transcript"),
            (ProjectSharedParts(databases: 1), "1 collection"),
            (ProjectSharedParts(heartbeats: 1), "1 automation for Semp"),
            (ProjectSharedParts(mailThreads: 1), "1 mail conversation"),
            (ProjectSharedParts(hasAgentInstructions: true), "instructions for Semp")
        ]
        for (parts, expected) in pieces {
            XCTAssertEqual(try text(.shared, of: shared(parts)), expected)
        }

        let kept: [(ProjectKeptParts, String)] = [
            (ProjectKeptParts(trashedItems: 1), "1 item in the trash"),
            (ProjectKeptParts(hasOlderPageVersions: true), "older versions of pages"),
            (ProjectKeptParts(agentRuns: 1), "1 run of Semp"),
            (ProjectKeptParts(mcpTools: 1), "1 connected tool of Semp")
        ]
        for (parts, expected) in kept {
            let contents = ProjectSharingContents(staysYours: parts)
            XCTAssertEqual(try text(.kept, of: contents), expected)
        }
        let zeroLink = ProjectKeptParts(links: [ProjectKeptLinks(databaseKey: "journal", count: 0)])
        XCTAssertNil(try text(.kept, of: ProjectSharingContents(staysYours: zeroLink)))
    }

    func testTheSentenceAboutMailIsThereWithOneConversationAndNotWithout() throws {
        let mail = "The others read every message of the mail with its attachments, also messages that come later."
        let with = try XCTUnwrap(try sections(shared(ProjectSharedParts(mailThreads: 1)), "en").first)
        let without = try XCTUnwrap(try sections(shared(ProjectSharedParts(tasks: 1)), "en").first)
        XCTAssertTrue(with.footer.contains(mail))
        XCTAssertFalse(without.footer.contains(mail))
    }

    func testTheSentenceAboutLockedEventsFollowsTheCzechPluralForms() throws {
        let forms = [
            (1, "O 1 události rozhoduje kalendář"),
            (2, "O 2 událostech rozhoduje kalendář"),
            (5, "O 5 událostech rozhoduje kalendář")
        ]
        for (count, start) in forms {
            let section = try XCTUnwrap(
                try sections(shared(ProjectSharedParts(events: count, lockedEvents: count)), "cs").first
            )
            XCTAssertTrue(section.footer.contains { $0.hasPrefix(start) }, "\(count)")
        }
        let none = try XCTUnwrap(try sections(shared(ProjectSharedParts(events: 1)), "cs").first)
        XCTAssertFalse(none.footer.contains { $0.contains("rozhoduje kalendář") })
    }

    func testTheSentenceAboutPeopleNamesBirthdaysAndNotesInBothLanguages() throws {
        let contents = ProjectSharingContents(copied: ProjectCopiedParts(people: 1))
        let english = try XCTUnwrap(try text(.copied, of: contents, "en"))
        let czech = try XCTUnwrap(try text(.copied, of: contents, "cs"))
        XCTAssertTrue(english.contains("birthdays and your notes"))
        XCTAssertTrue(czech.contains("narozeninami i tvými poznámkami"))
    }

    func testTheLineAboutHealthRecordsFollowsThePluralFormsAndIsNotThereForNone() throws {
        let forms: [(Int, String, String)] = [
            (1, "1 health record is shared whole", "1 zdravotní záznam ostatní uvidí celý"),
            (2, "2 health records are shared whole", "2 zdravotní záznamy ostatní uvidí celé"),
            (5, "5 health records are shared whole", "5 zdravotních záznamů ostatní uvidí celých")
        ]
        for (count, english, czech) in forms {
            let contents = ProjectSharingContents(copied: ProjectCopiedParts(healthRecords: count))
            XCTAssertTrue(try XCTUnwrap(try text(.copied, of: contents, "en")).hasPrefix(english), "\(count)")
            XCTAssertTrue(try XCTUnwrap(try text(.copied, of: contents, "cs")).hasPrefix(czech), "\(count)")
        }

        let people = ProjectSharingContents(copied: ProjectCopiedParts(people: 1))
        XCTAssertFalse(try XCTUnwrap(try text(.copied, of: people)).contains("health record"))
        let both = ProjectSharingContents(copied: ProjectCopiedParts(people: 1, healthRecords: 1))
        let lines = try XCTUnwrap(try text(.copied, of: both)).split(separator: "\n")
        XCTAssertEqual(lines.count, 2)
        XCTAssertTrue(lines[0].hasPrefix("People and companies (1)"))
        XCTAssertTrue(lines[1].hasPrefix("1 health record"))
    }

    func testTheNamesOfTheDatabasesOfTheLinks() throws {
        let links = [
            ProjectKeptLinks(databaseKey: "journal", count: 2),
            ProjectKeptLinks(databaseKey: "healthRecords", count: 1),
            ProjectKeptLinks(databaseKey: "books", count: 1),
            ProjectKeptLinks(databaseKey: "movies", count: 1),
            ProjectKeptLinks(databaseKey: "recipes", count: 1),
            ProjectKeptLinks(databaseKey: "somethingNew", count: 1),
            ProjectKeptLinks(databaseKey: "another", count: 2),
            ProjectKeptLinks(databaseName: "Zahradní plán", count: 4)
        ]
        let contents = ProjectSharingContents(staysYours: ProjectKeptParts(links: links))

        XCTAssertEqual(
            try text(.kept, of: contents),
            "links: Diary (2), Health (1), Books (1), Films (1), Recipes (1), Other (3), Zahradní plán (4)"
        )
    }

    func testThePluralsOfCzechAndEnglish() throws {
        let forms: [(Int, String, String)] = [
            (1, "1 task", "1 úkol"),
            (2, "2 tasks", "2 úkoly"),
            (5, "5 tasks", "5 úkolů")
        ]
        for (count, english, czech) in forms {
            let contents = shared(ProjectSharedParts(tasks: count))
            XCTAssertEqual(try text(.shared, of: contents, "en"), english)
            XCTAssertEqual(try text(.shared, of: contents, "cs"), czech)
        }
    }
}
