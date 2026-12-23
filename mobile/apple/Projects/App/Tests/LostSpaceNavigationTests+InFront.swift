import CoreKit
import NavigatorUI
import XCTest

@testable import Alldots

// MARK: - Something else in front
extension LostSpaceNavigationTests {

    @MainActor
    func testAPersonalReplyOverAPageOfTheSpaceStaysAndTheSpaceClosesOnceItsPageIsInFront() async throws {
        let (scene, lost, window) = try await makeScene()
        let overview = try await registeredStack(.overview, of: scene)
        scene.navigation.push(.space(spaceId: "s1", name: "Family", tab: .overview), in: .overview)
        scene.mailRouter(in: .overview).showThread(threadId: "t1")
        scene.mailRouter(in: .overview).showCompose(reply)
        try await eventually { overview.presented == .mailCompose(reply) }

        lost.send("s1")
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertEqual(overview.presented, .mailCompose(reply), "The person's reply must stay with what is typed in it")
        XCTAssertEqual(overview.navigator.count, 2)
        XCTAssertFalse(scene.navigation.lostSpace.isShown)

        overview.dismissPresented()
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertEqual(overview.top, .mailThread(threadId: "t1", tab: .overview), "The person's thread is in front now")
        XCTAssertFalse(scene.navigation.lostSpace.isShown)

        overview.navigator.pop()

        try await eventually { scene.navigation.lostSpace.isShown }
        XCTAssertEqual(overview.navigator.count, 0, "The space's page must close once it is in front")
        XCTAssertTrue(scene.navigation.lostSpace.isShown, "The person must be told that the space is gone")
        window.close()
    }

    @MainActor
    func testAPersonalPageOverAPageOfTheSpaceStaysAndNoNoticeFollowsWhenBothLeftTheStack() async throws {
        let (scene, lost, window) = try await makeScene()
        let overview = try await registeredStack(.overview, of: scene)
        let own = AppDestination.collectionItem(itemId: "p8", databaseKey: "projects", tab: .overview)
        let space = AppDestination.space(spaceId: "s1", name: "Family", tab: .overview)
        scene.navigation.push(space, in: .overview)
        scene.navigation.push(own, in: .overview)
        try await eventually { overview.navigator.count == 2 }

        lost.send("s1")
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertEqual(overview.top, own)
        XCTAssertFalse(scene.navigation.lostSpace.isShown)

        overview.navigator.popAll()
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertFalse(scene.navigation.lostSpace.isShown, "The space was never in front again")

        // Past the context, which forgets the loss itself when a screen of the space opens.
        overview.push(space)
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(overview.top, space, "A space no stack held anything of is not remembered as lost")
        window.close()
    }

    @MainActor
    func testAPersonalReplyInsideTheSheetOfAnEventOfTheSpaceStaysAndTheSheetClosesAfterIt() async throws {
        let (scene, lost, window) = try await makeScene()
        let overview = try await registeredStack(.overview, of: scene)
        scene.navigation.push(.space(spaceId: "s1", name: "Family", tab: .overview), in: .overview)
        scene.navigation.showDetails(kind: .event, id: "e1", from: .overview, opening: .page, space: "s1")
        try await eventually { scene.navigation.stack(for: .overview) !== overview }
        let sheet = try await registeredStack(.overview, of: scene)
        scene.mailRouter(in: .overview).showCompose(reply)
        try await eventually { sheet.presented == .mailCompose(reply) }

        lost.send("s1")
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertEqual(sheet.presented, .mailCompose(reply), "The person's reply must stay with what is typed in it")
        XCTAssertNotNil(overview.presented, "The sheet the reply was opened in must stay under it")
        XCTAssertFalse(scene.navigation.lostSpace.isShown)

        sheet.dismissPresented()

        try await eventually { scene.navigation.lostSpace.isShown }
        XCTAssertNil(overview.presented, "The event's sheet must close once it is in front")
        XCTAssertEqual(overview.navigator.count, 0)
        XCTAssertTrue(scene.navigation.lostSpace.isShown, "The person must be told that the space is gone")
        window.close()
    }

