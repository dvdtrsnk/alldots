import CoreKit
import MacKit
@testable import MacShell
import XCTest

/// Which tenant a destination names, and what becomes of it when its item moves or its space is lost.
@MainActor
final class MacDestinationTenantTests: XCTestCase {

    private static let suite = "MacDestinationTenantTests"

    /// Every kind of page that names a tenant, on the item "i".
    private let pages: [(String?) -> MacDestination] = [
        { .item(kind: .task, id: "i", spaceId: $0) },
        { .meeting(eventId: "i", spaceId: $0) },
        { .collectionItem(id: "i", databaseKey: "projects", spaceId: $0) },
        { .note(itemId: "i", trail: ["A"], focusTitle: true, spaceId: $0) },
        { .transcript(recordingId: "i", spaceId: $0) },
        { .projectAgent(projectId: "i", spaceId: $0) }
    ]

    func testAPageFollowsItsItemAndEverythingOfItsSharedProject() {
        let cases: [(from: String?, moved: MovedItem, after: String??)] = [
            (nil, moved("i", nil, "s"), "s"),
            ("s", moved("i", "s", nil), .some(nil)),
            ("s", moved("i", "s", "t"), "t"),
            ("s", moved("other", "s", nil, everything: true), .some(nil)),
            (nil, moved("other", nil, "s"), nil),
            (nil, moved("i", "s", nil), nil),
            ("t", moved("i", "s", nil), nil),
            ("s", moved("i", nil, "t"), nil),
            (nil, moved("other", nil, "s", everything: true), nil),
            ("s", moved("other", nil, "t", everything: true), nil)
        ]
        for page in pages {
            for (from, item, after) in cases {
                let expected: MacPageChange = after.map { .becomes(page($0)) } ?? .stays
                XCTAssertEqual(page(from).change(by: item), expected, "\(page(from)) \(item)")
            }
        }
    }

    func testACollectionMovesByItsProjectItsItemOrEverything() {
        let files = CollectionTarget.ofItem(databaseKey: "files", relationKey: "project", itemId: "i")
        let below = CollectionTarget.matching(
            databaseKey: "files", databaseId: "d", filterJson: "{}", subtreeOf: "i", relatedTo: nil
        )
        let related = CollectionTarget.matching(databaseKey: "files", databaseId: "d", filterJson: "{}", relatedTo: "i")
        let whole = CollectionTarget.whole(databaseKey: "files", databaseId: "d", ownerModuleId: "files")
        let everything = moved("other", "s", nil, everything: true)
        let cases: [(MacDestination, MovedItem, MacPageChange)] = [
            (.collection(files), moved("i", nil, "s"), .becomes(.collection(files, spaceId: "s"))),
            (.collection(files, spaceId: "s"), moved("i", "s", nil), .becomes(.collection(files))),
            (
                .collection(below), moved("i", nil, "s"),
                .becomes(.collection(
                    .matching(databaseKey: "files", databaseId: nil, filterJson: "{}", subtreeOf: "i"), spaceId: "s"
                ))
            ),
            (
                .collection(related), moved("i", nil, "s"),
                .becomes(.collection(
                    .matching(databaseKey: "files", databaseId: nil, filterJson: "{}", relatedTo: "i"), spaceId: "s"
                ))
            ),
            (
                .collection(whole, spaceId: "s"), everything,
                .becomes(.collection(.whole(databaseKey: "files", databaseId: nil, ownerModuleId: "files")))
            ),
            (.collection(whole), moved("i", nil, "s"), .stays),
            (.collection(files), moved("other", nil, "s"), .stays),
            (.collection(files), moved("i", "s", nil), .stays),
            (.collection(files), moved("other", nil, "s", everything: true), .stays)
        ]
        for (page, item, expected) in cases { XCTAssertEqual(page.change(by: item), expected, "\(page) \(item)") }
    }

