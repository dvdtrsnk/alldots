import CoreKit
import MacKit
@testable import MacShell
import XCTest

@MainActor
final class MacSidebarTests: XCTestCase {

    func testTheRowsOfTheAppModulesShowUnderTheConditionsOfTheOverview() {
        let ids = { (content: OverviewContent?) in MacSidebarItem.areas(content).map(\.id) }
        let always = ["semp", "inbox", "journal", "calendar", "mail", "tasks"]
        XCTAssertEqual(ids(nil), always)
        XCTAssertEqual(ids(OverviewContent(habitCount: 0, habitsEnabled: true)), always)
        XCTAssertEqual(
            ids(OverviewContent(
                habitCount: 1, transcriptsEnabled: true, financeEnabled: true, habitsEnabled: true,
                appBlockingEnabled: true
            )),
            always + ["habits", "recordings", "finance", "appBlocking"]
        )
    }

    func testARowCountsOnlyWhatThereIs() {
        let content = OverviewContent(
            inboxPending: 2, habitCount: 3, habitsScheduledToday: 3, habitsDoneToday: 1, habitsEnabled: true
        )
        let badges = Dictionary(uniqueKeysWithValues: MacSidebarItem.areas(content, requests: 4).map {
            ($0.id, $0.badge)
        })
        XCTAssertEqual(badges["semp"], .waiting(4))
        XCTAssertNil(MacSidebarItem.areas(content)[0].badge)
        XCTAssertEqual(badges["inbox"], .waiting(2))
        XCTAssertEqual(badges["mail"], .some(nil))
        XCTAssertEqual(badges["habits"], .progress(done: 1, total: 3))
    }

    func testARowIsHighlightedForEveryPageOfItsPlace() {
        let expected: [(MacDestination, MacDestination, Bool)] = [
            (.journal(), .journal(JournalPageRef(kind: .day, period: "2026-12-21")), true),
            (.calendar(), .invitations, true),
            (.mail(), .mail(MailListStart(folderId: "f")), true),
            (.mail(), .mail(MailListStart(projectId: "p")), false),
            (.tasks(), .tasks(TasksStart(tab: .all)), true),
            (.tasks(), .tasks(TasksStart(projectId: "p")), false),
            (.allProjects, .project(id: "p"), false),
            (.inbox, .habits, false),
            (people(), people(), true),
            (people(), people(spaceId: "s"), false),
            (.allProjects, .collection(.whole(databaseKey: "projects", databaseId: nil), spaceId: "s"), false)
        ]
        for (row, page, isPlace) in expected { XCTAssertEqual(row.isPlace(of: page), isPlace, "\(row) \(page)") }
    }

    private func people(spaceId: String? = nil) -> MacDestination {
        .collection(.whole(databaseKey: "people", databaseId: nil), spaceId: spaceId)
    }

    func testTheAvatarShowsTheInitialsOfTheNameOrOfTheAddress() {
        XCTAssertEqual(MacInitials.text(name: "David Novák", email: nil), "DN")
        XCTAssertEqual(MacInitials.text(name: nil, email: "jana.mala@x.cz"), "JM")
        XCTAssertEqual(MacInitials.text(name: nil, email: "jana@x.cz"), "JA")
        XCTAssertNil(MacInitials.text(name: nil, email: nil))
    }
}
