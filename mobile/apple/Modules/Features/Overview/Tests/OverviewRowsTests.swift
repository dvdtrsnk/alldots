import CoreKit
import XCTest

@testable import OverviewFeature

final class OverviewRowsTests: XCTestCase {

    // MARK: - Main
    func testTheMainRowsLeadToTheirTargetsInOrderAndHaveTheAppModulesThatAreOn() {
        let cases: [(transcripts: Bool, finance: Bool, targets: [OverviewTarget])] = [
            (true, true, [.inbox, .mail, .recordings, .tasks, .finance]),
            (false, true, [.inbox, .mail, .tasks, .finance]),
            (true, false, [.inbox, .mail, .recordings, .tasks]),
            (false, false, [.inbox, .mail, .tasks])
        ]
        for (transcripts, finance, targets) in cases {
            let content = OverviewContent(transcriptsEnabled: transcripts, financeEnabled: finance)
            let rows = OverviewRows.main(content)
            XCTAssertEqual(rows.map(\.target), targets, "transcripts \(transcripts), finance \(finance)")
            XCTAssertEqual(Set(rows.map(\.identifier)).count, rows.count)
        }
    }

    func testTheAppModulesAreOffUnlessTheOverviewSaysOtherwise() {
        XCTAssertFalse(OverviewContent().transcriptsEnabled)
        XCTAssertFalse(OverviewContent().financeEnabled)
        XCTAssertEqual(OverviewRows.main(OverviewContent()).map(\.target), [.inbox, .mail, .tasks])
    }

    func testOnlyTheInboxAndTheMailCountAndOnlyWhenThereIsSomething() {
        let busy = OverviewRows.main(
            OverviewContent(inboxPending: 9, mailUnread: 5, transcriptsEnabled: true, financeEnabled: true)
        )
        XCTAssertEqual(busy.map(\.trailing), [.badge(9), .count(5), .none, .none, .none])
        let quiet = OverviewRows.main(OverviewContent(transcriptsEnabled: true, financeEnabled: true))
        XCTAssertEqual(quiet.map(\.trailing), [.none, .none, .none, .none, .none])
    }

    func testTheHabitsRowAppearsOnlyOnceThereIsAHabitAndShowsHowTodayStands() {
        let none = OverviewRows.main(OverviewContent())
        XCTAssertFalse(none.contains { $0.target == .habits })

        let running = OverviewRows.main(
            OverviewContent(habitCount: 2, habitsScheduledToday: 3, habitsDoneToday: 1, habitsEnabled: true)
        )
        XCTAssertEqual(running.map(\.target), [.inbox, .mail, .tasks, .habits])
        XCTAssertEqual(running.last?.trailing, .progress(done: 1, total: 3))

        let idle = OverviewRows.main(OverviewContent(habitCount: 1, habitsEnabled: true))
        XCTAssertEqual(idle.last?.target, .habits)
        XCTAssertEqual(idle.last?.trailing, OverviewRow.Trailing.none)
    }

    func testTheHabitsRowLeavesWithTheHabitsAppModuleWhateverTheHabitsThereAre() {
        let off = OverviewRows.main(OverviewContent(habitCount: 2, habitsScheduledToday: 3, habitsEnabled: false))
        XCTAssertFalse(off.contains { $0.target == .habits })
        XCTAssertFalse(OverviewContent().habitsEnabled)
    }

    func testTheAppBlockingRowFollowsItsAppModuleAndOpensItsSettings() {
        XCTAssertFalse(OverviewContent().appBlockingEnabled)
        XCTAssertFalse(OverviewRows.main(OverviewContent()).contains { $0.target == .appBlocking })

        let enabled = OverviewRows.main(OverviewContent(appBlockingEnabled: true))
        XCTAssertEqual(enabled.map(\.target), [.inbox, .mail, .tasks, .appBlocking])
        XCTAssertEqual(enabled.last?.identifier, OverviewIdentifiers.rowPrefix + "appBlocking")
    }

    // MARK: - Projects, collections
    func testProjectRowsOpenTheirProjectAndNameItsStatus() {
        let content = OverviewContent(projects: [
            OverviewProject(id: "p1", name: "Alldots", color: "#007AFF", status: "inProgress"),
            OverviewProject(id: "p2", name: "Loose", color: nil, status: nil),
            OverviewProject(id: "p3", name: "Odd", color: nil, status: "unheard")
        ])
        let rows = OverviewRows.projects(content)
        XCTAssertEqual(
            rows.map(\.target),
            [.allProjects, .project(id: "p1"), .project(id: "p2"), .project(id: "p3")]
        )
        XCTAssertEqual(rows.map(\.trailing), [.none, .none, .none, .none])
        XCTAssertEqual(rows.map { $0.subtitle != nil }, [false, true, false, false])
    }

    func testAnOverviewWithoutPinnedProjectsStillOffersAllProjects() {
        XCTAssertEqual(OverviewRows.projects(OverviewContent()).map(\.target), [.allProjects])
    }

    func testAnOverviewWithoutCollectionsHasNoRowsForThem() {
        XCTAssertTrue(OverviewRows.collections(OverviewContent()).isEmpty)
    }

    func testEveryProjectStatusHasItsWords() {
        for key in ["inProgress", "longTerm", "done", "archived"] {
            XCTAssertNotNil(OverviewRows.status(key), key)
        }
        XCTAssertNil(OverviewRows.status("unheard"))
        XCTAssertNil(OverviewRows.status(nil))
    }

