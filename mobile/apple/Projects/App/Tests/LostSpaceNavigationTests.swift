import CoreKit
import NavigatorUI
import XCTest

@testable import Alldots

/// A lost space closes the stacks that have something of the space in front, shows the Overview tab and tells the
/// person. The screens of another space and the person's own stay open, those over a page of the lost space too, until
/// something of the space is in front.
final class LostSpaceNavigationTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testALostSpaceClosesItsPushedAndPresentedScreensAndLeavesTheOthersAlone() async throws {
        let lost = ScriptedLostSpaces()
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.scriptedLostSpaces = lost
        models.spaceModels["s1"] = space
        models.spaceModels["s2"] = RecordingSpaceModels()
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(.overview, of: scene)
        let start = TasksStart()
        scene.navigation.push(projectPage("p1", in: "s1"), in: .overview)
        scene.navigation.push(.tasks(start, tab: .overview, space: "s1"), in: .overview)
        scene.navigation.presentSheet(
            .details(ItemDetailsTarget(kind: .task, id: "t1", tab: .overview, space: "s1")),
            from: .overview
        )
        try await eventually { space.itemDetails == ["t1"] && overview.navigator.presentingSheetOrCover != nil }
        scene.navigation.select(.calendar)
        let calendar = try await registeredStack(.calendar, of: scene)
        let otherSpace = AppDestination.collectionItem(
            itemId: "p9",
            databaseKey: "projects",
            tab: .calendar,
            space: "s2"
        )
        scene.navigation.push(otherSpace, in: .calendar)
        scene.navigation.select(.journal)
        let journal = try await registeredStack(.journal, of: scene)
        let own = AppDestination.collectionItem(itemId: "p8", databaseKey: "projects", tab: .journal)
        scene.navigation.push(own, in: .journal)
        try await eventually { scene.currentTab == .journal }

        lost.send("s1")

