import XCTest

@testable import CoreKit

/// Drives the real Kotlin screens of a shared space through the native bridges, and the model of the lost spaces. A
/// test has no server and no signed-in session, so a screen shows its unauthorized failure; what a role does to a
/// screen is checked with the mapping tests and the Kotlin tests.
final class SharedSpaceScreenModelTests: XCTestCase {

    // MARK: - The screens of a space
    @MainActor
    func testEveryScreenOfASpaceIsTheBridgeOfItsKotlinViewModelAndKnowsItIsInASpace() throws {
        let space = isolatedFactory().makeSpace(spaceId: "s1")
        XCTAssertTrue(try XCTUnwrap(space.makeOverview() as? SharedOverviewScreenModel).viewModel.state.value.inSpace)
        let tasks = try XCTUnwrap(space.makeTasks(start: TasksStart()) as? SharedTasksScreenModel)
        XCTAssertTrue(tasks.state.inSpace)
        let details = try XCTUnwrap(space.makeItemDetails(kind: .task, itemId: "t1") as? SharedItemDetailsScreenModel)
        XCTAssertTrue(details.state.inSpace)
        let collection = try XCTUnwrap(
            space.makeCollection(target: .whole(databaseKey: "projects", databaseId: nil))
                as? SharedCollectionScreenModel
        )
        XCTAssertTrue(collection.state.inSpace)
        let item = try XCTUnwrap(space.makeItem(itemId: "i1", databaseKey: "projects") as? SharedItemScreenModel)
        XCTAssertTrue(item.state.inSpace)
        let page = space.makeNoteEditor(source: .page(itemId: "n1", titleEditable: true))
        XCTAssertNotNil(page as? SharedNoteEditorScreenModel)
        let agent = space.makeSempProjectAgent(projectId: "p1")
        XCTAssertNotNil(agent as? SharedSempProjectAgentScreenModel)
        XCTAssertTrue(agent.state.inSpace)
        let run = space.makeSempRun(runId: "r1", messageId: nil)
        XCTAssertNotNil(run as? SharedSempRunScreenModel)
        XCTAssertTrue(run.state.inSpace)
    }

    @MainActor
    func testTheRecordingsRecorderAndTranscriptOfASpaceAreTheBridgesOfItsKotlinViewModels() throws {
        let space = isolatedFactory().makeSpace(spaceId: "s1")
        XCTAssertNotNil(space.makeRecordings() as? SharedRecordingsScreenModel)
        XCTAssertNotNil(space.makeRecorder(eventId: nil) as? SharedRecorderScreenModel)
        XCTAssertNotNil(space.makeRecorder(eventId: "e1") as? SharedRecorderScreenModel)
        let meeting = try XCTUnwrap(space.makeMeeting(eventId: "e1") as? SharedMeetingScreenModel)
        XCTAssertTrue(meeting.state.inSpace)
        XCTAssertTrue(meeting.state.transcriptsEnabled)
        let transcript = try XCTUnwrap(space.makeTranscript(transcriptId: "r1") as? SharedTranscriptScreenModel)
        XCTAssertTrue(transcript.state.inSpace)
        XCTAssertFalse(transcript.state.readOnly)
    }

    @MainActor
    func testTheTranscriptOfThePersonalFactoryIsNotInASpace() throws {
        let transcript = try XCTUnwrap(
            isolatedFactory().makeTranscript(transcriptId: "r1") as? SharedTranscriptScreenModel
        )
        XCTAssertFalse(transcript.state.inSpace)
    }

    @MainActor
    func testTheScreensOfThePersonalFactoryAreNotInASpace() throws {
        let factory = isolatedFactory()
        XCTAssertFalse(try XCTUnwrap(factory.makeTasks(start: TasksStart()) as? SharedTasksScreenModel).state.inSpace)
        XCTAssertFalse(
            try XCTUnwrap(factory.makeItem(itemId: "i1", databaseKey: nil) as? SharedItemScreenModel).state.inSpace
        )
    }

    @MainActor
    func testASpaceWithoutASessionIsUnauthorized() async {
        let space = isolatedFactory().makeSpace(spaceId: "s1")
        let collection = space.makeCollection(target: .whole(databaseKey: "projects", databaseId: nil))
        let loaded = await waitForState(collection) { $0.phase != .loading }
        XCTAssertEqual(loaded?.failure, .unauthorized)
        XCTAssertEqual(loaded?.inSpace, true)
        let tasks = space.makeTasks(start: TasksStart())
        let tasksLoaded = await waitForState(tasks) { $0.phase != .loading }
        XCTAssertEqual(tasksLoaded?.phase, .failure(.unauthorized))
    }

    @MainActor
    func testASpaceIsTheSameSpaceUntilItIsLost() throws {
        let factory = isolatedFactory()
        let first = try XCTUnwrap(factory.makeSpace(spaceId: "s1") as? SharedSpaceScreenModelFactory)
        let again = try XCTUnwrap(factory.makeSpace(spaceId: "s1") as? SharedSpaceScreenModelFactory)
        let other = try XCTUnwrap(factory.makeSpace(spaceId: "s2") as? SharedSpaceScreenModelFactory)
        XCTAssertTrue(first.space === again.space)
        XCTAssertFalse(first.space === other.space)
        XCTAssertEqual(other.space.spaceId, "s2")
    }

