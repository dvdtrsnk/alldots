import CoreKit
import SharingFeature
import XCTest

@testable import Alldots

/// Where the sharing of a project leads: its sheet, the accepted project, the list of projects and the invitations,
/// also from a tapped notification.
final class SharingNavigationTests: XCTestCase {

    // MARK: - Properties
    private let tabs: [AppTab] = [.overview, .calendar, .journal]

    private func project(_ id: String, space: String) -> AppDestination {
        .collectionItem(itemId: id, databaseKey: "projects", tab: .overview, space: space)
    }

    // MARK: - Tests
    @MainActor
    func testShareOfAProjectPresentsItsSheetOverTheTabOfTheProjectAlsoInASpace() {
        for space in [nil, "s1"] {
            for tab in tabs {
                let context = NavigationContext()
                let stack = SharingStackSpy()
                context.register(stack, for: tab)

                AppCollectionsRouter(context: context, tab: tab, space: space).showProjectSharing(projectId: "p1")

                XCTAssertEqual(stack.sheets, [.projectSharing(projectId: "p1", tab: tab)], "\(tab) \(space ?? "-")")
                XCTAssertNil(stack.sheets.first?.space, "The loss of a space must not close the sheet")
            }
        }
    }

    @MainActor
    func testAnAcceptedProjectLeavesTheProfileSheetAndIsPushedWithItsSpaceOnTheOverview() {
        for tab in [AppTab.overview, .calendar] {
            let context = NavigationContext()
            let stacks = registerAll(context)
            context.presentSheet(.profile(), from: tab)

            AppSharingRouter(context: context).openProject(projectId: "p1", spaceId: "s1", name: "Chalupa")

            XCTAssertNil(stacks[tab]?.presented, "\(tab)")
            XCTAssertEqual(stacks[.overview]?.pushed, [project("p1", space: "s1")], "\(tab)")
        }
    }

    @MainActor
    func testClosingTheProjectLeavesTheTabOnItsRootAndTheLossAfterwardsRaisesNoNotice() {
        let context = NavigationContext()
        let stacks = registerAll(context)
        context.push(project("p1", space: "s1"), in: .overview)
        context.presentSheet(.projectSharing(projectId: "p1", tab: .overview), from: .overview)

        AppSharingRouter(context: context, tab: .overview).closeProject()
        context.closeSpace("s1", name: nil)

        XCTAssertEqual(stacks[.overview]?.pushed, [])
        XCTAssertNil(stacks[.overview]?.presented)
        XCTAssertFalse(context.lostSpace.isShown)
    }

    @MainActor
    func testADeletionThatEndsAfterTheSheetWasClosedLeavesOnlyTheProjectsOwnPageInFront() {
        for (top, left) in [(project("p1", space: "s1"), true), (project("p2", space: "s1"), false)] {
            let context = NavigationContext()
            let stacks = registerAll(context)
            context.push(top, in: .overview)

            AppSharingRouter(context: context, tab: .overview, projectId: "p1").closeAbandonedProject()

            XCTAssertEqual(stacks[.overview]?.pushed, left ? [] : [top])
            guard left else { continue }
            context.closeSpace("s1", name: nil)
            XCTAssertFalse(context.lostSpace.isShown, "The page is gone, so the loss raises no notice")
        }
    }

    @MainActor
    func testADeletionThatEndsWhileAnotherSheetIsOverThePageLeavesThePageOnceTheSheetCloses() {
        let context = NavigationContext()
        let stacks = registerAll(context)
        context.push(project("p1", space: "s1"), in: .overview)
        context.presentSheet(.profile(), from: .overview)

        AppSharingRouter(context: context, tab: .overview, projectId: "p1").closeAbandonedProject()

        XCTAssertEqual(stacks[.overview]?.pushed, [project("p1", space: "s1")])
        XCTAssertEqual(stacks[.overview]?.presented, .profile())

        stacks[.overview]?.dismissPresented()
        context.closeLostSpaces()

        XCTAssertEqual(stacks[.overview]?.pushed, [])
    }

    @MainActor
    func testASecondDeletionDoesNotForgetTheOneWaitingForItsSheet() {
        let context = NavigationContext()
        let stacks = registerAll(context)
        context.push(project("p1", space: "s1"), in: .overview)
        context.presentSheet(.profile(), from: .overview)
        AppSharingRouter(context: context, tab: .overview, projectId: "p1").closeAbandonedProject()

        AppSharingRouter(context: context, tab: .overview, projectId: "p2").closeAbandonedProject()
        stacks[.overview]?.dismissPresented()
        context.closeLostSpaces()

        XCTAssertEqual(stacks[.overview]?.pushed, [])
    }

