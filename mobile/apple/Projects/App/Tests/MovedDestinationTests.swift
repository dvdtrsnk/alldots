import CoreKit
import NavigatorUI
import XCTest

@testable import Alldots

/// The screens of the real scene when the items they show move to another tenant.
final class MovedDestinationTests: XCTestCase {

    @MainActor fileprivate lazy var models = SignedInModels()
    private let project = AppDestination.collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview)
    private let shared = MovedItem(itemId: "p1", from: nil, to: "s1", everything: true)

    // MARK: - Tests
    @MainActor
    func testAPageAsksTheNewTenantOnceForAMoveToldTwiceAlsoUnderALaterScreenAndASheet() async throws {
        let (scene, space, window) = try await scene()
        let stack = try XCTUnwrap(scene.navigation.stack(for: .overview) as? NavigatorStackAdapter)
        scene.navigation.push(project, in: .overview)
        scene.navigation.push(.inbox(tab: .overview), in: .overview)
        scene.navigation.presentSheet(.calendars, from: .overview)

        scene.navigation.moved.record(shared)
        scene.navigation.moved.record(shared)
        try await eventually { space.items == ["p1"] }
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertEqual(space.items, ["p1"])
        XCTAssertEqual(stack.navigator.count, 2)
        XCTAssertEqual(space.itemModels.first?.observations, 0, "The page made anew is covered, so it reads nothing")
        window.close()
    }

    @MainActor
    func testTheTasksOfAProjectStayTheSameScreen() async throws {
        let (scene, _, window) = try await scene()
        let tasks = AppDestination.tasks(TasksStart(tab: .all, projectId: "p1"), tab: .overview)
        scene.navigation.push(tasks, in: .overview)

        scene.navigation.moved.record(shared)
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertEqual(models.ownContentModels.filter { $0 == "tasks" }.count, 1, "They are made once, personally")
        XCTAssertEqual(tasks.moved(by: shared).screen, tasks.screen)
        window.close()
    }

    /// An open picker holds the item page, as a typed field does.
    @MainActor
    func testAHeldPageStaysAndIsExchangedOnceReleased() async throws {
        let (scene, first, window) = try await scene()
        let second = RecordingSpaceModels()
        models.spaceModels["s2"] = second
        scene.navigation.push(
            .collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview, space: "s1"),
            in: .overview
        )
        try await eventually { first.itemModels.first?.observations == 1 }
        let picker = PickerView(propertyKey: "areas", name: "Areas", loading: true, failure: nil, candidates: [])
        first.itemModels[0].publish(ItemState(picker: picker, inSpace: true))
        try await Task.sleep(for: .milliseconds(300))

        scene.navigation.moved.record(MovedItem(itemId: "p1", from: "s1", to: "s2", everything: true))
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(second.items, [])

        first.itemModels[0].publish(ItemState(inSpace: true))
        try await eventually { second.items == ["p1"] }

        XCTAssertEqual(second.items, ["p1"])
        window.close()
    }

    @MainActor
    func testTheTextTypedWhileThePageIsHeldIsSentExactlyOnceBeforeTheExchange() async throws {
        let (scene, first, window) = try await scene()
        let second = RecordingSpaceModels()
        models.spaceModels["s2"] = second
        scene.navigation.push(
            .collectionItem(itemId: "c1", databaseKey: "companies", tab: .overview, space: "s1"),
            in: .overview
        )
        try await eventually { first.itemModels.first?.observations == 1 }
        let header = ItemHeader(
            itemId: "c1", databaseId: "companies", databaseKey: "companies", databaseName: "Companies",
            icon: nil, color: nil, title: "Acme"
        )
        first.itemModels[0].publish(ItemState(phase: .content, header: header, inSpace: true))
        try await eventually { window.textField(reading: "Acme") != nil }
        let field = try XCTUnwrap(window.textField(reading: "Acme"))
        XCTAssertTrue(field.becomeFirstResponder())
        field.insertText(" Ltd")
        let typed = try XCTUnwrap(field.text)

        scene.navigation.moved.record(MovedItem(itemId: "c1", from: "s1", to: "s2", everything: true))
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(second.items, [], "A field that holds text keeps its page")

        field.resignFirstResponder()
        try await eventually { second.items == ["c1"] }

        XCTAssertEqual(second.items, ["c1"])
        XCTAssertEqual(first.itemModels[0].actions.filter { $0 == .edit(.rename(typed)) }.count, 1)
        window.close()
    }

    @MainActor
    func testAnEventsSheetKeepsThePageItShowsAndWhatThatPagePushed() async throws {
        let (scene, first, window) = try await scene()
        let second = RecordingSpaceModels()
        models.spaceModels["s2"] = second
        let event = ItemDetailsTarget(kind: .event, id: "e1", tab: .overview, opening: .page, space: "s1")
        scene.navigation.presentSheet(.details(event), from: .overview)
        try await eventually { first.meetings == ["e1"] && scene.navigation.layers(of: .overview).count == 2 }
        scene.navigation.push(.inbox(tab: .overview), in: .overview)
        let sheet = try XCTUnwrap(scene.navigation.stack(for: .overview) as? NavigatorStackAdapter)
        try await eventually { sheet.navigator.count == 1 }

        scene.navigation.moved.record(MovedItem(itemId: "e1", from: "s1", to: "s2", everything: false))
        try await eventually { second.meetings == ["e1"] }

        XCTAssertEqual(second.meetings, ["e1"])
        XCTAssertEqual(second.itemDetails, [])
        XCTAssertEqual(sheet.navigator.count, 1)
        XCTAssertEqual(sheet.top, .inbox(tab: .overview))
        window.close()
    }

    @MainActor
    func testTheTasksOfAProjectInASpaceAreReadWithThePersonsOwnModels() async throws {
        let (scene, _, window) = try await scene()

        scene.navigation.push(
            .tasks(TasksStart(tab: .all, projectId: "p1"), tab: .overview, space: "s1"),
            in: .overview
        )
        try await eventually { self.models.ownContentModels.contains("tasks") }

        XCTAssertTrue(models.ownContentModels.contains("tasks"))
        window.close()
    }

    @MainActor
    func testAMoveTheWatchTellsIsRecordedAndEndsTheRunsOfAProjectBackWithItsOwner() async throws {
        let lost = ScriptedLostSpaces()
        models.scriptedLostSpaces = lost
        let (scene, space, window) = try await scene()
        scene.sempChat.present(.approvals)
        scene.chatRouter.showRun(runId: "r1", messageId: nil, spaceId: "s1")
        try await eventually { space.runs == ["r1"] }

        lost.send(MovedItem(itemId: "p1", from: "s1", to: nil, everything: true))
        try await eventually { scene.sempChat.path.isEmpty }

        XCTAssertEqual(scene.navigation.moved.count, 1)
        XCTAssertTrue(scene.sempChat.path.isEmpty)
        window.close()
    }

    /// A refused page's stack keeps covering the tab; the page made after the event moved takes its place.
    @MainActor
    func testAPageMadeAnewAfterARefusalLeavesNoStackCoveringTheTab() async throws {
        let (scene, first, window) = try await scene()
        first.meetingState = MeetingState(
            phase: .error, failure: .unauthorized, inSpace: true, readOnly: true, pageRefused: true
        )
        let second = RecordingSpaceModels()
        models.spaceModels["s2"] = second
        let tabStack = try XCTUnwrap(scene.navigation.stack(for: .overview))
        scene.navigation.showDetails(kind: .event, id: "e1", from: .overview, opening: .page, space: "s1")
        try await eventually { first.itemDetails == ["e1"] && scene.navigation.stack(for: .overview) !== tabStack }

        scene.navigation.moved.record(MovedItem(itemId: "e1", from: "s1", to: "s2", everything: false))
        try await eventually { second.meetings == ["e1"] }
        scene.navigation.dismissAllPresented()
        try await eventually { scene.navigation.stack(for: .overview) === tabStack }

        XCTAssertTrue(scene.navigation.stack(for: .overview) === tabStack)
        XCTAssertEqual(scene.navigation.layers(of: .overview).count, 1)
        window.close()
    }

    @MainActor
    func testAScreenReleasedWithAWriteOnItsWayIsExchangedAfterTheWrite() async throws {
        let (scene, first, window) = try await scene()
        let second = try await showHeldProject(in: scene, of: first)

        first.itemModels[0].publish(ItemState(saving: true, inSpace: true))
        try await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(second.items, [], "The write is on its way")

        first.itemModels[0].publish(ItemState(inSpace: true))
        try await eventually(timeout: .seconds(1)) { second.items == ["p1"] }
        window.close()
    }

    @MainActor
    func testAWriteThatDoesNotEndKeepsAReleasedScreenTwoSecondsAtMost() async throws {
        let (scene, first, window) = try await scene()
        let second = try await showHeldProject(in: scene, of: first)

        let released = ContinuousClock.now
        first.itemModels[0].publish(ItemState(saving: true, inSpace: true))
        try await eventually(timeout: .seconds(4)) { second.items == ["p1"] }

        XCTAssertGreaterThanOrEqual(ContinuousClock.now - released, .seconds(2))
        window.close()
    }

    @MainActor
    func testAPageWhoseTitleIsBeingTypedStaysUntilTheTitleIsSent() async throws {
        let page = NoteEditorSource.page(itemId: "n1", titleEditable: true)
        let note = ScriptedNoteEditorScreenModel(
            state: NoteEditorState(phase: .content, title: "Old", titleEditable: true, maxIndent: 5)
        )
        models.scriptedNotes = [page: note]
        let (scene, space, window) = try await scene()
        scene.navigation.push(.notes(itemId: "n1", tab: .overview, trail: ["Top"]), in: .overview)
        try await eventually { window.textField(reading: "Old") != nil }
        let field = try XCTUnwrap(window.textField(reading: "Old"))
        XCTAssertTrue(field.becomeFirstResponder())
        field.insertText(" name")
        let typed = try XCTUnwrap(field.text)
        try await Task.sleep(for: .milliseconds(300))

        scene.navigation.moved.record(MovedItem(itemId: "n1", from: nil, to: "s1", everything: true))
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(space.notes, [], "A title that is being typed keeps its page")

        field.resignFirstResponder()
        try await eventually { space.notes == [page] }

        XCTAssertEqual(note.actions.filter { $0 == .setTitle(typed, shown: nil) }.count, 1)
        window.close()
    }

    // MARK: - Helpers
    /// Shows a project's page of the space "s1", held by its picker, and has the project moved to "s2".
    @MainActor
    private func showHeldProject(
        in scene: AppComposition,
        of first: RecordingSpaceModels
    ) async throws -> RecordingSpaceModels {
        let second = RecordingSpaceModels()
        models.spaceModels["s2"] = second
        scene.navigation.push(
            .collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview, space: "s1"),
            in: .overview
        )
        try await eventually { first.itemModels.first?.observations == 1 }
        let picker = PickerView(propertyKey: "areas", name: "Areas", loading: true, failure: nil, candidates: [])
        first.itemModels[0].publish(ItemState(picker: picker, inSpace: true))
        try await Task.sleep(for: .milliseconds(300))
        scene.navigation.moved.record(MovedItem(itemId: "p1", from: "s1", to: "s2", everything: true))
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(second.items, [])
        return second
    }

    @MainActor
    fileprivate func scene() async throws
        -> (AppComposition, RecordingSpaceModels, SceneWindow) {
        let space = RecordingSpaceModels()
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        try await eventually { scene.navigation.stack(for: .overview) != nil }
        return (scene, space, window)
    }
}