    @MainActor
    func testReleasingTheBridgesOfASpaceClosesTheirKotlinViewModels() throws {
        let space = isolatedFactory().makeSpace(spaceId: "s1")
        var tasks: SharedTasksScreenModel? = try XCTUnwrap(
            space.makeTasks(start: TasksStart()) as? SharedTasksScreenModel
        )
        var collection: SharedCollectionScreenModel? = try XCTUnwrap(
            space.makeCollection(target: .whole(databaseKey: "projects", databaseId: nil))
                as? SharedCollectionScreenModel
        )
        let leases = try [XCTUnwrap(tasks?.lease), XCTUnwrap(collection?.lease)]
        XCTAssertTrue(leases.allSatisfy { !$0.isClosed })
        tasks = nil
        collection = nil
        XCTAssertTrue(leases.allSatisfy(\.isClosed))
    }

    // MARK: - The mail of a project
    @MainActor
    func testTheMailScreensOfAProjectRelayTheirStateAndTakeActions() async throws {
        let space = isolatedFactory().makeSpace(spaceId: "s1")
        let list = try XCTUnwrap(space.makeProjectMail(projectId: "p1") as? SharedProjectMailScreenModel)
        let thread = try XCTUnwrap(
            space.makeProjectMailThread(threadId: "th1") as? SharedProjectMailThreadScreenModel
        )

        let listed = await waitForState(list) { $0.phase != .loading }
        XCTAssertEqual(listed?.phase, .error)
        XCTAssertEqual(listed?.failure, Failed(kind: .unauthorized))
        let read = await waitForState(thread) { $0.phase != .loading }
        XCTAssertEqual(read?.phase, .error)
        XCTAssertEqual(read?.failure, .unauthorized)

        let loadedList = list.viewModel.state.value
        let loadedThread = thread.viewModel.state.value
        list.send(.retry)
        thread.send(.retry)
        XCTAssertFalse(list.viewModel.state.value === loadedList, "Retry must start a new load of the list")
        XCTAssertFalse(thread.viewModel.state.value === loadedThread, "Retry must start a new load of the thread")

        list.send(.open(threadId: "th1"))
        thread.send(.open(fileItemId: "f1"))
        let listEffect = await firstEffect(of: list)
        XCTAssertEqual(listEffect, .openThread(threadId: "th1", spaceId: "s1"))
        let threadEffect = await firstEffect(of: thread)
        XCTAssertEqual(threadEffect, .openFile(fileItemId: "f1", spaceId: "s1"))
    }

    @MainActor
    func testReleasingTheMailBridgesOfAProjectClosesTheirKotlinViewModels() throws {
        let space = isolatedFactory().makeSpace(spaceId: "s1")
        var models: [any AnyObject] = [
            space.makeProjectMail(projectId: "p1"),
            space.makeProjectMailThread(threadId: "th1")
        ]
        let leases = try [
            XCTUnwrap((models[0] as? SharedProjectMailScreenModel)?.lease),
            XCTUnwrap((models[1] as? SharedProjectMailThreadScreenModel)?.lease)
        ]
        XCTAssertTrue(leases.allSatisfy { !$0.isClosed })
        models.removeAll()
        XCTAssertTrue(leases.allSatisfy(\.isClosed))
    }

    // MARK: - The lost spaces
    @MainActor
    func testTheLostSpacesOfTheSharedFactoryAreTheBridgeOfTheKotlinFlow() async throws {
        let lost = try XCTUnwrap(isolatedFactory().makeLostSpaces() as? SharedLostSpaces)
        // Nothing is lost without a session; the stream stays open until its observer goes away.
        let received = Received<String>()
        let arrived = XCTestExpectation(description: "A space was lost")
        arrived.isInverted = true
        let observer = Task { @MainActor in
            for await id in lost.ids() {
                received.values.append(id)
                arrived.fulfill()
            }
        }
        await fulfillment(of: [arrived], timeout: 0.3)
        observer.cancel()
        XCTAssertEqual(received.values, [])
    }

    @MainActor
    func testAScriptedLostSpaceReachesEveryObserverOnceAndAFinishEndsThem() async {
        let lost = ScriptedLostSpaces()
        let first = lost.ids()
        let second = lost.ids()
        lost.send("s1")
        lost.send("s2")
        lost.finish()
        var firstIds: [String] = []
        for await id in first { firstIds.append(id) }
        var secondIds: [String] = []
        for await id in second { secondIds.append(id) }
        XCTAssertEqual(firstIds, ["s1", "s2"])
        XCTAssertEqual(secondIds, ["s1", "s2"])
    }
}

// MARK: - Helpers
private extension SharedSpaceScreenModelTests {

    /// The first effect a new observer of `model` receives, or `nil` when none arrives within `timeout` seconds.
    @MainActor
    func firstEffect<Model: ScreenModel>(of model: Model, timeout: TimeInterval = 5) async -> Model.Effect? {
        let received = Received<Model.Effect>()
        let arrived = XCTestExpectation(description: "An effect arrived")
        let observer = Task { @MainActor in
            for await effect in model.effects() {
                received.values.append(effect)
                arrived.fulfill()
                return
            }
        }
        _ = await XCTWaiter.fulfillment(of: [arrived], timeout: timeout)
        observer.cancel()
        return received.values.first
    }

    /// The first state of `model` that matches `predicate`, or `nil` when none arrives within `timeout` seconds.
    @MainActor
    func waitForState<Model: ScreenModel>(
        _ model: Model,
        timeout: TimeInterval = 5,
        until predicate: @escaping @Sendable (Model.State) -> Bool
    ) async -> Model.State? {
        let found = Received<Model.State>()
        let matched = XCTestExpectation(description: "A matching state arrived")
        let observer = Task { @MainActor in
            for await state in model.states() where predicate(state) {
                found.values.append(state)
                matched.fulfill()
                return
            }
        }
        _ = await XCTWaiter.fulfillment(of: [matched], timeout: timeout)
        observer.cancel()
        return found.values.first
    }
}

/// Values a test task received on the main actor.
@MainActor
private final class Received<Value> {

    // MARK: - Properties
    var values: [Value] = []
}
