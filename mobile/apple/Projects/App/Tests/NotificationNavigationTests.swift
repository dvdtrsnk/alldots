import Combine
import CoreKit
import XCTest

@testable import Alldots

/// A tapped notification opens on the Calendar tab: a calendar change or an event's reminder the event, a task's
/// reminder the task, an invitation the invitations, also when the tap launched the app before the tab was shown.
final class NotificationNavigationTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testEveryTargetOpensOverTheCalendarStackAndSelectsTheCalendarTab() {
        let context = NavigationContext()
        let calendar = NotificationStackSpy()
        let overview = NotificationStackSpy()
        context.register(calendar, for: .calendar)
        context.register(overview, for: .overview)
        var selected: [AppTab] = []
        let subscription = context.tabRequests.sink { selected.append($0) }
        defer { subscription.cancel() }

        context.open(.event(id: "e1"), chat: SempChatPresenter())
        context.open(.task(id: "t1"), chat: SempChatPresenter())
        context.open(.invitations, chat: SempChatPresenter())

        XCTAssertEqual(
            calendar.sheets,
            [
                .details(ItemDetailsTarget(kind: .event, id: "e1", tab: .calendar)),
                .details(ItemDetailsTarget(kind: .task, id: "t1", tab: .calendar)),
                .invitations
            ]
        )
        XCTAssertEqual(selected, [.calendar, .calendar, .calendar])
        XCTAssertTrue(overview.sheets.isEmpty)
    }

    @MainActor
    func testATaskOfASpaceOpensItsDetailsInThatSpaceAndAPersonalTaskInNone() {
        let context = NavigationContext()
        let calendar = NotificationStackSpy()
        context.register(calendar, for: .calendar)

        context.open(.task(id: "t1", spaceId: "s1"), chat: SempChatPresenter())
        context.open(.task(id: "t2", spaceId: nil), chat: SempChatPresenter())

        XCTAssertEqual(
            calendar.sheets,
            [
                .details(ItemDetailsTarget(kind: .task, id: "t1", tab: .calendar, space: "s1")),
                .details(ItemDetailsTarget(kind: .task, id: "t2", tab: .calendar))
            ]
        )
    }

    @MainActor
    func testAnEventOfASpaceOpensItsDetailsInThatSpaceAndAPersonalEventInNone() {
        let context = NavigationContext()
        let calendar = NotificationStackSpy()
        context.register(calendar, for: .calendar)

        context.open(.event(id: "e1", spaceId: "s1"), chat: SempChatPresenter())
        context.open(.event(id: "e2", spaceId: nil), chat: SempChatPresenter())

        XCTAssertEqual(
            calendar.sheets,
            [
                .details(ItemDetailsTarget(kind: .event, id: "e1", tab: .calendar, space: "s1")),
                .details(ItemDetailsTarget(kind: .event, id: "e2", tab: .calendar))
            ]
        )
    }

    @MainActor
    func testATappedEventReminderOfASpaceOpensTheEventOverTheModelOfThatSpace() async throws {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene, selectedTab: .calendar))
        try await eventually { scene.navigation.stack(for: .calendar) != nil }

        scene.navigation.open(.event(id: "e1", spaceId: "s1"), chat: scene.sempChat)

        try await eventually { space.itemDetails == ["e1"] }
        XCTAssertEqual(space.itemDetailKinds, [.event])
        XCTAssertFalse(models.ownContentModels.contains("details"), "The details must not be made over own data")
        window.close()
    }

    @MainActor
    func testATaskOfALostSpaceClosesItsSheetAndTellsThePersonOnTheOverview() async throws {
        let lost = ScriptedLostSpaces()
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.scriptedLostSpaces = lost
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene, selectedTab: .calendar))
        try await eventually { scene.navigation.stack(for: .calendar) != nil }
        scene.navigation.open(.task(id: "t1", spaceId: "s1"), chat: scene.sempChat)
        try await eventually { space.itemDetails == ["t1"] }

        lost.send("s1")

        try await eventually { scene.currentTab == .overview && scene.navigation.lostSpace.isShown }
        XCTAssertEqual(scene.currentTab, .overview, "A lost space must leave the person on the Overview tab")
        XCTAssertTrue(scene.navigation.lostSpace.isShown, "The person must be told that the space is gone")
        XCTAssertNil(
            (scene.navigation.stack(for: .calendar) as? NavigatorStackAdapter)?.navigator.presentingSheetOrCover,
            "The task's sheet must close with its space"
        )
        window.close()
    }

    @MainActor
    func testARequestOfSempOpensTheChatOnTheApprovalsWithItUnlessTheWindowIsCovered() {
        let context = NavigationContext()
        let calendar = NotificationStackSpy()
        context.register(calendar, for: .calendar)
        let chat = SempChatPresenter()

        context.isBlocked = true
        context.open(.approval(id: "a1", spaceId: "s1"), chat: chat)
        XCTAssertFalse(chat.isPresented)

        context.isBlocked = false
        context.open(.approval(id: "a1", spaceId: "s1"), chat: chat)
        XCTAssertTrue(chat.isPresented)
        XCTAssertEqual(chat.root, .approval(id: "a1", spaceId: "s1"))
        XCTAssertTrue(calendar.sheets.isEmpty)
    }

    @MainActor
    func testATappedRequestOfASpaceMakesTheApprovalsWithThatRequestAndSpace() async throws {
        let models = SignedInModels()
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))

        scene.navigation.open(.approval(id: "a1", spaceId: "s1"), chat: scene.sempChat)

        try await eventually { !models.sempApprovals.isEmpty }
        XCTAssertEqual(models.sempApprovals, [["a1", "s1"]])
        window.close()
    }

    @MainActor
    func testARequestOfSempOpensOverThePageAnOpenChatShowsOnce() {
        let context = NavigationContext()
        let chat = SempChatPresenter()
        chat.present()

        context.open(.approval(id: "a1"), chat: chat)
        context.open(.approval(id: "a1"), chat: chat)
        XCTAssertEqual(chat.root, .latest)
        XCTAssertEqual(chat.path, [.approval(id: "a1", spaceId: nil)])

        context.open(.approval(id: "a1", spaceId: "s1"), chat: chat)
        XCTAssertEqual(chat.path, [.approval(id: "a1", spaceId: nil), .approval(id: "a1", spaceId: "s1")])
    }

    @MainActor
    func testATapBeforeTheCalendarIsShownOpensWhenItsStackRegistersOnce() {
        let context = NavigationContext()
        context.open(.invitations, chat: SempChatPresenter())
        context.open(.event(id: "e1"), chat: SempChatPresenter())

        let calendar = NotificationStackSpy()
        context.register(calendar, for: .calendar)
        context.register(calendar, for: .calendar)

        XCTAssertEqual(calendar.sheets, [.details(ItemDetailsTarget(kind: .event, id: "e1", tab: .calendar))])
    }

    @MainActor
    func testTheSceneOpensATappedNotificationThatWaitsAndOnlyOnce() {
        let shared = SharedDeviceNotifications(sessionStore: .memory)
        let notifications = AppNotifications(
            service: shared,
            alarms: shared,
            taskAlarms: shared,
            preferences: shared,
            center: SystemNotificationCenter(),
            environment: .sandbox,
            deviceServices: shared.deviceServices
        )
        let composition = AppComposition(models: SignedInModels(), notifications: notifications)
        let calendar = NotificationStackSpy()
        composition.navigation.register(calendar, for: .calendar)

        notifications.didOpen(["event_id": "e1", "calendar_id": "c1"])
        composition.openTappedNotification()
        composition.openTappedNotification()

        XCTAssertEqual(calendar.sheets, [.details(ItemDetailsTarget(kind: .event, id: "e1", tab: .calendar))])
    }
}

// MARK: - Spies
@MainActor
private final class NotificationStackSpy: StackNavigating {

    // MARK: - Properties
    private(set) var sheets: [AppDestination] = []

    // MARK: - Protocol conformance
    var top: AppDestination? { nil }

    func push(_ destination: AppDestination) {}

    func presentSheet(_ destination: AppDestination) {
        sheets.append(destination)
    }

    func dismissPresented() {}
}
