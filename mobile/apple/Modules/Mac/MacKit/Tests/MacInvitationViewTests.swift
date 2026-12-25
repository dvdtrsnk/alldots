import CoreKit
@testable import MacKit
import SwiftUI
import XCTest

@MainActor
final class MacInvitationViewTests: XCTestCase {

    /// The sidebar at its narrowest leaves the card 164 points inside its padding.
    func testTheButtonsStandBelowEachOtherWhereTheyDoNotFit() async throws {
        let invitation = ProjectInvitationRow(
            id: "i", projectId: "p", projectName: "Jarní oprava chalupy", inviterName: "David", role: .editor
        )
        let heights = [164, 320].map { width in
            NSHostingView(rootView: MacInvitationView(
                invitation, isAnswering: true, isDisabled: true, accept: {}, decline: {}
            ).frame(width: CGFloat(width)).environment(\.locale, Locale(identifier: "cs"))).fittingSize.height
        }
        XCTAssertGreaterThanOrEqual(heights[0], heights[1])
        XCTAssertEqual(MacKitIdentifiers.invitationAcceptPrefix + invitation.id, "invitation.accept.i")
    }
}
