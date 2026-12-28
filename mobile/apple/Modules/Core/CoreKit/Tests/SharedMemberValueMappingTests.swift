import SharedSDK
import XCTest

@testable import CoreKit

/// Checks the mappings of a member property and of the assignment of a task, with Kotlin values built here. Both
/// modules declare these type names, so each is qualified with its module.
final class SharedMemberValueMappingTests: XCTestCase {

    // MARK: - Shared fields
    func testTheMemberKindIsMapped() {
        XCTAssertEqual(CoreKit.FieldKind(SharedSDK.FieldKind.member), .member)
    }

    func testAMemberFieldKeepsItsMembersAndWhichOfThemAreFormer() {
        let content = SharedSDK.FieldContentMembers(
            members: [
                SharedSDK.MemberView(userId: "u1", name: "Eva", former: false),
                SharedSDK.MemberView(userId: "u2", name: "Karel", former: true)
            ]
        )

        XCTAssertEqual(
            CoreKit.FieldContent(content),
            .members([
                MemberView(userId: "u1", name: "Eva", former: false),
                MemberView(userId: "u2", name: "Karel", former: true)
            ])
        )
    }

    // MARK: - Actions
    @MainActor
    func testTheItemActionSetsExactlyTheChosenMembers() {
        let action = { SharedItemScreenModel.action(.edit($0)) as? NSObject }

        XCTAssertEqual(
            action(.setMembers(propertyKey: "owners", userIds: ["u1", "u2"])),
            SharedSDK.ItemActionEditSetMembers(propertyKey: "owners", userIds: ["u1", "u2"], shown: nil)
        )
        XCTAssertEqual(
            action(.setMembers(propertyKey: "owners", userIds: [])),
            SharedSDK.ItemActionEditSetMembers(propertyKey: "owners", userIds: [], shown: nil)
        )
        XCTAssertEqual(
            action(.setMembers(propertyKey: "owners", userIds: ["u1"], shown: ["u2"])),
            SharedSDK.ItemActionEditSetMembers(propertyKey: "owners", userIds: ["u1"], shown: ["u2"])
        )
    }

    @MainActor
    func testTheDetailsActionAssignsAndClearsTheAssignees() throws {
        let assign = try XCTUnwrap(
            SharedItemDetailsScreenModel.action(.setAssignees(["u1", "u2"]))
                as? SharedSDK.ItemDetailsActionSetAssignees
        )
        XCTAssertEqual(assign.userIds, ["u1", "u2"])
        let clear = try XCTUnwrap(
            SharedItemDetailsScreenModel.action(.setAssignees([])) as? SharedSDK.ItemDetailsActionSetAssignees
        )
        XCTAssertEqual(clear.userIds, [])
        XCTAssertNil(clear.shown)
        let over = try XCTUnwrap(
            SharedItemDetailsScreenModel.action(.setAssignees([], shown: ["u1"]))
                as? SharedSDK.ItemDetailsActionSetAssignees
        )
        XCTAssertEqual(over.shown, ["u1"])
    }
}