    @MainActor
    func testASheetOfTheSpaceClosesAtOnce() async throws {
        let (scene, lost, window) = try await makeScene()
        let overview = try await registeredStack(.overview, of: scene)
        scene.navigation.push(
            .collectionItem(itemId: "p8", databaseKey: "projects", tab: .overview),
            in: .overview
        )
        scene.navigation.showDetails(kind: .task, id: "k1", from: .overview, space: "s1")
        try await eventually { overview.presented != nil }

        lost.send("s1")

        try await eventually { scene.navigation.lostSpace.isShown }
        XCTAssertNil(overview.presented)
        XCTAssertEqual(overview.navigator.count, 0)
        XCTAssertTrue(scene.navigation.lostSpace.isShown, "The person must be told that the space is gone")
        window.close()
    }

    @MainActor
    func testASecondLostSpaceClosesOnATabWhoseEventSheetClosedWithTheFirst() async throws {
        let (scene, lost, window) = try await makeScene()
        let overview = try await registeredStack(.overview, of: scene)
        scene.navigation.push(.space(spaceId: "s1", name: "Family", tab: .overview), in: .overview)
        scene.navigation.showDetails(kind: .event, id: "e1", from: .overview, opening: .page, space: "s1")
        try await eventually { scene.navigation.stack(for: .overview) !== overview }
        lost.send("s1")
        try await eventually { scene.navigation.stack(for: .overview) === overview }
        scene.navigation.lostSpace.isShown = false
        scene.navigation.push(.space(spaceId: "s2", name: "Club", tab: .overview), in: .overview)
        try await eventually { overview.navigator.count == 1 }

        lost.send("s2")

        try await eventually { scene.navigation.lostSpace.isShown }
        XCTAssertEqual(overview.navigator.count, 0, "The second space's page must close")
        XCTAssertTrue(scene.navigation.lostSpace.isShown, "The person must be told that the space is gone")
        window.close()
    }

    @MainActor
    func testAPageOfTheSpaceWhoseItemIsGoneClosesWithTheNoticeOnceItIsInFront() async throws {
        let space = RecordingSpaceModels()
        let (scene, lost, window) = try await makeScene(space: space)
        let overview = try await registeredStack(.overview, of: scene)
        scene.navigation.push(
            .collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview, space: "s1"),
            in: .overview
        )
        try await eventually { space.items == ["p1"] }
        scene.navigation.push(.collectionItem(itemId: "p8", databaseKey: "projects", tab: .overview), in: .overview)
        try await eventually { overview.navigator.count == 2 }
        lost.send("s1")
        try await Task.sleep(for: .milliseconds(300))
        try XCTUnwrap(space.itemModels.last).publish(ItemState(deleted: true, inSpace: true))
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(overview.navigator.count, 2)

        overview.navigator.pop()

