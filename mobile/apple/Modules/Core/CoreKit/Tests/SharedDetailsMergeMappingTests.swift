import SharedSDK
import XCTest

@testable import CoreKit

private typealias Details = SharedItemDetailsScreenModel

extension SharedDetailsMappingTests {

    @MainActor
    func testDetailsMapTheMergeProposalsOfAnEvent() {
        XCTAssertEqual(Details.state(detailsState(.content, kind: .event)).merge, CoreKit.EventMergeState())

        let state = Details.state(detailsState(
            .content,
            kind: .event,
            mergeProposals: [
                SharedSDK.ItemMergeProposal(id: "m1", spaceName: "Family", spaceEventName: "Dentist")
            ],
            merging: true
        ))
        XCTAssertEqual(state.merge.proposals, [MergeProposal(id: "m1", spaceName: "Family", spaceEventName: "Dentist")])
        XCTAssertTrue(state.merge.merging)
    }

    @MainActor
    func testDetailsMapEveryRefusalToMergeAnEvent() {
        typealias Pair = (SharedSDK.EventMergeRefusal, CoreKit.EventMergeRefusal)
        let pairs: [Pair] = [
            (.linkedContent, .linkedContent), (.spaceEventGone, .spaceEventGone), (.notPairable, .notPairable)
        ]
        XCTAssertEqual(pairs.count, CoreKit.EventMergeRefusal.allCases.count)
        for (shared, expected) in pairs {
            XCTAssertEqual(Details.state(detailsState(.content, mergeRefusal: shared)).merge.refusal, expected)
        }
    }

    @MainActor
    func testDetailsSendTheMergeActions() throws {
        let accept = try XCTUnwrap(
            Details.action(.acceptMerge(proposalId: "m1")) as? SharedSDK.ItemDetailsActionAcceptMerge
        )
        XCTAssertEqual(accept.proposalId, "m1")
        let dismiss = try XCTUnwrap(
            Details.action(.dismissMerge(proposalId: "m2")) as? SharedSDK.ItemDetailsActionDismissMerge
        )
        XCTAssertEqual(dismiss.proposalId, "m2")
        XCTAssertTrue(Details.action(.dismissMergeRefusal) is SharedSDK.ItemDetailsActionDismissMergeRefusal)
    }

    @MainActor
    func testDetailsMapTheSharedToSpaceEffect() {
        XCTAssertEqual(
            Details.effect(SharedSDK.ItemDetailsEffectSharedToSpace(spaceId: "s1", eventId: "e2")),
            .sharedToSpace(spaceId: "s1", eventId: "e2")
        )
    }
}
