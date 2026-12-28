import CoreKit
import XCTest

@testable import CollectionsFeature

/// The offer to close the subprojects is put to the person only on the screen that is on top, while the project holds
/// an offer and its subprojects are not being closed.
final class CloseOfferAlertTests: XCTestCase {

    // MARK: - Properties
    private struct Situation {
        let name: String
        let isEnabled: Bool
        let hasOffer: Bool
        let closing: Bool
        let isShown: Bool
    }

    private let situations = [
        Situation(name: "on top with an offer", isEnabled: true, hasOffer: true, closing: false, isShown: true),
        Situation(name: "covered by another screen", isEnabled: false, hasOffer: true, closing: false, isShown: false),
        Situation(name: "no offer", isEnabled: true, hasOffer: false, closing: false, isShown: false),
        Situation(name: "subprojects being closed", isEnabled: true, hasOffer: true, closing: true, isShown: false)
    ]

    private func project(hasOffer: Bool, closing: Bool) -> ProjectView {
        ProjectView(
            parent: nil,
            subprojects: [],
            includeSubprojects: true,
            closeOffer: hasOffer ? CloseOffer(count: 2) : nil,
            closing: closing
        )
    }

    // MARK: - Tests
    @MainActor
    func testTheOfferIsShownOnlyWhenTheScreenIsOnTopTheProjectHoldsOneAndNothingIsBeingClosed() {
        for situation in situations {
            XCTAssertEqual(
                CloseOfferAlert.isShown(
                    isEnabled: situation.isEnabled,
                    project: project(hasOffer: situation.hasOffer, closing: situation.closing)
                ),
                situation.isShown,
                situation.name
            )
        }
    }

    @MainActor
    func testNothingIsShownForAnItemThatIsNoProject() {
        XCTAssertFalse(CloseOfferAlert.isShown(isEnabled: true, project: nil))
    }
}
