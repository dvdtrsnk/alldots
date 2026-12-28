import SharedSDK
import XCTest

@testable import CoreKit

/// The values of a move of an item as Swift shows them.
final class ItemMoveMappingTests: XCTestCase {

    func testEveryRefusalIsItsSwiftCase() {
        let kotlin: [SharedSDK.ItemMoveRefusal] = [
            .notFound, .readOnly, .ownerRequired, .projectShared, .transferRunning, .eventsNotSaved,
            .calendarSignIn,
        ]
        XCTAssertEqual(kotlin.map(\.refusal), CoreKit.ItemMoveRefusal.allCases)
    }

    func testEveryAudienceIsItsSwiftCase() {
        let kotlin: [SharedSDK.ItemMoveAudience] = [.othersSee, .othersLose, .othersChange]
        XCTAssertEqual(kotlin.map(\.audience), CoreKit.ItemMoveAudience.allCases)
    }

    func testAViewKeepsEveryFieldOfItsOffer() {
        let offer = SharedSDK.ItemMoveOffer(
            itemId: "i",
            title: "Task",
            projectId: "p",
            projectTitle: "Cottage",
            audience: .othersSee,
            contents: nil
        )
        let view = SharedSDK.ItemMoveView(
            offer: offer,
            working: true,
            preparing: false,
            refusal: .readOnly,
            failure: .unavailable,
            events: [SharedSDK.BlockingEvent(id: "e", name: "Boiler", date: "2027-03-14", account: nil)]
        )

        XCTAssertEqual(
            CoreKit.ItemMoveView(view),
            CoreKit.ItemMoveView(
                offer: CoreKit.ItemMoveOffer(
                    itemId: "i",
                    title: "Task",
                    projectId: "p",
                    projectTitle: "Cottage",
                    audience: .othersSee,
                    contents: nil
                ),
                working: true,
                preparing: false,
                refusal: .readOnly,
                failure: .unavailable,
                events: [CoreKit.BlockingEvent(id: "e", name: "Boiler", date: "2027-03-14")]
            )
        )
    }

    func testAnOfferKeepsWhatGoesAlong() {
        let offer = SharedSDK.ItemMoveOffer(
            itemId: "i",
            title: "Project",
            projectId: nil,
            projectTitle: nil,
            audience: .othersLose,
            contents: sharingContents()
        )
        let view = SharedSDK.ItemMoveView(offer: offer, working: false, preparing: false, refusal: nil, failure: nil, events: [])

        XCTAssertEqual(CoreKit.ItemMoveView(view).offer?.contents, CoreKit.ProjectSharingContents(sharingContents()))
    }

    func testAnEmptyViewShowsNothingAndAPreparingOneSaysSo() {
        let empty = SharedSDK.ItemMoveView(offer: nil, working: false, preparing: false, refusal: nil, failure: nil, events: [])
        let preparing = SharedSDK.ItemMoveView(
            offer: nil,
            working: false,
            preparing: true,
            refusal: nil,
            failure: nil,
            events: []
        )

        XCTAssertEqual(CoreKit.ItemMoveView(empty), CoreKit.ItemMoveView())
        XCTAssertEqual(CoreKit.ItemMoveView(preparing), CoreKit.ItemMoveView(preparing: true))
    }
}
