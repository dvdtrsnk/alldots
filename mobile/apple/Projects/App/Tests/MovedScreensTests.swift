import CoreKit
import NavigatorUI
import XCTest

@testable import Alldots

/// Where each screen is once items moved between tenants.
final class MovedScreensTests: XCTestCase {

    // MARK: - Fixtures
    private struct Case {
        let name: String
        /// The destination in the tenant `space`.
        let destination: (_ space: String?) -> AppDestination
        /// Where it is after a move of the one item `p1`, nil when it stays.
        var one: ((_ to: String?) -> AppDestination)?
        /// Where it is after a move of everything of `p1`, nil when it stays.
        var all: ((_ to: String?) -> AppDestination)?
    }

    /// The destinations that the space carries and follow the item or everything of its project.
    private var following: [Case] {
        let byKey = CollectionTarget.ofItem(databaseKey: "files", relationKey: "projects", itemId: "p1")
        let filter = CollectionTarget.matching(
            databaseKey: "tasks", databaseId: "d1", filterJson: "{\"id\":\"p1\"}", subtreeOf: nil, relatedTo: nil
        )
        let filterMoved = CollectionTarget.matching(
            databaseKey: "tasks", databaseId: nil, filterJson: "{\"id\":\"p1\"}", subtreeOf: nil, relatedTo: nil
        )
        let projects = CollectionTarget.whole(databaseKey: "projects", databaseId: "d1")
        let projectsMoved = CollectionTarget.whole(databaseKey: "projects", databaseId: nil)
        let byId = CollectionTarget.matching(
            databaseKey: nil, databaseId: "d1", filterJson: "", subtreeOf: "p1", relatedTo: nil
        )
        let start = TasksStart(tab: .all, projectId: "p1")
        func same(_ make: @escaping (String?) -> AppDestination) -> Case {
            Case(name: "\(make(nil))", destination: make, one: make, all: make)
        }
        return [
            same { .collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview, space: $0) },
            same { .itemSheet(itemId: "p1", databaseKey: "books", tab: .overview, space: $0) },
            same { .notes(itemId: "p1", tab: .overview, space: $0) },
            same { .transcript(recordingId: "p1", tab: .overview, space: $0) },
            same { .sempProjectAgent(projectId: "p1", tab: .overview, space: $0) },
            same { .details(ItemDetailsTarget(kind: .task, id: "p1", tab: .overview, space: $0)) },
            same { .details(ItemDetailsTarget(kind: .event, id: "p1@2026-12-25", tab: .overview, space: $0)) },
            same { .tasks(start, tab: .overview, space: $0) },
            same { .collection(byKey, tab: .overview, space: $0) },
            Case(
                name: "a collection by filter",
                destination: { .collection(filter, tab: .overview, space: $0) },
                one: { .collection(filterMoved, tab: .overview, space: $0) },
                all: { .collection(filterMoved, tab: .overview, space: $0) }
            ),
            Case(
                name: "a whole collection",
                destination: { .collection(projects, tab: .overview, space: $0) },
                all: { .collection(projectsMoved, tab: .overview, space: $0) }
            ),
            Case(
                name: "a collection with no database key",
                destination: { .collection(byId, tab: .overview, space: $0) },
                one: { .collectionItem(itemId: "p1", databaseKey: nil, tab: .overview, space: $0) },
                all: { .collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview, space: $0) }
            ),
            Case(
                name: "recordings",
                destination: { .recordings(tab: .overview, space: $0) },
                all: { .recordings(tab: .overview, space: $0) }
            )
        ]
    }

    /// The destinations no move concerns.
    private let staying: [AppDestination] = [
        .pending(title: "x"), .profile(), .sleepPlan(night: nil), .sleepNight(night: "2026-12-25"), .calendars,
        .invitations, .projectSharing(projectId: "p1", tab: .overview), .newItem(day: "2026-12-25"),
        .inbox(tab: .overview), .mailThread(threadId: "p1", tab: .overview), .mailFolders(tab: .overview),
        .mailCompose(.new), .sempStatus, .appBlockingSettings, .habits(tab: .overview),
        .calendarAgenda(day: "2026-12-25")
    ]

    private func move(_ id: String, _ from: String?, _ target: String?, everything: Bool = false) -> MovedItem {
        MovedItem(itemId: id, from: from, to: target, everything: everything)
    }

    // MARK: - Destinations
    @MainActor
    func testEachDestinationFollowsAsTheTableSaysInBothDirections() {
        let directions: [(from: String?, target: String?)] = [(nil, "s1"), ("s1", nil), ("s1", "s2")]
        for (from, target) in directions {
            for item in following {
                let start = item.destination(from)
                XCTAssertEqual(start.moved(by: move("p1", from, target)), item.one?(target) ?? start, "\(item.name)")
                let whole = move("p1", from, target, everything: true)
                XCTAssertEqual(start.moved(by: whole), item.all?(target) ?? start, "\(item.name)")
                XCTAssertEqual(start.moved(by: move("other", from, target)), start, "\(item.name)")
                let elsewhere = move("p1", "elsewhere", target, everything: true)
                XCTAssertEqual(start.moved(by: elsewhere), start, "\(item.name)")
            }
            for destination in staying {
                XCTAssertEqual(destination.moved(by: move("p1", from, target, everything: true)), destination)
            }
        }
    }

    @MainActor
    func testThereAndBackAgainIsTheFirstAddressButForWhatCannotKeepIt() {
        // A collection loses its database's id on the way, and one without a key becomes a page.
        let lossy = ["a whole collection", "a collection by filter", "a collection with no database key"]
        for item in following where !lossy.contains(item.name) {
            let start = item.destination(nil)
            let there = start.moved(by: move("p1", nil, "s1", everything: true))
            XCTAssertEqual(there.moved(by: move("p1", "s1", nil, everything: true)), start, item.name)
        }
    }

    @MainActor
    func testTheSpaceOverviewRunsAndTheMailOfAProject() {
        let conversations = AppDestination.projectMail(projectId: "p1", tab: .overview, space: "s1")
        let conversation = AppDestination.projectMailThread(threadId: "t1", tab: .overview, space: "s1")
        let ended = move("p1", "s1", nil, everything: true)
        let own = AppDestination.mailList(MailListStart(projectId: "p1"), title: nil, tab: .overview)
        XCTAssertEqual(conversations.moved(by: ended), own)
        XCTAssertEqual(conversation.moved(by: ended), own)
        XCTAssertEqual(conversation.moved(by: move("p1", "s1", nil)), conversation)
        XCTAssertEqual(
            conversations.moved(by: move("p1", "s1", "s2", everything: true)),
            .projectMail(projectId: "p1", tab: .overview, space: "s2")
        )
        XCTAssertEqual(conversations.moved(by: move("other", "s1", nil)), conversations)

        let toShared = move("p1", nil, "s1")
        let back = move("p1", "s1", nil, everything: true)
        let inSpace = MailListStart(spaceProject: MailSpaceProjectRef(spaceId: "s1", projectId: "p1"))

        XCTAssertEqual(
            AppDestination.space(spaceId: "s1", name: "Family", tab: .overview).moved(by: back),
            .collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview)
        )
        let run = AppDestination.sempSpaceRun(runId: "r1", messageId: nil, tab: .overview, space: "s1")
        XCTAssertEqual(run.moved(by: back), .sempProjectAgent(projectId: "p1", tab: .overview))
        XCTAssertEqual(
            run.moved(by: move("p1", "s1", "s2", everything: true)),
            .sempSpaceRun(runId: "r1", messageId: nil, tab: .overview, space: "s2")
        )
        for personal in [
            AppDestination.mailList(MailListStart(projectId: "p1"), title: nil, tab: .overview),
            .projectMailSignals(projectId: "p1", tab: .overview)
        ] {
            XCTAssertEqual(personal.moved(by: toShared), conversations)
        }
        let returned = AppDestination.mailList(inSpace, title: nil, tab: .overview).moved(by: back)
        guard case .mailList(let start, _, _) = returned else { return XCTFail("\(returned)") }
        XCTAssertEqual(start.projectId, "p1")
        XCTAssertNil(start.spaceProject)
    }

    // MARK: - Record of moves
    @MainActor
    func testAScreenCountsOnlyTheMovesAfterItOpenedAndARepeatedMoveChangesNothing() {
        let moved = MovedScreens()
        let item = move("p1", nil, "s1", everything: true)
        let project = AppDestination.collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview)

        let early = moved.opened()
        moved.record(item)
        moved.record(item)

        XCTAssertEqual(moved.count, 1)
        XCTAssertEqual(moved.address(of: project, openedAt: early).space, "s1")
        XCTAssertNil(moved.address(of: project, openedAt: moved.count).space)

        moved.reset()
        XCTAssertEqual(moved.count, 0)
        XCTAssertNil(moved.address(of: project, openedAt: 0).space)
    }

    @MainActor
    func testAScreenOpenedAtAnOldAddressFollowsAMoveToldAgain() {
        let moved = MovedScreens()
        let item = move("p1", nil, "s1", everything: true)
        let project = AppDestination.collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview)
        moved.record(item)

        let late = moved.opened()
        moved.record(item)

        XCTAssertEqual(moved.address(of: project, openedAt: late).space, "s1")
    }

    // MARK: - Stacks
    @MainActor
    func testAStackAnswersTheCurrentAddresses() {
        let moved = MovedScreens()
        let stack = NavigatorStackAdapter(Navigator(configuration: .init()), moved: moved)
        let project = AppDestination.collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview)
        stack.push(project)
        stack.presentSheet(.itemSheet(itemId: "p1", databaseKey: "projects", tab: .overview))

        moved.record(move("p1", nil, "s1", everything: true))

        XCTAssertEqual(stack.top?.space, "s1")
        XCTAssertTrue(stack.holds(space: "s1"))
        XCTAssertEqual(stack.presented?.space, "s1")
    }

    @MainActor
    func testACoveredTabAndTheStackOfASheetAnswerTheCurrentAddresses() {
        let context = NavigationContext()
        let tabStack = NavigatorStackAdapter(Navigator(configuration: .init()), moved: context.moved)
        context.register(tabStack, for: .calendar)
        context.presentSheet(
            .details(ItemDetailsTarget(kind: .event, id: "e1", tab: .calendar)),
            from: .calendar
        )
        let sheetStack = NavigatorStackAdapter(Navigator(configuration: .init()), moved: context.moved)
        context.cover(.calendar, with: sheetStack)
        sheetStack.push(.collectionItem(itemId: "p1", databaseKey: "projects", tab: .calendar))

        context.moved.record(move("p1", nil, "s1", everything: true))

        XCTAssertEqual(sheetStack.top?.space, "s1")
        XCTAssertTrue(sheetStack.holds(space: "s1"))
        XCTAssertEqual(context.layers(of: .calendar).count, 2)
    }
}
