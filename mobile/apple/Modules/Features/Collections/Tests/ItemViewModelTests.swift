import CoreKit
import XCTest

@testable import CollectionsFeature

final class ItemViewModelTests: XCTestCase {

    // MARK: - Properties
    private func state(databaseKey: String?) -> ItemState {
        ItemState(
            phase: .content,
            header: ItemHeader(
                itemId: "i1",
                databaseId: "db",
                databaseKey: databaseKey,
                databaseName: "Name",
                icon: nil,
                color: nil,
                title: "T"
            )
        )
    }

    // MARK: - Tests
    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedItemScreenModel(state: ItemState())
        let viewModel = ItemViewModel(itemId: "i1", model: model, router: RouterSpy())
        XCTAssertEqual(viewModel.state.phase, .loading)
        let observer = Task { await viewModel.observe() }
        let next = state(databaseKey: "projects")
        model.publish(next)
        try await eventually { viewModel.state == next }
        XCTAssertEqual(viewModel.state, next)
        observer.cancel()
    }

    @MainActor
    func testAWriteOfTheItemOrOfItsPageIsOnItsWayAsTheModelSaysNow() {
        let model = ScriptedItemScreenModel(state: ItemState())
        let viewModel = ItemViewModel(itemId: "i1", model: model, router: RouterSpy())
        let page = PageView(status: .saving, markdown: "", failure: nil)

        XCTAssertFalse(viewModel.isWriting)
        model.publish(ItemState(saving: true))
        XCTAssertTrue(viewModel.isWriting)
        model.publish(ItemState(page: page))
        XCTAssertTrue(viewModel.isWriting)
        model.publish(ItemState())
        XCTAssertFalse(viewModel.isWriting)
    }

    @MainActor
    func testARevealedScreenTakesTheModelsStateWithoutBeingObserved() {
        let model = ScriptedItemScreenModel(state: state(databaseKey: "books"))
        let viewModel = ItemViewModel(itemId: "i1", model: model, router: RouterSpy())
        XCTAssertEqual(viewModel.state.header?.title, "T")
        // The shared ViewModel finished while the screen was covered and nobody observed it.
        model.publish(ItemState(deleted: true))
        XCTAssertFalse(viewModel.state.deleted, "Nothing observes, so the copy is still the old one")
        viewModel.takeCurrentState()
        XCTAssertEqual(viewModel.state, ItemState(deleted: true))
        XCTAssertNil(viewModel.state.header, "Nothing of the finished item is left to render")
        XCTAssertEqual(model.observations, 0)
    }

    @MainActor
    func testIntentsAreForwarded() {
        let model = ScriptedItemScreenModel(state: state(databaseKey: "people"))
        let viewModel = ItemViewModel(itemId: "i1", model: model, router: RouterSpy())
        viewModel.send(.edit(.rename("New")))
        viewModel.send(.picker(.choose(targetId: "a")))
        viewModel.send(.deletion(.request))
        XCTAssertEqual(model.actions, [.edit(.rename("New")), .picker(.choose(targetId: "a")), .deletion(.request)])
    }

    @MainActor
    func testANewTagOfTheProjectSettingsIsSentAsANewChoiceOfTheTags() throws {
        let model = ScriptedItemScreenModel(state: state(databaseKey: "projects"))
        let viewModel = ItemViewModel(itemId: "i1", model: model, router: RouterSpy())
        let tags = FieldView(
            propertyKey: "tags",
            name: "Tags",
            kind: .multiSelect,
            content: .choices([FieldOption(key: "home", label: "Home", color: nil)]),
            options: [FieldOption(key: "home", label: "Home", color: nil)],
            editable: true,
            origin: nil
        )
        viewModel.send(try XCTUnwrap(ProjectTagsSheet.creating("Client", in: tags, saving: false)))
        XCTAssertEqual(model.actions, [.edit(.addChoice(propertyKey: "tags", label: "Client"))])
    }

    @MainActor
    func testOpenItemEffectsGoToTheScreenOfTheirKind() async throws {
        let model = ScriptedItemScreenModel(
            state: state(databaseKey: "projects"),
            effects: [
                .openItem(itemId: "e1", databaseKey: "events", spaceId: "s1"),
                .openItem(itemId: "c1", databaseKey: "companies", spaceId: "s1"),
                .openItem(itemId: "u1", databaseKey: nil)
            ]
        )
        let router = RouterSpy()
        let observer = Task { await ItemViewModel(itemId: "i1", model: model, router: router).observe() }
        try await eventually { router.items.count == 2 }
        XCTAssertEqual(router.events, ["e1"])
        XCTAssertEqual(router.items, ["c1:companies", "u1:-"])
        XCTAssertEqual(router.eventSpaces, ["s1"])
        XCTAssertEqual(router.itemSpaces, ["s1", nil])
        observer.cancel()
    }

    @MainActor
    func testARelatedCollectionOfAProjectRoutesTasksAndMailToTheirFeaturesAndOthersToACollection() async throws {
        let model = ScriptedItemScreenModel(
            state: state(databaseKey: "projects"),
            effects: [
                .openCollection(databaseId: "t", databaseKey: "tasks", filterJson: "{}", relationKey: nil),
                .openCollection(databaseId: "m", databaseKey: "threads", filterJson: nil, relationKey: nil),
                .openCollection(databaseId: "f", databaseKey: "files", filterJson: "{\"a\":1}", relationKey: nil),
                .openCollection(databaseId: "x", databaseKey: "files", filterJson: nil, relationKey: nil),
                .openCollection(databaseId: "e", databaseKey: "events", filterJson: nil, relationKey: "project"),
                .close
            ]
        )
        let router = RouterSpy()
        let observer = Task { await ItemViewModel(itemId: "p1", model: model, router: router).observe() }
        try await eventually { router.collections.count == 2 }
        XCTAssertEqual(router.tasks, ["p1"])
        XCTAssertEqual(router.mail, ["p1"])
        XCTAssertEqual(router.tasksIncludeSubprojects, [true], "A project counts its subprojects until told otherwise")
        XCTAssertEqual(router.mailIncludeSubprojects, [true])
        XCTAssertEqual(
            router.collections,
            [
                .matching(databaseKey: "files", databaseId: "f", filterJson: "{\"a\":1}", subtreeOf: "p1"),
                .ofItem(databaseKey: "events", relationKey: "project", itemId: "p1", includeSubprojects: true)
            ],
            "A collection the project has nothing in opens by the relation that holds the project"
        )
        observer.cancel()
    }

    @MainActor
    func testTheRelatedTasksAndMailOfAProjectOnlyHoldItsOwnWhenTheDetailIsSetToThat() async throws {
        let ownOnly = ProjectView(
            parent: nil,
            subprojects: [],
            includeSubprojects: false,
            closeOffer: nil,
            closing: false
        )
        var projectState = state(databaseKey: "projects")
        projectState.project = ownOnly
        let model = ScriptedItemScreenModel(
            state: projectState,
            effects: [
                .openCollection(databaseId: "t", databaseKey: "tasks", filterJson: "{}", relationKey: nil),
                .openCollection(databaseId: "m", databaseKey: "threads", filterJson: nil, relationKey: nil),
                .openCollection(databaseId: "f", databaseKey: "files", filterJson: "{}", relationKey: nil),
                .close
            ]
        )
        let router = RouterSpy()
        let observer = Task { await ItemViewModel(itemId: "p1", model: model, router: router).observe() }
        try await eventually { !router.mail.isEmpty && !router.collections.isEmpty }
        XCTAssertEqual(router.tasks, ["p1"])
        XCTAssertEqual(router.tasksIncludeSubprojects, [false])
        XCTAssertEqual(router.mailIncludeSubprojects, [false])
        XCTAssertEqual(
            router.collections,
            [.matching(databaseKey: "files", databaseId: "f", filterJson: "{}", subtreeOf: nil)],
            "Only this project names no subproject, because the list holds none"
        )
        observer.cancel()
    }

    @MainActor
    func testTheTasksOfSomethingThatIsNotAProjectOpenAsACollectionAndAThreadWithoutAFilterIsDropped() async throws {
        let model = ScriptedItemScreenModel(
            state: state(databaseKey: "people"),
            effects: [
                .openCollection(databaseId: "t", databaseKey: "tasks", filterJson: "{}", relationKey: nil),
                .openCollection(databaseId: "m", databaseKey: "threads", filterJson: nil, relationKey: nil)
            ]
        )
        let router = RouterSpy()
        let observer = Task { await ItemViewModel(itemId: "x", model: model, router: router).observe() }
        try await eventually { !router.collections.isEmpty }
        XCTAssertEqual(router.collections, [.matching(databaseKey: "tasks", databaseId: "t", filterJson: "{}")])
        XCTAssertTrue(router.tasks.isEmpty && router.mail.isEmpty)
        observer.cancel()
    }

    @MainActor
    func testTheSharedMailAndAReturnedPageOfAnItemReachTheRouter() async throws {
        let router = RouterSpy()
        let model = ScriptedItemScreenModel(state: state(databaseKey: "projects"))
        let viewModel = ItemViewModel(itemId: "p1", model: model, router: router)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }

        model.emit(.openProjectMail(projectId: "p1", spaceId: "s1"))
        model.emit(.openPage(pageId: "g1", title: "Notes"))

        try await eventually { !router.pages.isEmpty }
        XCTAssertEqual(router.linkedMail, ["p1"])
        XCTAssertEqual(router.linkedMailSpaces, ["s1"])
        XCTAssertEqual(router.pages.map(\.itemId), ["g1"])
    }

    @MainActor
    func testTheRowsOfAProjectReachTheScreensOfOtherFeaturesAndItsFiles() {
        let router = RouterSpy()
        let viewModel = ItemViewModel(
            itemId: "p1", model: ScriptedItemScreenModel(state: state(databaseKey: "projects")), router: router
        )
        viewModel.showProject(.tasks)
        viewModel.showProject(.mail)
        viewModel.showProject(.linkedMail)
        viewModel.showProject(.mailSignals)
        viewModel.showProject(.agent)
        viewModel.showProject(.files)
        viewModel.showProject(.sharing)
        XCTAssertEqual(router.tasks, ["p1"])
        XCTAssertEqual(router.mail, ["p1"])
        XCTAssertEqual(router.linkedMail, ["p1"])
        XCTAssertEqual(router.mailSignals, ["p1"])
        XCTAssertEqual(router.agents, ["p1"])
        XCTAssertEqual(router.sharings, ["p1"])
        XCTAssertEqual(
            router.collections,
            [.ofItem(databaseKey: "files", relationKey: "projects", itemId: "p1", includeSubprojects: true)]
        )
        XCTAssertEqual(router.tasksIncludeSubprojects, [true])
        XCTAssertEqual(router.mailIncludeSubprojects, [true])
    }
}

