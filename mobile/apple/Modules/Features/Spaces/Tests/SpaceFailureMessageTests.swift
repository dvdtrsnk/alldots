import CoreKit
import XCTest

@testable import SpacesFeature

final class SpaceFailureMessageTests: XCTestCase {

    // MARK: - Tests
    func testEveryRefusalHasItsOwnMessage() {
        let messages = SpaceRefusal.allCases.map { SpaceFailure(kind: nil, refusal: $0).message }
        XCTAssertEqual(Set(messages).count, SpaceRefusal.allCases.count)
        XCTAssertTrue(messages.allSatisfy { !$0.isEmpty && !$0.hasPrefix("spaces.refusal.") })
    }

    func testAFailureWithoutARefusalSaysWhatItsKindSays() {
        let kinds: [FailureKind?] = [.unavailable, .invalidData, .unauthorized, .notFound, .rejected, nil]
        for kind in kinds {
            XCTAssertEqual(SpaceFailure(kind: kind).message, FailureKind.message(for: kind))
        }
        XCTAssertEqual(Set(kinds.map { FailureKind.message(for: $0) }).count, kinds.count)
    }

    func testEveryRoleHasItsOwnTitle() {
        let roles: [SpaceRole] = [.owner, .editor, .viewer]
        XCTAssertEqual(Set(roles.map(\.title)).count, roles.count)
        XCTAssertTrue(roles.allSatisfy { !$0.title.hasPrefix("spaces.role.") })
    }
}