    func testACollectionOfADatabaseWithoutAKeyBecomesThePageOfItsItem() {
        func keyless(subtreeOf: String? = nil, relatedTo: String? = nil) -> CollectionTarget {
            .matching(databaseKey: nil, databaseId: "d", filterJson: "{}", subtreeOf: subtreeOf, relatedTo: relatedTo)
        }
        let everything = moved("other", "s", nil, everything: true)
        let cases: [(MacDestination, MovedItem, MacPageChange)] = [
            (.collection(keyless(subtreeOf: "i")), moved("i", nil, "s"), .becomes(.project(id: "i", spaceId: "s"))),
            (.collection(keyless(relatedTo: "i")), moved("i", nil, "s"), .becomes(.project(id: "i", spaceId: "s"))),
            (
                .collection(keyless(subtreeOf: "p", relatedTo: "i")), moved("i", nil, "s"),
                .becomes(.project(id: "p", spaceId: "s"))
            ),
            (.collection(.whole(databaseKey: nil, databaseId: "d"), spaceId: "s"), everything, .becomes(.allProjects))
        ]
        for (page, item, expected) in cases { XCTAssertEqual(page.change(by: item), expected, "\(page) \(item)") }
    }

    func testARunGoesWithItsProjectAndMailSignalsBecomeThePageOfTheSharedOne() {
        let run = MacDestination.semp(.run(id: "r", messageId: nil, spaceId: "s"))
        let cases: [(MacDestination, MovedItem, MacPageChange)] = [
            (run, moved("other", "s", nil, everything: true), .goes),
            (run, moved("r", "s", nil), .stays),
            (run, moved("other", "t", nil, everything: true), .stays),
            (.semp(.run(id: "r", messageId: nil)), moved("other", nil, "s", everything: true), .stays),
            (.projectMailSignals(projectId: "i"), moved("i", nil, "s"), .becomes(.project(id: "i", spaceId: "s"))),
            (.projectMailSignals(projectId: "i"), moved("i", "s", nil), .stays),
            (.projectMailSignals(projectId: "i"), moved("other", nil, "s"), .stays)
        ]
        for (page, item, expected) in cases { XCTAssertEqual(page.change(by: item), expected, "\(page) \(item)") }
    }

    func testTheMailOfAProjectFollowsItsProjectAndBecomesThePersonsMailWhenItComesBack() {
        let mail = MacDestination.projectMail(projectId: "i", spaceId: "s", thread: "t")
        let cases: [(MovedItem, MacPageChange)] = [
            (moved("i", "s", "u"), .becomes(.projectMail(projectId: "i", spaceId: "u", thread: "t"))),
            (moved("i", "s", nil), .becomes(.mail(MailListStart(projectId: "i")))),
            (moved("other", "s", nil, everything: true), .becomes(.mail(MailListStart(projectId: "i")))),
            (moved("other", "s", nil), .stays),
            (moved("i", nil, "s"), .stays),
            (moved("i", "t", nil), .stays)
        ]
        for (item, expected) in cases { XCTAssertEqual(mail.change(by: item), expected, "\(item)") }
    }

    func testAPageThatNamesNoTenantStays() {
        let others: [MacDestination] = [
            .start, .inbox, .journal(), .calendar(), .invitations, .tasks(TasksStart(projectId: "i")),
            .mail(MailListStart(projectId: "i")), .mailThread(id: "i"), .semp(), .habits, .habit(seriesId: "i"),
            .sleep(), .recordings, .trash
        ]
        for page in others {
            XCTAssertEqual(page.change(by: moved("i", nil, "s")), .stays, "\(page)")
            XCTAssertNil(page.spaceId, "\(page)")
        }
    }