// MARK: - Projects
extension ItemViewModelTests {

    @MainActor
    func testTheRowsOfAProjectOnlyCountItsOwnItemsWhenOnlyThisProjectIsOn() {
        var projectState = state(databaseKey: "projects")
        projectState.project = ProjectView(
            parent: nil,
            subprojects: [],
            includeSubprojects: false,
            closeOffer: nil,
            closing: false
        )
        let router = RouterSpy()
        let viewModel = ItemViewModel(
            itemId: "p1", model: ScriptedItemScreenModel(state: projectState), router: router
        )
        viewModel.showProject(.tasks)
        viewModel.showProject(.mail)
        viewModel.showProject(.files)
        XCTAssertEqual(router.tasksIncludeSubprojects, [false])
        XCTAssertEqual(router.mailIncludeSubprojects, [false])
        XCTAssertEqual(
            router.collections,
            [.ofItem(databaseKey: "files", relationKey: "projects", itemId: "p1", includeSubprojects: false)]
        )
    }

    @MainActor
    func testTheParentAndTheSubprojectsOfAProjectOpenAsProjects() {
        let router = RouterSpy()
        let viewModel = ItemViewModel(
            itemId: "p1", model: ScriptedItemScreenModel(state: state(databaseKey: "projects")), router: router
        )
        viewModel.showProject(.project(ProjectLine(id: "parent", title: "Parent", color: nil, closed: false)))
        viewModel.showProject(.project(
            ProjectLine(id: "child", title: "Child", color: nil, closed: false, spaceId: "s1", isShared: true)
        ))
        XCTAssertEqual(router.items, ["parent:projects", "child:projects"])
        XCTAssertEqual(router.itemSpaces, [nil, "s1"])
        XCTAssertTrue(router.tasks.isEmpty && router.mail.isEmpty && router.collections.isEmpty)
    }

