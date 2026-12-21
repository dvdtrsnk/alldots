import SharedSDK
import XCTest

@testable import CoreKit

private typealias Details = SharedItemDetailsScreenModel

extension SharedDetailsMappingTests {

    @MainActor
    func testDetailsMapTheOfferToShareAnEvent() {
        let idle = Details.state(detailsState(.content, kind: .event))
        XCTAssertFalse(idle.canShare)
        XCTAssertEqual(idle.shareSpaces, [])
        XCTAssertNil(idle.shareProjectsSpaceId)
        XCTAssertEqual(idle.shareProjectsPhase, .idle)
        XCTAssertFalse(idle.sharing)
        XCTAssertNil(idle.shareRefusal)

        let state = Details.state(detailsState(
            .content,
            kind: .event,
            canShare: true,
            shareSpaces: [SharedSDK.ShareSpace(id: "s1", name: "Family")],
            shareProjectsSpaceId: "s1",
            shareProjects: [SharedSDK.ProjectRef(
                id: "p1", title: "House", color: nil, parentId: nil, ancestors: []
            )],
            shareProjectsPhase: .ready,
            sharing: true
        ))
        XCTAssertTrue(state.canShare)
        XCTAssertEqual(state.shareSpaces, [CoreKit.ShareSpace(id: "s1", name: "Family")])
        XCTAssertEqual(state.shareProjectsSpaceId, "s1")
        XCTAssertEqual(state.shareProjects.map(\.id), ["p1"])
        XCTAssertEqual(state.shareProjectsPhase, .ready)
        XCTAssertTrue(state.sharing)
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
            XCTAssertEqual(Details.state(detailsState(.content, shareRefusal: shared)).shareRefusal, expected)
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