        try await eventually { scene.navigation.lostSpace.isShown }
        XCTAssertEqual(overview.navigator.count, 0)
        XCTAssertTrue(scene.navigation.lostSpace.isShown, "The page must not leave without the notice")
        window.close()
    }

    @MainActor
    func testAPersonalPageInsideTheSheetStaysWhenThePageOfTheSpaceUnderItFindsItsItemGone() async throws {
        let space = RecordingSpaceModels()
        let (scene, lost, window) = try await makeScene(space: space)
        let overview = try await registeredStack(.overview, of: scene)
        scene.navigation.showDetails(kind: .event, id: "e1", from: .overview, opening: .page, space: "s1")
        try await eventually { scene.navigation.stack(for: .overview) !== overview }
        let sheet = try await registeredStack(.overview, of: scene)
        let own = AppDestination.collectionItem(itemId: "p8", databaseKey: "projects", tab: .overview)
        scene.navigation.push(
            .collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview, space: "s1"),
            in: .overview
        )
        try await eventually { space.items == ["p1"] }
        scene.navigation.push(own, in: .overview)
        try await eventually { sheet.navigator.count == 2 }

        lost.send("s1")
        try await Task.sleep(for: .milliseconds(300))
        try XCTUnwrap(space.itemModels.last).publish(ItemState(deleted: true, inSpace: true))
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertEqual(sheet.top, own, "The page of the space must not leave under the person's own and take it along")
        XCTAssertEqual(sheet.navigator.count, 2)
        XCTAssertFalse(scene.navigation.lostSpace.isShown)

        sheet.navigator.pop()

        try await eventually { scene.navigation.lostSpace.isShown }
        XCTAssertNil(overview.presented, "The event's sheet must close once its page of the space is in front")
        XCTAssertTrue(scene.navigation.lostSpace.isShown, "The person must be told that the space is gone")
        window.close()
    }

    /// The server refused the member the page of the event, so the sheet shows its Podrobnosti alone, and the page's
    /// own stack still shows what opens over them.
    @MainActor
    func testAPersonalReplyStaysWhenThePodrobnostiUnderItFindTheEventOfTheLostSpaceGone() async throws {
        let space = RecordingSpaceModels()
        let (scene, lost, window) = try await makeRefusedEventSheet(of: space)
        let sheet = try await registeredStack(.overview, of: scene)
        scene.mailRouter(in: .overview).showCompose(reply)
        try await eventually { sheet.presented == .mailCompose(reply) }

        try await Task.sleep(for: .milliseconds(300))

        lost.send("s1")
        try XCTUnwrap(space.itemDetailsModels.last).emit(.deleted)
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(sheet.presented, .mailCompose(reply), "The person's reply must stay with what is typed in it")
        XCTAssertFalse(scene.navigation.lostSpace.isShown)

        sheet.dismissPresented()

        try await eventually { scene.navigation.lostSpace.isShown }
        XCTAssertNil(overview(of: scene)?.presented, "The event's sheet must close once it is in front")
        XCTAssertTrue(scene.navigation.lostSpace.isShown, "The person must be told that the space is gone")
        window.close()
    }

    /// An event the server no longer has asks its Podrobnosti to close, which would close what is open over them too.
    @MainActor
    func testThePodrobnostiOfAnEventThatIsGoneStayOpenWhileAPersonalReplyIsOverThem() async throws {
        let space = RecordingSpaceModels()
        let (scene, _, window) = try await makeRefusedEventSheet(of: space)
        let sheet = try await registeredStack(.overview, of: scene)
        scene.mailRouter(in: .overview).showCompose(reply)
        try await eventually { sheet.presented == .mailCompose(reply) }
        try await Task.sleep(for: .milliseconds(300))

        try XCTUnwrap(space.itemDetailsModels.last).emit(.deleted)
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(sheet.presented, .mailCompose(reply), "The person's reply must stay with what is typed in it")
        XCTAssertTrue(scene.navigation.stack(for: .overview) === sheet, "The event's sheet must stay under it")

        sheet.dismissPresented()

        try await eventually { scene.navigation.stack(for: .overview) !== sheet }
        XCTAssertFalse(scene.navigation.stack(for: .overview) === sheet, "The sheet must close once nothing covers it")
        window.close()
    }

    @MainActor
    func testNothingClosesUnderTheWakeGuardAndTheSpaceClosesOnceItIsGone() {
        let (context, stack) = makeStack(holding: [space, .inbox(tab: .overview)])
        var requested: [AppTab] = []
        let subscription = context.tabRequests.sink { requested.append($0) }
        context.closeSpace("s1")
        context.isBlocked = true
        stack.navigator.pop()

        context.closeLostSpaces()

        XCTAssertFalse(context.lostSpace.isShown, "No notice may show above the wake guard")
        XCTAssertEqual(stack.top, space)

        context.isBlocked = false

        XCTAssertTrue(context.lostSpace.isShown)
        XCTAssertEqual(requested, [.overview])
        XCTAssertNil(stack.top)
        subscription.cancel()
    }

    @MainActor
    func testANewScreenOfASpaceThePersonIsInvitedToAgainStaysOpenUntilTheSpaceIsLostAgain() {
        let (context, _) = makeStack(holding: [space, .inbox(tab: .overview)])
        context.closeSpace("s1")
        let calendar = NavigatorStackAdapter(Navigator(configuration: .init()))
        context.register(calendar, for: .calendar)

        context.push(space, in: .calendar)
        context.closeLostSpaces()

        XCTAssertEqual(calendar.top, space)
        XCTAssertFalse(context.lostSpace.isShown)

        context.closeSpace("s1")

        XCTAssertNil(calendar.top)
        XCTAssertTrue(context.lostSpace.isShown)
    }

    @MainActor
    func testTheEndOfTheSessionForgetsTheLostSpaces() {
        let (context, _) = makeStack(holding: [space, .inbox(tab: .overview)])
        context.closeSpace("s1")

        context.reset()
        let next = NavigatorStackAdapter(Navigator(configuration: .init()))
        next.push(space)
        context.register(next, for: .overview)

        XCTAssertEqual(next.top, space)
        XCTAssertFalse(context.lostSpace.isShown)
    }

    @MainActor
    func testAStackKeepsWhatItHoldsWhenItsRootAppearsUnderASheetWithItsOwnStack() {
        let (context, stack) = makeStack(holding: [space])
        context.cover(.overview, with: Navigator(configuration: .init()))
        let sheet = context.stack(for: .overview)

        context.register(stack.navigator, for: .overview)

        XCTAssertTrue(context.stack(for: .overview) === sheet, "The sheet's stack must stay the tab's")
        XCTAssertEqual(context.layers(of: .overview).count, 2)
    }

    @MainActor
    func testATabGetsItsStackBackWhicheverOfTwoSheetsThatCloseTogetherGoesFirst() {
        for isLowerFirst in [true, false] {
            let (context, stack) = makeStack(holding: [])
            let lower = Navigator(configuration: .init())
            let upper = Navigator(configuration: .init())
            context.cover(.overview, with: lower)
            context.cover(.overview, with: upper)

            context.cover(.overview, with: lower)
            for sheet in isLowerFirst ? [lower, upper] : [upper, lower] { context.uncover(.overview, from: sheet) }

            XCTAssertTrue(context.stack(for: .overview) === stack, "lower first: \(isLowerFirst)")
            XCTAssertEqual(context.layers(of: .overview).count, 1)
        }
    }
}