    @MainActor
    func testATypedInvitationIsKeptForItsOwnProjectAndEndsWithTheSession() {
        let context = NavigationContext()
        let draft = SharingDraft(email: "petr@example.test", role: .editor)
        let own = AppSharingRouter(context: context, projectId: "p1")

        own.keepDraft(draft)

        XCTAssertNil(AppSharingRouter(context: context, projectId: "p2").takeDraft())
        XCTAssertEqual(AppSharingRouter(context: context, projectId: "p1").takeDraft(), draft)
        XCTAssertNil(own.takeDraft())

        own.keepDraft(draft)
        context.reset()
        XCTAssertNil(own.takeDraft())
    }

    @MainActor
    func testTheWaitForAnAbandonedDeletionEndsWithTheSessionAndWithTheWindow() async throws {
        for endsSession in [true, false] {
            var context: NavigationContext? = NavigationContext()
            var cancelled = false
            AppSharingRouter(context: try XCTUnwrap(context), projectId: "p1").awaitAbandonedDeletion {
                try? await Task.sleep(for: .seconds(60))
                cancelled = Task.isCancelled
            }

            if endsSession { context?.reset() } else { context = nil }
            try await eventually { cancelled }

            XCTAssertTrue(cancelled, "session: \(endsSession)")
        }
    }

    @MainActor
    func testEachTargetOpensItsPlaceOverAnOpenSheet() {
        let targets: [(NotificationTarget, [AppDestination], [AppDestination])] = [
            (.projectInvitations, [], [.profile()]),
            (.project(id: "p1", spaceId: "s1"), [project("p1", space: "s1")], []),
            (.projects, [.collection(.whole(databaseKey: "projects", databaseId: nil), tab: .overview)], [])
        ]
        for (target, pushed, sheets) in targets {
            let context = NavigationContext()
            let stacks = registerAll(context)
            context.presentSheet(.calendars, from: .calendar)

            context.open(target, chat: SempChatPresenter())

            XCTAssertNil(stacks[.calendar]?.presented, "\(target)")
            XCTAssertEqual(stacks[.overview]?.pushed, pushed, "\(target)")
            XCTAssertEqual(stacks[.overview]?.sheets, sheets, "\(target)")
        }
    }

    @MainActor
    func testTheItemOfAFailedMoveOpensWhereItStayedOverWhateverIsShownAlsoBeforeTheTabsAre() {
        for space in [nil, "s1"] {
            for databaseKey in ["tasks", "events", "files", "projects"] {
                let context = NavigationContext()
                let stacks = registerAll(context)
                context.presentSheet(.profile(), from: .overview)

                context.open(.item(id: "i1", databaseKey: databaseKey, spaceId: space), chat: SempChatPresenter())

                let context2 = "\(databaseKey) \(space ?? "-")"
                XCTAssertNil(stacks[.overview]?.presented, context2)
                switch databaseKey {
                case "tasks", "events":
                    let kind: ItemKind = databaseKey == "tasks" ? .task : .event
                    XCTAssertEqual(
                        stacks[.calendar]?.sheets,
                        [.details(ItemDetailsTarget(kind: kind, id: "i1", tab: .calendar, space: space))],
                        context2
                    )
                default:
                    XCTAssertEqual(
                        stacks[.overview]?.pushed,
                        [.collectionItem(itemId: "i1", databaseKey: databaseKey, tab: .overview, space: space)],
                        context2
                    )
                }

                // With the app closed before, the route waits for its tab.
                let closed = NavigationContext()
                closed.open(.item(id: "i1", databaseKey: databaseKey, spaceId: space), chat: SempChatPresenter())
                let tab: AppTab = databaseKey == "tasks" || databaseKey == "events" ? .calendar : .overview
                let later = SharingStackSpy()
                closed.register(later, for: tab)
                XCTAssertEqual(later.pushed.count + later.sheets.count, 1, context2)
            }
        }
    }

    @MainActor
    func testATappedEventInTheWayClosesTheSheetAndOpensTheEventInItsTenant() {
        for space in [nil, "s1"] {
            let context = NavigationContext()
            let stacks = registerAll(context)
            context.presentSheet(.projectSharing(projectId: "p1", tab: .overview), from: .overview)

            AppSharingRouter(context: context, tab: .overview, projectId: "p1").openEvent(itemId: "e1", spaceId: space)

            XCTAssertEqual(
                stacks[.overview]?.sheets.last,
                .details(ItemDetailsTarget(kind: .event, id: "e1", tab: .overview, opening: .details, space: space)),
                space ?? "-"
            )
        }
    }