        try await eventually { overview.top == nil && overview.navigator.presentingSheetOrCover == nil }
        XCTAssertEqual(overview.navigator.count, 0, "The lost space's screens must close back to the overview's root")
        XCTAssertNil(overview.navigator.presentingSheetOrCover, "The lost space's sheet must close")
        try await eventually { scene.currentTab == .overview }
        XCTAssertEqual(scene.currentTab, .overview, "The scene must show the Overview tab")
        XCTAssertTrue(scene.navigation.lostSpace.isShown, "The person must be told that the space is gone")
        XCTAssertEqual(calendar.top, otherSpace, "Another space's screens must stay open")
        XCTAssertEqual(journal.top, own, "The person's own screens must stay open")
        window.close()
    }

    @MainActor
    func testALostSpaceClosesItsRecordingsAndTheTranscriptOfARecording() async throws {
        let lost = ScriptedLostSpaces()
        let models = SignedInModels()
        models.scriptedLostSpaces = lost
        models.spaceModels["s1"] = RecordingSpaceModels()
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(.overview, of: scene)
        scene.navigation.push(.recordings(tab: .overview, space: "s1"), in: .overview)
        scene.navigation.push(.transcript(recordingId: "r1", tab: .overview, space: "s1"), in: .overview)
        try await eventually { overview.navigator.count == 2 }

        lost.send("s1")

        try await eventually { overview.top == nil }
        XCTAssertEqual(overview.navigator.count, 0, "The lost space's recordings and transcript must close")
        XCTAssertTrue(scene.navigation.lostSpace.isShown, "The person must be told that the space is gone")
        window.close()
    }

    @MainActor
    func testALostSpaceClosesTheAgentOfItsProjectAndARunOfIt() async throws {
        let lost = ScriptedLostSpaces()
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.scriptedLostSpaces = lost
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(.overview, of: scene)
        scene.collectionsRouter(in: .overview, space: "s1").showProjectAgent(projectId: "p1")
        try await eventually { space.projectAgents == ["p1"] }
        scene.sempRouter(in: .overview, space: "s1").showRun(runId: "r1", messageId: nil, spaceId: nil)
        try await eventually { space.runs == ["r1"] }
        XCTAssertEqual(overview.navigator.count, 2)

        lost.send("s1")

        try await eventually { overview.top == nil }
        XCTAssertEqual(overview.navigator.count, 0, "The lost space's agent and run must close")
        window.close()
    }

    @MainActor
    func testARunOfASpaceInTheChatIsReadInTheSpaceAndClosesWithIt() async throws {
        let lost = ScriptedLostSpaces()
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.scriptedLostSpaces = lost
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        scene.sempChat.present(.approvals)
        scene.chatRouter.showRun(runId: "r1", messageId: nil, spaceId: "s1")
        try await eventually { space.runs == ["r1"] }

        lost.send("s1")

        try await eventually { scene.sempChat.path.isEmpty }
        XCTAssertEqual(scene.sempChat.root, .approvals, "The approvals hold every tenant's requests and must stay")
        XCTAssertTrue(scene.sempChat.isPresented)
        window.close()
    }

    @MainActor
    func testTheNoticeOfALostSpaceShowsOverTheScene() async throws {
        let lost = ScriptedLostSpaces()
        let models = SignedInModels()
        models.scriptedLostSpaces = lost
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        _ = try await registeredStack(.overview, of: scene)
        scene.navigation.push(projectPage("p1", in: "s1"), in: .overview)
        XCTAssertFalse(window.presentsSheet, "No notice may show before a space is lost")

        lost.send("s1")

        try await eventually { window.presentsSheet }
        XCTAssertTrue(window.presentsSheet, "The window must show the notice that the space is gone")
        window.close()
    }

    @MainActor
    func testALostSpaceNobodyShowsChangesNothing() async throws {
        let lost = ScriptedLostSpaces()
        let models = SignedInModels()
        models.scriptedLostSpaces = lost
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene, selectedTab: .calendar))
        let calendar = try await registeredStack(.calendar, of: scene)
        let own = AppDestination.collectionItem(itemId: "p8", databaseKey: "projects", tab: .calendar)
        scene.navigation.push(own, in: .calendar)

        lost.send("s1")
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertEqual(calendar.top, own)
        XCTAssertEqual(scene.currentTab, .calendar, "A space nobody looked at must not move the person")
        XCTAssertFalse(scene.navigation.lostSpace.isShown)
        window.close()
    }

    // MARK: - Helpers
    /// The page of the shared project `itemId` of the space, on the Overview tab.
    func projectPage(_ itemId: String, in space: String) -> AppDestination {
        .collectionItem(itemId: itemId, databaseKey: "projects", tab: .overview, space: space)
    }

    let reply = MailComposeStart.reply(sourceEmailId: "e1", mailboxId: "m1", mode: .reply)

    /// A scene in its window that is a member of the space `s1`, whose models are `space`, and of `s2`, and what tells
    /// it that a space is lost.
    @MainActor
    func makeScene(
        space: RecordingSpaceModels = RecordingSpaceModels()
    ) async throws -> (AppComposition, ScriptedLostSpaces, SceneWindow) {
        let lost = ScriptedLostSpaces()
        let models = SignedInModels()
        models.scriptedLostSpaces = lost
        models.spaceModels["s1"] = space
        models.spaceModels["s2"] = RecordingSpaceModels()
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        return (scene, lost, window)
    }

    /// The stack registered for `tab`, once the tab's stack appeared and registered.
    @MainActor
    func registeredStack(_ tab: AppTab, of scene: AppComposition) async throws -> NavigatorStackAdapter {
        try await eventually { scene.navigation.stack(for: tab) != nil }
        return try XCTUnwrap(
            scene.navigation.stack(for: tab) as? NavigatorStackAdapter,
            "The \(tab) tab must register its NavigatorUI stack"
        )
    }
}