// MARK: - Helpers
private extension LostSpaceNavigationTests {

    var space: AppDestination { .space(spaceId: "s1", name: "Family", tab: .overview) }

    /// A context whose Overview tab has a stack that holds `destinations`, outside any window.
    @MainActor
    func makeStack(holding destinations: [AppDestination]) -> (NavigationContext, NavigatorStackAdapter) {
        let context = NavigationContext()
        let stack = NavigatorStackAdapter(Navigator(configuration: .init()))
        context.register(stack, for: .overview)
        destinations.forEach { context.push($0, in: .overview) }
        return (context, stack)
    }

    /// The Overview tab's own stack.
    @MainActor
    func overview(of scene: AppComposition) -> (any StackNavigating)? {
        scene.navigation.layers(of: .overview).first
    }

    /// The sheet of an event of the space `s1`, whose models are `space`, over the Overview's root; the server refused
    /// the page of the event.
    @MainActor
    func makeRefusedEventSheet(
        of space: RecordingSpaceModels
    ) async throws -> (AppComposition, ScriptedLostSpaces, SceneWindow) {
        space.meetingState = MeetingState(
            phase: .error, failure: .unauthorized, inSpace: true, readOnly: true, pageRefused: true
        )
        let (scene, lost, window) = try await makeScene(space: space)
        let overview = try await registeredStack(.overview, of: scene)
        scene.navigation.showDetails(kind: .event, id: "e1", from: .overview, opening: .page, space: "s1")
        try await eventually {
            space.itemDetails == ["e1"] && scene.navigation.stack(for: .overview) !== overview
        }
        return (scene, lost, window)
    }
}
