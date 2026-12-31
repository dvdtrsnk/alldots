import CoreKit
import NavigatorUI
import SwiftUI
import XCTest

@testable import Alldots

/// The navigation of a shown `AppScene` on its real NavigatorUI stacks: each tab registers its own stack, a route
/// reaches the stack of its tab with its presentation, and the scene provides each destination's screen. A
/// password-reset link opens the window's "Set a new password" sheet, which nothing may open or keep above the wake
/// guard.
final class AppSceneNavigationTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testEveryTabRegistersItsOwnStack() async throws {
        for tab in [AppTab.overview, .calendar, .journal] {
            let window = try SceneWindow(closedAfter: self)
            let scene = AppComposition(models: SignedInModels())
            try await window.show(AppScene(composition: scene, selectedTab: tab))
            let stack = try await registeredStack(tab, of: scene)
            XCTAssertEqual(stack.navigator.count, 0, "A new scene shows the root of the \(tab) tab")
            window.close()
        }
    }

    @MainActor
    func testAPushedDestinationShowsItsScreenOnTheStackOfItsTab() async throws {
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: SignedInModels())
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(.overview, of: scene)

        scene.navigation.push(.pending(title: "Inbox"), in: .overview)
        XCTAssertEqual(overview.navigator.count, 1, "The destination must be pushed onto the Overview stack")
        XCTAssertNil(overview.navigator.presentingSheetOrCover, "The destination must not be presented")
        try await eventually { window.stackTitle == "Inbox" }
        XCTAssertEqual(window.stackTitle, "Inbox", "The Overview tab must show the pushed screen on top")
        XCTAssertFalse(window.presentsSheet)
        window.close()
    }

    @MainActor
    func testASharedProjectsMailShowsItsScreensOverTheModelsOfItsSpace() async throws {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(.overview, of: scene)

        scene.navigation.push(.projectMail(projectId: "p1", tab: .overview, space: "s1"), in: .overview)
        try await eventually { space.projectMail == ["p1"] }
        scene.navigation.push(.projectMailThread(threadId: "t1", tab: .overview, space: "s1"), in: .overview)
        try await eventually { space.projectMailThreads == ["t1"] }

        XCTAssertEqual(overview.navigator.count, 2)
        XCTAssertEqual(space.projectMail, ["p1"])
        XCTAssertEqual(space.projectMailThreads, ["t1"])
        window.close()
    }

    @MainActor
    func testTheAppBlockingSettingsShowTheirScreenOnTheOverviewStack() async throws {
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: SignedInModels())
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(.overview, of: scene)

        scene.navigation.push(.appBlockingSettings, in: .overview)

        XCTAssertEqual(overview.navigator.count, 1, "The settings must be pushed onto the Overview stack")
        XCTAssertNil(overview.navigator.presentingSheetOrCover)
        try await eventually { window.stackTitle?.isEmpty == false }
        window.close()
    }

    @MainActor
    func testTheTasksOfAProjectOpenedOnTheJournalStackOpenOnTheJournalStack() async throws {
        let models = SignedInModels()
        let header = ItemHeader(
            itemId: "p1",
            databaseId: "db",
            databaseKey: "projects",
            databaseName: "Projects",
            icon: nil,
            color: nil,
            title: "Project"
        )
        models.scriptedItem = ScriptedItemScreenModel(
            state: ItemState(phase: .content, header: header),
            effects: [.openCollection(databaseId: "t", databaseKey: "tasks", filterJson: "{}", relationKey: nil)]
        )
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene, selectedTab: .journal))
        let journal = try await registeredStack(.journal, of: scene)
        let projectTasks = AppDestination.tasks(TasksStart(tab: .all, projectId: "p1"), tab: .journal)

        scene.navigation.showItem(itemId: "p1", databaseKey: "projects", from: .journal)
        try await eventually { journal.top == projectTasks }

        XCTAssertEqual(journal.top, projectTasks, "The project's tasks must open on the Journal stack, over its item")
        XCTAssertEqual(journal.navigator.count, 2)
        window.close()
    }

    @MainActor
    func testASheetIsPresentedOverTheStackOfItsTab() async throws {
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: SignedInModels())
        try await window.show(AppScene(composition: scene, selectedTab: .calendar))
        let calendar = try await registeredStack(.calendar, of: scene)

        scene.navigation.presentSheet(.pending(title: "Profile"), from: .calendar)
        XCTAssertEqual(calendar.navigator.presentingSheetOrCover as? AppDestination, .pending(title: "Profile"))
        XCTAssertEqual(calendar.navigator.count, 0, "The sheet must be presented, not pushed")
        try await eventually { calendar.navigator.isPresenting && window.presentsSheet }
        XCTAssertTrue(calendar.navigator.isPresenting, "The Calendar stack must present the sheet")
        XCTAssertTrue(window.presentsSheet, "The window must show the sheet")
        window.close()
    }

    // MARK: - Undo
    @MainActor
    func testAChangeThatCannotBeTakenBackShowsAnAlertOverTheScene() async throws {
        let models = SignedInModels()
        let undo = ScriptedUndoModel()
        models.scriptedUndo = undo
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        _ = try await registeredStack(.overview, of: scene)
        XCTAssertFalse(window.presentsSheet, "No alert may show before a change fails")

        undo.fail(.rejected)

        try await eventually { window.presentsSheet }
        XCTAssertTrue(window.presentsSheet, "A change the server refused to take back must tell the person")
        window.close()
    }

    // MARK: - Password-reset links
    @MainActor
    func testAPasswordResetLinkShowsTheSetANewPasswordSheetForItsToken() async throws {
        let models = SignedInModels()
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        _ = try await registeredStack(.overview, of: scene)

        scene.navigation.openPasswordReset(try resetLink(token: "first"))

        try await eventually { window.presentsSheet && models.passwordResetTokens == ["first"] }
        XCTAssertTrue(window.presentsSheet, "The window must show the Set a new password sheet")
        XCTAssertEqual(models.passwordResetTokens, ["first"], "The sheet must be the form of the link's token")
        window.close()
    }

    @MainActor
    func testAPasswordResetLinkClosesTheSheetOfAStackFirst() async throws {
        let models = SignedInModels()
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene, selectedTab: .calendar))
        let calendar = try await registeredStack(.calendar, of: scene)
        try await presentSettledSheet(over: calendar, of: scene, in: window)

        scene.navigation.openPasswordReset(try resetLink(token: "first"))

        // On macOS the navigation state of the sheet's content outlives its window, so `isPresenting` stays true;
        // what the stack presents tells whether its sheet is closed.
        try await eventually {
            calendar.navigator.presentingSheetOrCover == nil && window.presentsSheet
                && models.passwordResetTokens == ["first"]
        }
        XCTAssertNil(calendar.navigator.presentingSheetOrCover, "The stack's sheet must be closed")
        XCTAssertTrue(window.presentsSheet, "The window must show the Set a new password sheet instead")
        XCTAssertEqual(models.passwordResetTokens, ["first"])
        window.close()
    }

    @MainActor
    func testALaterPasswordResetLinkReplacesTheSheetOfTheFirst() async throws {
        let models = SignedInModels()
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        _ = try await registeredStack(.overview, of: scene)
        scene.navigation.openPasswordReset(try resetLink(token: "first"))
        try await eventually { window.presentsSheet && models.passwordResetTokens == ["first"] }

        scene.navigation.openPasswordReset(try resetLink(token: "second"))

        try await eventually { window.presentsSheet && models.passwordResetTokens == ["first", "second"] }
        XCTAssertEqual(models.passwordResetTokens, ["first", "second"], "The second link must get its own form")
        XCTAssertEqual(scene.navigation.passwordReset.link?.token, "second")
        XCTAssertTrue(window.presentsSheet)
        window.close()
    }

    @MainActor
    func testAnotherAddressOpensNothingAndClosesNothing() async throws {
        let models = SignedInModels()
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene, selectedTab: .calendar))
        let calendar = try await registeredStack(.calendar, of: scene)
        try await presentSettledSheet(over: calendar, of: scene, in: window)

        for text in ["alldots://oauth?state=s&code=c", "https://alldots.app/?page=login#token=first"] {
            scene.navigation.openPasswordReset(try XCTUnwrap(URL(string: text)))
        }
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertNil(scene.navigation.passwordReset.link)
        XCTAssertTrue(models.passwordResetTokens.isEmpty, "No Set a new password form may be made")
        XCTAssertEqual(calendar.navigator.presentingSheetOrCover as? AppDestination, .pending(title: "Profile"))
        window.close()
    }

    // MARK: - Session
    @MainActor
    func testAnOpenSempChatIsClosedWhenTheSessionEnds() async throws {
        let models = SignedInModels()
        let session = ScriptedSessionScreenModel(
            state: .signedIn(SessionUser(email: "a@b.cz", role: "member", serverUrl: "https://s.example"))
        )
        models.scriptedSession = session
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        _ = try await registeredStack(.overview, of: scene)
        scene.sempChat.present(.latest)
        XCTAssertTrue(scene.sempChat.isPresented)

        session.publish(.signedOut)

        try await eventually { !scene.sempChat.isPresented }
        XCTAssertFalse(scene.sempChat.isPresented, "The chat of the ended session must not open again on sign-in")
        window.close()
    }

    @MainActor
    func testTheStacksOfTheEndedSessionAreForgottenWhenTheSessionEnds() async throws {
        let models = SignedInModels()
        let session = ScriptedSessionScreenModel(
            state: .signedIn(SessionUser(email: "a@b.cz", role: "member", serverUrl: "https://s.example"))
        )
        models.scriptedSession = session
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(.overview, of: scene)
        scene.navigation.showItem(itemId: "p1", databaseKey: "projects", from: .overview)
        try await eventually { overview.navigator.count == 1 }

        session.publish(.signedOut)

        try await eventually { scene.navigation.stack(for: .overview) == nil }
        XCTAssertNil(scene.navigation.stack(for: .overview), "A route of the next session must not reach this stack")
        window.close()
    }

    @MainActor
    func testAMissionThatStartsRingingClosesTheSetANewPasswordSheet() async throws {
        let models = SignedInModels()
        let guardModel = ScriptedWakeGuardScreenModel(state: WakeGuardState())
        models.scriptedWakeGuard = guardModel
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        _ = try await registeredStack(.overview, of: scene)
        scene.navigation.openPasswordReset(try resetLink(token: "first"))
        try await eventually { window.presentsSheet }

        guardModel.publish(WakeGuardState(phase: .scanning, codeCount: 1))

        try await eventually { scene.navigation.isBlocked && !window.presentsSheet }
        XCTAssertTrue(scene.navigation.isBlocked)
        XCTAssertNil(scene.navigation.passwordReset.link)
        XCTAssertFalse(window.presentsSheet, "No sheet may stay above the wake guard")
        window.close()
    }

    @MainActor
    func testWhileAMissionRingsAPasswordResetLinkOpensNothingAndAfterItOpensAgain() async throws {
        let models = SignedInModels()
        let guardModel = ScriptedWakeGuardScreenModel(state: WakeGuardState(phase: .scanning, codeCount: 1))
        models.scriptedWakeGuard = guardModel
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        _ = try await registeredStack(.overview, of: scene)
        XCTAssertTrue(scene.navigation.isBlocked)

        scene.navigation.openPasswordReset(try resetLink(token: "first"))
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertNil(scene.navigation.passwordReset.link)
        XCTAssertFalse(window.presentsSheet, "A link must not open a sheet above the wake guard")
        XCTAssertTrue(models.passwordResetTokens.isEmpty)

        guardModel.publish(WakeGuardState())
        try await eventually { !scene.navigation.isBlocked }
        scene.navigation.openPasswordReset(try resetLink(token: "second"))

        try await eventually { window.presentsSheet && models.passwordResetTokens == ["second"] }
        XCTAssertTrue(window.presentsSheet, "Once the guard is gone a link opens its sheet again")
        XCTAssertEqual(models.passwordResetTokens, ["second"])
        window.close()
    }
}