    @MainActor
    func testATargetWaitsForTheTabThatIsNotShownYet() {
        let context = NavigationContext()

        context.open(.project(id: "p1", spaceId: "s1"), chat: SempChatPresenter())
        let overview = SharingStackSpy()
        context.register(overview, for: .overview)

        XCTAssertEqual(overview.pushed, [project("p1", space: "s1")])
    }

    @MainActor
    func testNoTargetOpensAnythingWhileSomethingCoversTheWindow() {
        let targets: [NotificationTarget] = [.projectInvitations, .project(id: "p1", spaceId: "s1"), .projects]
        for target in targets {
            let context = NavigationContext()
            let stacks = registerAll(context)
            context.presentSheet(.calendars, from: .calendar)
            context.isBlocked = true

            context.open(target, chat: SempChatPresenter())

            XCTAssertEqual(stacks[.calendar]?.presented, .calendars, "\(target)")
            XCTAssertEqual(stacks[.overview]?.pushed, [], "\(target)")
            XCTAssertEqual(stacks[.overview]?.sheets, [], "\(target)")
        }
    }

    @MainActor
    func testTheRealSceneShowsTheCardOnTheOverviewAndAcceptingPushesThePageOverTheSpaceModels() async throws {
        let invitations = ScriptedProjectInvitationsScreenModel(
            state: ProjectInvitationsState(
                phase: .content,
                invitations: [
                    ProjectInvitationRow(
                        id: "i1", projectId: "p1", projectName: "Chalupa", inviterName: "David", role: .editor
                    )
                ]
            )
        )
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.scriptedProjectInvitations = invitations
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        try await eventually { invitations.observations > 0 }

        invitations.emit(.openProject(projectId: "p1", spaceId: "s1", name: "Chalupa"))

        try await eventually { space.items == ["p1"] }
        XCTAssertEqual(space.items, ["p1"], "The page of the accepted project is made over the models of its space")
        XCTAssertGreaterThan(invitations.observations, 0, "The overview observes the invitations of the card")
        window.close()
    }
}

// MARK: - Real scene
extension SharingNavigationTests {

    @MainActor
    func testTheRealSceneShowsTheSharingSheetOfAProject() async throws {
        let sharing = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .none))
        let models = SignedInModels()
        models.scriptedProjectSharing = sharing
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))

        scene.navigation.presentSheet(.projectSharing(projectId: "p1", tab: .overview), from: .overview)

        try await eventually { sharing.observations > 0 }
        XCTAssertGreaterThan(sharing.observations, 0, "The presented sheet observes the sharing of the project")
        window.close()
    }

    @MainActor
    func testTheRealProfileSheetShowsTheInvitations() async throws {
        let invitations = ScriptedProjectInvitationsScreenModel(state: ProjectInvitationsState(phase: .content))
        let models = SignedInModels()
        models.scriptedProjectInvitations = invitations
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        try await eventually { invitations.observations > 0 }
        let overviewObservations = invitations.observations

        scene.navigation.presentSheet(.profile(), from: .overview)

        try await eventually { invitations.observations > overviewObservations }
        XCTAssertGreaterThan(invitations.observations, overviewObservations, "The profile observes them too")
        window.close()
    }
}

// MARK: - Spies
private extension SharingNavigationTests {

    @MainActor
    func registerAll(_ context: NavigationContext) -> [AppTab: SharingStackSpy] {
        var stacks: [AppTab: SharingStackSpy] = [:]
        for tab in tabs {
            let stack = SharingStackSpy()
            context.register(stack, for: tab)
            stacks[tab] = stack
        }
        return stacks
    }
}

@MainActor
private final class SharingStackSpy: StackNavigating {

    // MARK: - Properties
    var pushed: [AppDestination] = []
    var sheets: [AppDestination] = []
    private(set) var presented: AppDestination?

    // MARK: - Protocol conformance
    var top: AppDestination? { pushed.last }

    func push(_ destination: AppDestination) {
        pushed.append(destination)
    }

    func presentSheet(_ destination: AppDestination) {
        sheets.append(destination)
        presented = destination
    }

    func dismissPresented() {
        presented = nil
    }

    func holds(space spaceId: String) -> Bool {
        presented?.space == spaceId || pushed.contains { $0.space == spaceId }
    }

    func showRoot() {
        presented = nil
        pushed = []
    }
}
