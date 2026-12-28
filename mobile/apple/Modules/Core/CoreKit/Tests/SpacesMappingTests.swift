import SharedSDK
import XCTest

@testable import CoreKit

/// Checks the mappings of the roles, refusals and failures of sharing between Kotlin and Swift values.
/// Both modules declare most of these type names, so each is qualified with its module.
final class SpacesMappingTests: XCTestCase {

    // MARK: - Values
    func testEveryRoleMapsBothWays() {
        let roles: [(SharedSDK.SpaceRole, CoreKit.SpaceRole)] = [
            (.owner, .owner), (.editor, .editor), (.viewer, .viewer)
        ]
        for (shared, expected) in roles {
            XCTAssertEqual(shared.role, expected)
            XCTAssertEqual(expected.shared, shared)
        }
    }

    func testEveryRefusalMapsToItsOwnValue() {
        let refusals: [(SharedSDK.SpaceRefusal, CoreKit.SpaceRefusal)] = [
            (.notFound, .notFound),
            (.ownerRequired, .ownerRequired),
            (.ownerCannotLeave, .ownerCannotLeave),
            (.memberIsOwner, .memberIsOwner),
            (.rateLimited, .rateLimited),
            (.validationFailed, .validationFailed),
            (.transferRunning, .transferRunning)
        ]
        XCTAssertEqual(refusals.count, CoreKit.SpaceRefusal.allCases.count)
        for (shared, expected) in refusals {
            XCTAssertEqual(shared.refusal, expected)
        }
    }

    func testAFailureKeepsItsKindOrItsRefusal() {
        XCTAssertEqual(
            SpaceFailure(SharedSDK.SpaceFailure(kind: .unavailable, refusal: nil)),
            SpaceFailure(kind: .unavailable)
        )
        XCTAssertEqual(
            SpaceFailure(SharedSDK.SpaceFailure(kind: nil, refusal: .ownerRequired)),
            SpaceFailure(kind: nil, refusal: .ownerRequired)
        )
        XCTAssertEqual(SpaceFailure(SharedSDK.SpaceFailure(kind: nil, refusal: nil)), SpaceFailure(kind: nil))
    }
}
