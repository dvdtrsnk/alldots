import SharedSDK
import XCTest

@testable import CoreKit

private typealias Picker = SharedMemberPickerScreenModel

/// Checks every branch of the member picker's mappings with Kotlin values built here, and drives the real Kotlin
/// ViewModel through the bridge. Both modules declare these type names, so each is qualified with its module.
final class SharedMemberPickerMappingTests: XCTestCase {

    // MARK: - State
    @MainActor
    func testEveryPhaseIsMappedWithItsFailure() {
        let phases: [(SharedSDK.MemberPickerPhase, SharedSDK.FailureKind?, CoreKit.MemberPickerPhase)] = [
            (.loading, nil, .loading),
            (.content, nil, .content),
            (.error, .unavailable, .error)
        ]
        for (phase, failure, expected) in phases {
            let state = Picker.state(SharedSDK.MemberPickerState(phase: phase, failure: failure, rows: []))
            XCTAssertEqual(state.phase, expected)
            XCTAssertEqual(state.failure, failure.map(CoreKit.FailureKind.init))
        }
    }

    @MainActor
    func testTheRowsKeepTheirMembersAndWhichOfThemAreChosen() {
        let state = Picker.state(
            SharedSDK.MemberPickerState(
                phase: .content,
                failure: nil,
                rows: [
                    SharedSDK.MemberPickerRow(
                        member: SharedSDK.MemberView(userId: "u1", name: "Eva", former: false),
                        chosen: true
                    ),
                    SharedSDK.MemberPickerRow(
                        member: SharedSDK.MemberView(userId: "u2", name: "Karel", former: true),
                        chosen: true
                    ),
                    SharedSDK.MemberPickerRow(
                        member: SharedSDK.MemberView(userId: "u3", name: "Dana", former: false),
                        chosen: false
                    )
                ]
            )
        )

        XCTAssertEqual(
            state.rows,
            [
                CoreKit.MemberPickerRow(member: MemberView(userId: "u1", name: "Eva", former: false), chosen: true),
                CoreKit.MemberPickerRow(member: MemberView(userId: "u2", name: "Karel", former: true), chosen: true),
                CoreKit.MemberPickerRow(member: MemberView(userId: "u3", name: "Dana", former: false), chosen: false)
            ]
        )
    }

    // MARK: - Actions and effects
    @MainActor
    func testEveryActionIsMapped() throws {
        XCTAssertTrue(Picker.action(.retry) is SharedSDK.MemberPickerActionRetry)
        XCTAssertEqual(
            try XCTUnwrap(Picker.action(.toggle(userId: "u1")) as? SharedSDK.MemberPickerActionToggle).userId,
            "u1"
        )
        XCTAssertTrue(Picker.action(.confirm) is SharedSDK.MemberPickerActionConfirm)
    }

    @MainActor
    func testTheConfirmedEffectKeepsTheChosenOrder() {
        let effect = Picker.effect(SharedSDK.MemberPickerEffectConfirmed(userIds: ["u2", "u1"]))

        XCTAssertEqual(effect, .confirmed(["u2", "u1"]))
    }

    // MARK: - Bridge
    // The test host has no stored session, so the members list cannot be read and the picker fails as unauthorized
    // without reaching a server.
    @MainActor
    func testThePickerOfASpaceReachesTheKotlinViewModelAndReleasingTheBridgeClosesIt() async throws {
        let space = try XCTUnwrap(isolatedFactory().makeSpace(spaceId: "s1") as? SharedSpaceScreenModelFactory)
        var model: SharedMemberPickerScreenModel? = try XCTUnwrap(
            space.makeMemberPicker(chosen: ["u1"]) as? SharedMemberPickerScreenModel
        )
        let deadline = ContinuousClock.now + .seconds(5)
        while model?.state.phase == .loading, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(model?.state.phase, .error)

        let lease = try XCTUnwrap(model?.lease)
        model = nil
        XCTAssertTrue(lease.isClosed)
    }
}