    func testAPageIsLostWithItsSpaceAndAListWithItsProject() {
        for page in pages {
            XCTAssertTrue(page("s").isLost(with: "s", projects: []), "\(page("s"))")
            XCTAssertFalse(page("t").isLost(with: "s", projects: ["i"]), "\(page("t"))")
            XCTAssertFalse(page(nil).isLost(with: "s", projects: ["i"]), "\(page(nil))")
        }
        let cases: [(MacDestination, Bool)] = [
            (.collection(.whole(databaseKey: "files", databaseId: nil), spaceId: "s"), true),
            (.semp(.run(id: "r", messageId: nil, spaceId: "s")), true),
            (.tasks(TasksStart(projectId: "p")), true), (.tasks(TasksStart(projectId: "q")), false), (.tasks(), false),
            (.mail(MailListStart(projectId: "p")), true), (.mail(), false),
            (.projectMailSignals(projectId: "p"), true), (.projectMailSignals(projectId: "q"), false),
            (.journal(), false), (.habits, false)
        ]
        for (page, lost) in cases { XCTAssertEqual(page.isLost(with: "s", projects: ["p"]), lost, "\(page)") }
    }

    func testEveryPageOfATenantAndOfThePersonComesBackFromItsStoredForm() throws {
        for spaceId in [nil, "s"] {
            var all = pages.map { $0(spaceId) }
            all.append(.collection(.whole(databaseKey: "people", databaseId: nil), spaceId: spaceId))
            all.append(.semp(.run(id: "r", messageId: "m", spaceId: spaceId)))
            for page in all {
                let back = try JSONDecoder().decode(MacDestination.self, from: try JSONEncoder().encode(page))
                XCTAssertEqual(back, page)
                XCTAssertEqual(back.spaceId, spaceId)
            }
        }
    }

    func testAWindowStoredByABuildWithoutTenantsOpensAsThePersonsOwn() throws {
        let json = #"""
        [{"tabs":[{"pages":[{"destination":{"collectionItem":{"id":"p","databaseKey":"projects"}}},
        {"destination":{"item":{"id":"t","kind":{"task":{}}}}},{"destination":{"note":{"itemId":"n","trail":[],
        "focusTitle":false}}},{"destination":{"collection":{"_0":{"whole":{"databaseKey":"people"}}}}},
        {"destination":{"meeting":{"eventId":"e"}}},{"destination":{"transcript":{"recordingId":"r"}}},
        {"destination":{"projectAgent":{"projectId":"p"}}},{"destination":{"semp":{"_0":{"run":{"id":"r"}}}}}],
        "index":0,"isPinned":false}],"active":0,"isSempOpen":false}]
        """#
        let windows = MacWindowSnapshot.windows(from: Data(json.utf8)).map { MacWindowModel(shell: nil, snapshot: $0) }
        let stored = try XCTUnwrap(windows.first).activeTab.pages.entries.map(\.destination)
        XCTAssertEqual(stored, [
            .project(id: "p"), .item(kind: .task, id: "t"), .note(itemId: "n"),
            .collection(.whole(databaseKey: "people", databaseId: nil)), .meeting(eventId: "e"),
            .transcript(recordingId: "r"), .projectAgent(projectId: "p"), .semp(.run(id: "r", messageId: nil))
        ])
        XCTAssertEqual(stored.compactMap(\.spaceId), [])
    }

    func testARecentPageStoredByABuildWithoutTenantsIsThePersonsOwn() {
        let defaults = UserDefaults(suiteName: Self.suite) ?? .standard
        defaults.removePersistentDomain(forName: Self.suite)
        let json = #"[{"destination":{"collectionItem":{"id":"p","databaseKey":"projects"}},"title":"Alldots"}]"#
        defaults.set(Data(json.utf8), forKey: "macRecents")
        XCTAssertEqual(MacRecents(defaults: defaults).pages.map(\.destination), [.project(id: "p")])
    }

    // MARK: - Values
    private func moved(_ itemId: String, _ from: String?, _ tenant: String?, everything: Bool = false) -> MovedItem {
        MovedItem(itemId: itemId, from: from, to: tenant, everything: everything)
    }
}
