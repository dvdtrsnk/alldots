import SharedSDK
import XCTest

@testable import CoreKit

/// Checks the mappings of the destination of an Inbox card between Kotlin and Swift values with Kotlin values built
/// here. Both modules declare most of these type names, so each is qualified with its module.
final class InboxDestinationMappingTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testACardKeepsItsDestinationItsRefusalAndItsConfirmation() {
        let garden = SharedSDK.ProjectRef(id: "p1", title: "Garden", color: nil, parentId: "p0", ancestors: ["House"],
            spaceId: nil, isShared: false, readOnly: false)
        let headed = SharedInboxScreenModel.card(InboxKotlinBuilders.card(
            id: "a",
            destination: SharedSDK.InboxDestinationState(
                target: SharedSDK.InboxSpaceTarget(spaceId: "s1", spaceName: "Family", project: garden),
                omitted: ["People"],
                omitsUnnamed: true,
                shared: nil
            ),
            refusal: .moduleOff,
            confirming: true
        ))
        XCTAssertEqual(
            headed.destination,
            InboxDestination(
                target: CoreKit.InboxSpaceTarget(
                    spaceId: "s1",
                    spaceName: "Family",
                    project: CoreKit.ProjectRef(id: "p1", title: "Garden", parentId: "p0", ancestors: ["House"])
                ),
                omitted: ["People"],
                omitsUnnamed: true
            )
        )
        XCTAssertEqual(headed.refusal, .moduleOff)
        XCTAssertTrue(headed.confirming)

        let personal = SharedInboxScreenModel.card(InboxKotlinBuilders.card(
            id: "a",
            destination: SharedSDK.InboxDestinationState(target: nil, omitted: [], omitsUnnamed: false, shared: nil)
        ))
        XCTAssertEqual(personal.destination, InboxDestination())
        XCTAssertNil(personal.refusal)
        XCTAssertFalse(personal.confirming)
        XCTAssertNil(SharedInboxScreenModel.card(InboxKotlinBuilders.card(id: "a")).destination)
    }

    @MainActor
    func testADestinationKeepsWhatTheMembersOfItsSpaceWillRead() {
        let text = SharedSDK.FieldContentText(text: "Bring the ladder")
        let clock = SharedSDK.FieldContentClock(time: "10:00")
        let end = SharedSDK.InboxSharedValue(key: "timeTo", label: "To", content: clock)
        let content = SharedSDK.InboxSharedContent(
            values: [
                SharedSDK.InboxSharedValue(key: "description", label: "Description", content: text),
                SharedSDK.InboxSharedValue(
                    key: "recurrence", label: "Repeats", content: SharedSDK.FieldContentEmpty.shared
                )
            ],
            items: [
                SharedSDK.InboxSharedItem(name: "Jana", database: "People", values: [end]),
                SharedSDK.InboxSharedItem(name: nil, database: nil, values: [])
            ],
            hasUnnamed: true
        )
        let destination = SharedSDK.InboxDestinationState(
            target: nil, omitted: [], omitsUnnamed: false, shared: content
        )
        let mappedEnd = CoreKit.InboxSharedValue(key: "timeTo", label: "To", content: .clock("10:00"))
        XCTAssertEqual(
            CoreKit.InboxDestination(destination).shared,
            CoreKit.InboxSharedContent(
                values: [
                    CoreKit.InboxSharedValue(
                        key: "description", label: "Description", content: .text("Bring the ladder")
                    ),
                    CoreKit.InboxSharedValue(key: "recurrence", label: "Repeats", content: .empty)
                ],
                items: [
                    CoreKit.InboxSharedItem(name: "Jana", database: "People", values: [mappedEnd]),
                    CoreKit.InboxSharedItem(name: nil, database: nil)
                ],
                hasUnnamed: true
            )
        )
    }

    @MainActor
    func testTheChoiceOfADestinationKeepsItsSpacesAndProjects() {
        let state = InboxKotlinBuilders.inboxState(.content, destinations: SharedSDK.InboxDestinationPicker(
            cardId: "a",
            spaces: [SharedSDK.ShareSpace(id: "s1", name: "Family")],
            spaceId: "s1",
            projects: [SharedSDK.ProjectRef(id: "p1", title: "Garden", color: nil, parentId: nil, ancestors: [],
                spaceId: nil, isShared: false, readOnly: false)],
            projectsPhase: .error
        ))
        guard case .content(let content) = SharedInboxScreenModel.state(state) else {
            return XCTFail("The state must be content")
        }
        XCTAssertEqual(
            content.destinations,
            CoreKit.InboxDestinationPicker(
                cardId: "a",
                spaces: [CoreKit.ShareSpace(id: "s1", name: "Family")],
                spaceId: "s1",
                projects: [CoreKit.ProjectRef(id: "p1", title: "Garden")],
                projectsPhase: .failed
            )
        )
    }

    @MainActor
    func testEveryRefusalOfASpaceIsMapped() {
        let refusals: [(SharedSDK.InboxSpaceRefusal, CoreKit.InboxSpaceRefusal)] = [
            (.notFound, .notFound), (.notOwner, .notOwner), (.projectUnavailable, .projectUnavailable),
            (.moduleOff, .moduleOff), (.notForSpace, .notForSpace), (.projectHasCompany, .projectHasCompany),
            (.cardChanged, .cardChanged)
        ]
        XCTAssertEqual(refusals.count, SharedSDK.InboxSpaceRefusal.allCases.count)
        refusals.forEach { XCTAssertEqual($0.0.refusal, $0.1) }
    }

    @MainActor
    func testTheDestinationActionsBecomeTheirKotlinActions() throws {
        let open = SharedInboxScreenModel.action(.openDestinations(cardId: "a"))
        XCTAssertEqual((open as? SharedSDK.InboxActionOpenDestinations)?.cardId, "a")
        let space = SharedInboxScreenModel.action(.pickSpace("s1"))
        XCTAssertEqual((space as? SharedSDK.InboxActionPickSpace)?.spaceId, "s1")
        let personal = try XCTUnwrap(
            SharedInboxScreenModel.action(.pickSpace(nil)) as? SharedSDK.InboxActionPickSpace
        )
        XCTAssertNil(personal.spaceId)
        let project = SharedInboxScreenModel.action(.pickProject("p1"))
        XCTAssertEqual((project as? SharedSDK.InboxActionPickProject)?.projectId, "p1")
    }

    @MainActor
    func testTheOpenItemEffectKeepsTheItemAndItsDatabase() {
        let effect = SharedSDK.InboxEffectOpenItem(databaseKey: "tasks", itemId: "t1", spaceId: "s1")
        XCTAssertEqual(
            SharedInboxScreenModel.effect(effect),
            .openItem(databaseKey: "tasks", itemId: "t1", spaceId: "s1")
        )
        let bare = SharedSDK.InboxEffectOpenItem(databaseKey: nil, itemId: "x", spaceId: nil)
        XCTAssertEqual(SharedInboxScreenModel.effect(bare), .openItem(databaseKey: nil, itemId: "x", spaceId: nil))
    }
}