// MARK: - Writes of sheets
extension MovedDestinationTests {

    /// The meeting page and Podrobnosti tell of their writes too.
    @MainActor
    func testAnEventsSheetWithAWriteOnItsWayIsExchangedAfterTheWrite() async throws {
        let (scene, first, window) = try await scene()
        let second = RecordingSpaceModels()
        models.spaceModels["s2"] = second
        first.meetingState = MeetingState(phase: .content, title: "Meeting", working: true, inSpace: true)
        let event = ItemDetailsTarget(kind: .event, id: "e1", tab: .overview, opening: .page, space: "s1")
        scene.navigation.presentSheet(.details(event), from: .overview)
        try await eventually { first.meetings == ["e1"] && scene.navigation.layers(of: .overview).count == 2 }
        try await Task.sleep(for: .milliseconds(300))

        scene.navigation.moved.record(MovedItem(itemId: "e1", from: "s1", to: "s2", everything: false))
        try await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(second.meetings, [], "The write is on its way")

        try await eventually(timeout: .seconds(4)) { second.meetings == ["e1"] }
        XCTAssertEqual(second.meetings, ["e1"])
        window.close()
    }

    @MainActor
    func testTheDetailsOfATaskWithAWriteOnItsWayAreExchangedAfterTheWrite() async throws {
        let (scene, first, window) = try await scene()
        let second = RecordingSpaceModels()
        models.spaceModels["s2"] = second
        let task = ItemDetailsTarget(kind: .task, id: "t1", tab: .overview, space: "s1")
        scene.navigation.presentSheet(.details(task), from: .overview)
        try await eventually { first.itemDetailsModels.first?.observations == 1 }
        var writing = ItemDetailsState(phase: .content)
        writing.saving = true
        first.itemDetailsModels[0].publish(writing)
        try await Task.sleep(for: .milliseconds(300))

        scene.navigation.moved.record(MovedItem(itemId: "t1", from: "s1", to: "s2", everything: false))
        try await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(second.itemDetails, [], "The write is on its way")

        first.itemDetailsModels[0].publish(ItemDetailsState(phase: .content))
        try await eventually { second.itemDetails == ["t1"] }
        XCTAssertEqual(second.itemDetails, ["t1"])
        window.close()
    }
}
