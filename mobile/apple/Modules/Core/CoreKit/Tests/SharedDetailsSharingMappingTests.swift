import SharedSDK
import XCTest

@testable import CoreKit

private typealias Details = SharedItemDetailsScreenModel

extension SharedDetailsMappingTests {

    @MainActor
    func testDetailsMapTheOfferToShareAnEvent() {
        let idle = Details.state(detailsState(.content, kind: .event))
        XCTAssertFalse(idle.sharing.canShare)
        XCTAssertEqual(idle.sharing.spaces, [])
        XCTAssertNil(idle.sharing.projectsSpaceId)
        XCTAssertEqual(idle.sharing.projectsPhase, .idle)
        XCTAssertFalse(idle.sharing.saving)
        XCTAssertNil(idle.sharing.refusal)

        let state = Details.state(detailsState(
            .content,
            kind: .event,
            canShare: true,
            shareSpaces: [SharedSDK.ShareSpace(id: "s1", name: "Family")],
            shareProjectsSpaceId: "s1",
            shareProjects: [SharedSDK.ProjectRef(
                id: "p1", title: "House", color: nil, parentId: nil, ancestors: [],
                spaceId: nil, isShared: false, readOnly: false, eventColor: nil
            )],
            shareProjectsPhase: .ready,
            sharing: true
        ))
        XCTAssertTrue(state.sharing.canShare)
        XCTAssertEqual(state.sharing.spaces, [CoreKit.ShareSpace(id: "s1", name: "Family")])
        XCTAssertEqual(state.sharing.projectsSpaceId, "s1")
        XCTAssertEqual(state.sharing.projects.map(\.id), ["p1"])
        XCTAssertEqual(state.sharing.projectsPhase, .ready)
        XCTAssertTrue(state.sharing.saving)
    }

    @MainActor
    func testDetailsMapEveryRefusalToShareAnEvent() {
        typealias Pair = (SharedSDK.EventShareRefusal, CoreKit.EventShareRefusal)
        let pairs: [Pair] = [
            (.notFound, .notFound), (.spaceReadOnly, .spaceReadOnly), (.notAccountCalendar, .notAccountCalendar),
            (.readOnlyCalendar, .readOnlyCalendar), (.invitation, .invitation), (.linkedContent, .linkedContent),
            (.projectNotInSpace, .projectNotInSpace)
        ]
        XCTAssertEqual(pairs.count, CoreKit.EventShareRefusal.allCases.count)
        for (shared, expected) in pairs {
            XCTAssertEqual(Details.state(detailsState(.content, shareRefusal: shared)).sharing.refusal, expected)
        }
    }

    @MainActor
    func testDetailsSendTheShareActions() throws {
        let load = try XCTUnwrap(
            Details.action(.loadShareProjects(spaceId: "s1")) as? SharedSDK.ItemDetailsActionLoadShareProjects
        )
        XCTAssertEqual(load.spaceId, "s1")
        let share = try XCTUnwrap(
            Details.action(.shareToSpace(spaceId: "s1", projectId: "p1", privateDetails: true))
                as? SharedSDK.ItemDetailsActionShareToSpace
        )
        XCTAssertEqual(share.spaceId, "s1")
        XCTAssertEqual(share.projectId, "p1")
        XCTAssertTrue(share.privateDetails)
        let noProject = try XCTUnwrap(
            Details.action(.shareToSpace(spaceId: "s1", projectId: nil, privateDetails: false))
                as? SharedSDK.ItemDetailsActionShareToSpace
        )
        XCTAssertNil(noProject.projectId)
        XCTAssertFalse(noProject.privateDetails)
        XCTAssertTrue(Details.action(.dismissShareRefusal) is SharedSDK.ItemDetailsActionDismissShareRefusal)
    }

    @MainActor
    func testDetailsMapTheSharedToSpaceEffect() {
        XCTAssertEqual(
            Details.effect(SharedSDK.ItemDetailsEffectSharedToSpace(spaceId: "s1", eventId: "e2")),
            .sharedToSpace(spaceId: "s1", eventId: "e2")
        )
    }
}