    func testCollectionRowsOpenTheirCollectionAndCountNothing() {
        let rows = OverviewRows.collections(
            OverviewContent(collections: [
                OverviewCollection(
                    databaseId: "d1", ownerModuleId: "events", name: "Events", icon: "calendar", color: "#FF3B30"
                )
            ])
        )
        XCTAssertEqual(rows.map(\.trailing), [.none])
        XCTAssertEqual(rows.map(\.target), [.collection(ownerModuleId: "events", databaseId: "d1")])
        XCTAssertEqual(rows.map(\.identifier), [OverviewIdentifiers.collectionPrefix + "events"])
    }

    // MARK: - Shared projects
    func testTheListedSpacesMakeNoCardOfTheirOwn() {
        let content = OverviewContent(
            projects: [OverviewProject(id: "p1", name: "Alldots", color: nil, status: nil)],
            collections: [
                OverviewCollection(databaseId: "d1", ownerModuleId: "events", name: "Events", icon: nil, color: nil)
            ],
            spaces: [OverviewSpace(id: "s1", name: "Family")]
        )
        let sections = OverviewRows.sections(content)
        XCTAssertEqual(
            sections.map(\.titleKey),
            ["overview.section.main", "overview.section.projects", "overview.section.collections"]
        )
        XCTAssertFalse(sections.flatMap(\.rows).map(\.target).contains(.space(id: "s1")))
    }

    func testOnlyTheRootOfASharedProjectCarriesTheMark() {
        let rows = OverviewRows.projects(OverviewContent(projects: [
            OverviewProject(id: "p1", name: "Cottage", color: nil, status: nil, isShared: true),
            OverviewProject(id: "p2", name: "Garden", color: nil, status: nil)
        ]))
        XCTAssertEqual(rows.map(\.isShared), [false, true, false])
    }

    @MainActor
    func testAMatchOfASharedProjectNamesItUnlessItIsThatProject() {
        let cases: [(SearchGroupType, isShared: Bool, spaceName: String?, named: String?)] = [
            (.project, true, "Home", nil),
            (.project, false, "Home", "Home"),
            (.task, false, "Home", "Home"),
            (.project, false, nil, nil)
        ]
        for (type, isShared, spaceName, named) in cases {
            let result = SearchResult(
                key: "k", itemId: "i", threadId: nil, databaseKey: nil, title: "Kitchen", subtitle: [], snippet: nil,
                journalType: nil, journalPeriod: nil, spaceName: spaceName, isShared: isShared
            )
            XCTAssertEqual(SearchResultRow(result: result, type: type).namedProject, named, "\(type) \(isShared)")
        }
    }

    func testTheProjectsThatDidNotLoadAreNamedInOneRow() {
        XCTAssertNil(OverviewRows.unavailableProjects(OverviewContent()))
        XCTAssertEqual(
            OverviewRows.unavailableProjects(OverviewContent(unavailableProjects: ["Cottage", "Garden"])),
            ["Cottage", "Garden"].formatted(.list(type: .and))
        )
    }

    func testTheOverviewOfASpaceHasTheTasksTheRecordingsPinnedProjectsAllProjectsAndTheCollectionsAndNothingElse() {
        let content = OverviewContent(
            accountEmail: "me@example.test",
            inboxPending: 4,
            mailUnread: 3,
            problemCount: 2,
            habitCount: 2,
            habitsScheduledToday: 1,
            projects: [OverviewProject(id: "p1", name: "Roof", color: nil, status: "inProgress")],
            collections: [
                OverviewCollection(databaseId: "d1", ownerModuleId: "files", name: "Files", icon: nil, color: nil)
            ],
            transcriptsEnabled: true,
            financeEnabled: true,
            habitsEnabled: true,
            spaces: [OverviewSpace(id: "s1", name: "Family")],
            inSpace: true
        )
        let sections = OverviewRows.sections(content)
        XCTAssertEqual(
            sections.map(\.titleKey),
            ["overview.section.main", "overview.section.projects", "overview.section.collections"]
        )
        let targets = sections.flatMap(\.rows).map(\.target)
        XCTAssertEqual(
            targets,
            [
                .tasks, .recordings, .allProjects, .project(id: "p1"),
                .collection(ownerModuleId: "files", databaseId: "d1")
            ]
        )
        let forbidden: [OverviewTarget] = [.inbox, .mail, .habits, .finance, .profile, .space(id: "s1")]
        for target in forbidden {
            XCTAssertFalse(targets.contains(target), "\(target) is not offered in a space")
        }
        XCTAssertEqual(sections.flatMap(\.rows).map(\.trailing).filter { $0 != .none }, [])
    }

    func testASpaceOffersItsRecordingsWhateverTheTranscriptsSwitchOfThePersonSays() {
        for transcripts in [true, false] {
            let content = OverviewContent(transcriptsEnabled: transcripts, inSpace: true)
            XCTAssertEqual(OverviewRows.main(content).map(\.target), [.tasks, .recordings], "\(transcripts)")
        }
    }

    func testAnEmptySpaceStillOffersItsTasksItsRecordingsAndAllProjects() {
        let sections = OverviewRows.sections(OverviewContent(inSpace: true))
        XCTAssertEqual(sections.flatMap(\.rows).map(\.target), [.tasks, .recordings, .allProjects])
    }

    // MARK: - Search scopes
    func testEverySearchScopeHasOneChipAndAllComesFirst() {
        XCTAssertEqual(SearchScope.all.count, SearchGroupType.allCases.count + 1)
        XCTAssertNil(SearchScope.all[0].type)
        XCTAssertEqual(Set(SearchScope.all.map(\.identifier)).count, SearchScope.all.count)
    }
}