// MARK: - Helpers
private extension AppSceneNavigationTests {

    /// The stack registered for `tab`, once the tab's stack appeared and registered.
    @MainActor
    func registeredStack(_ tab: AppTab, of scene: AppComposition) async throws -> NavigatorStackAdapter {
        try await eventually { scene.navigation.stack(for: tab) != nil }
        return try XCTUnwrap(
            scene.navigation.stack(for: tab) as? NavigatorStackAdapter,
            "The \(tab) tab must register its NavigatorUI stack"
        )
    }

    /// Presents a sheet over the Calendar stack and returns once it finished appearing, as a sheet the person has open
    /// has.
    @MainActor
    func presentSettledSheet(
        over calendar: NavigatorStackAdapter,
        of scene: AppComposition,
        in window: SceneWindow
    ) async throws {
        scene.navigation.presentSheet(.pending(title: "Profile"), from: .calendar)
        try await eventually { calendar.navigator.isPresenting && window.presentsSheet }
        XCTAssertTrue(window.presentsSheet, "The window must show the Calendar stack's sheet")
        try await Task.sleep(for: .milliseconds(800))
    }

    /// The password-reset link the server mails for `token`.
    func resetLink(token: String) throws -> URL {
        try XCTUnwrap(URL(string: "https://alldots.app/?page=password-reset#token=\(token)"))
    }
}

// MARK: - Item links
extension AppSceneNavigationTests {

    @MainActor
    func testAnItemLinkOpenedInsideATabReachesTheStackOfThatTab() async throws {
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: SignedInModels())
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(.overview, of: scene)
        scene.navigation.pagePath = { _, _ in [] }

        overview.navigator.push(ItemLinkOpener())

        // The screen that opens the link, and the item over it.
        try await eventually { overview.navigator.count == 2 }
        XCTAssertEqual(overview.navigator.count, 2)
        window.close()
    }
}

/// A screen of a tab that opens an item link as soon as it shows, with the action its tab gives it.
private struct ItemLinkOpener: NavigationDestination {

    var body: some View { Content() }

    private struct Content: View {

        @Environment(\.openURL)
        private var openURL

        var body: some View {
            Color.clear.onAppear {
                if let url = URL(string: "alldots://items/i1") { openURL(url) }
            }
        }
    }
}
