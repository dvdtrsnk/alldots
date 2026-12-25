import CoreKit
import MacKit
import XCTest

@MainActor
final class SharingFailureMessageTests: XCTestCase {

    func testEveryRefusalHasItsOwnWordsAndWithoutOneTheKindSpeaks() {
        let refusals = ProjectSharingRefusal.allCases.map {
            ProjectSharingFailure(kind: .rejected, refusal: $0).macMessage
        }
        XCTAssertEqual(Set(refusals).count, refusals.count)
        XCTAssertFalse(refusals.contains(FailureKind?.some(.rejected).macMessage))
        for kind in [FailureKind.unavailable, .rejected] {
            XCTAssertEqual(ProjectSharingFailure(kind: kind).macMessage, FailureKind?.some(kind).macMessage)
        }
        XCTAssertEqual(ProjectSharingFailure(kind: nil).macMessage, FailureKind?.none.macMessage)
    }
}