    @MainActor
    func testBothAnswersOfTheMoveQuestionAreSentOnce() {
        let model = ScriptedItemScreenModel(state: state(databaseKey: "projects"))
        let viewModel = ItemViewModel(itemId: "p1", model: model, router: RouterSpy())
        viewModel.send(.confirmMove)
        viewModel.send(.dismissMove)
        XCTAssertEqual(model.actions, [.confirmMove, .dismissMove])
    }

    @MainActor
    func testTheChoicesOfAProjectAboutItsSubprojectsAreForwarded() {
        let model = ScriptedItemScreenModel(state: state(databaseKey: "projects"))
        let viewModel = ItemViewModel(itemId: "p1", model: model, router: RouterSpy())
        viewModel.send(.project(.setIncludeSubprojects(false)))
        viewModel.send(.project(.closeSubprojects))
        viewModel.send(.project(.dismissCloseOffer))
        XCTAssertEqual(
            model.actions,
            [.project(.setIncludeSubprojects(false)), .project(.closeSubprojects), .project(.dismissCloseOffer)]
        )
    }

    @MainActor
    func testReleasingTheViewModelReleasesItsModel() {
        weak var weakModel: AnyObject?
        var viewModel: ItemViewModel?
        do {
            let model = ScriptedItemScreenModel(state: ItemState())
            weakModel = model
            viewModel = ItemViewModel(itemId: "i1", model: model, router: RouterSpy())
        }
        XCTAssertNotNil(weakModel)
        XCTAssertNotNil(viewModel)
        viewModel = nil
        XCTAssertNil(weakModel)
    }
}
