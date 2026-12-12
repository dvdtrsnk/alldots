import SharedSDK
import XCTest

@testable import CoreKit

private typealias Picker = SharedInviteePickerScreenModel

/// Checks every branch of the invitee picker's mappings with Kotlin values built here, and drives the real Kotlin
/// ViewModel through the bridge. Both modules declare these type names, so each is qualified with its module.
final class SharedInviteePickerMappingTests: XCTestCase {

    // MARK: - State
    @MainActor
    func testEverySearchPhaseIsMapped() {
        let phases: [(SharedSDK.InviteeSearchPhase, SharedSDK.FailureKind?, CoreKit.InviteeSearchPhase)] = [
            (.idle, nil, .idle),
            (.searching, nil, .searching),
            (.ready, nil, .ready),
            (.error, .unavailable, .failed(.unavailable)),
            (.error, nil, .failed(nil))
        ]
        for (phase, failure, expected) in phases {
            XCTAssertEqual(Picker.state(pickerState(phase: phase, failure: failure)).phase, expected)
        }
    }

    @MainActor
    func testEveryRowKindIsMappedWithWhatTheRowHas() {
        let rows = Picker.state(pickerState(
            phase: .ready,
            rows: [
                SharedSDK.InviteeRow(
                    kind: .personAddress, name: "Eva", address: "eva@x.test", phone: nil, personId: "p-eva",
                    picked: true
                ),
                SharedSDK.InviteeRow(
                    kind: .newAddress, name: nil, address: "new@x.test", phone: nil, personId: nil, picked: false
                ),
                SharedSDK.InviteeRow(
                    kind: .message, name: "Karel", address: nil, phone: "602000111", personId: "p-k", picked: false
                )
            ]
        )).rows
        XCTAssertEqual(
            rows,
            [
                CoreKit.InviteeRow(
                    kind: .personAddress, name: "Eva", address: "eva@x.test", personId: "p-eva", picked: true
                ),
                CoreKit.InviteeRow(kind: .newAddress, name: nil, address: "new@x.test"),
                CoreKit.InviteeRow(kind: .message, name: "Karel", address: nil, phone: "602000111", personId: "p-k")
            ]
        )
    }

    @MainActor
    func testThePickedTheMailboxesAndTheFlagsAreMapped() {
        let state = Picker.state(pickerState(
            phase: .ready,
            picked: [
                SharedSDK.PickedInvitee(
                    address: "eva@x.test", name: "Eva", personId: "p-eva", savesToPeople: false, canChooseSave: false
                ),
                SharedSDK.PickedInvitee(
                    address: "new@x.test", name: nil, personId: nil, savesToPeople: true, canChooseSave: true
                )
            ],
            mailboxes: [SharedSDK.InviteMailbox(id: "m1", name: "Gmail", address: "me@gmail.com")],
            mailboxId: "m1",
            saving: true,
            notice: .rejected,
            canConfirm: true,
            noMailbox: true
        ))
        XCTAssertEqual(state.query, "eva")
        XCTAssertEqual(
            state.picked,
            [
                CoreKit.PickedInvitee(address: "eva@x.test", name: "Eva", personId: "p-eva"),
                CoreKit.PickedInvitee(
                    address: "new@x.test", name: nil, personId: nil, savesToPeople: true, canChooseSave: true
                )
            ]
        )
        XCTAssertEqual(state.mailboxes, [CoreKit.InviteMailbox(id: "m1", name: "Gmail", address: "me@gmail.com")])
        XCTAssertEqual(state.mailboxId, "m1")
        XCTAssertTrue(state.saving)
        XCTAssertEqual(state.notice, .rejected)
        XCTAssertTrue(state.canConfirm)
        XCTAssertTrue(state.noMailbox)
    }

    // MARK: - Actions and effects
    @MainActor
    func testEveryActionIsMapped() throws {
        XCTAssertEqual(try XCTUnwrap(Picker.action(.search("eva")) as? SharedSDK.InviteePickerActionSearch).text, "eva")
        XCTAssertTrue(Picker.action(.retry) is SharedSDK.InviteePickerActionRetry)
        XCTAssertEqual(
            try XCTUnwrap(Picker.action(.toggle(address: "a@x.test")) as? SharedSDK.InviteePickerActionToggle).address,
            "a@x.test"
        )
        let save = try XCTUnwrap(
            Picker.action(.setSaveToPeople(address: "a@x.test", save: true))
                as? SharedSDK.InviteePickerActionSetSaveToPeople
        )
        XCTAssertEqual(save.address, "a@x.test")
        XCTAssertTrue(save.save)
        XCTAssertEqual(
            try XCTUnwrap(Picker.action(.selectMailbox("m2")) as? SharedSDK.InviteePickerActionSelectMailbox).mailboxId,
            "m2"
        )
        XCTAssertTrue(Picker.action(.confirm) is SharedSDK.InviteePickerActionConfirm)
        XCTAssertTrue(Picker.action(.dismissNotice) is SharedSDK.InviteePickerActionDismissNotice)
    }

    @MainActor
    func testTheConfirmedEffectIsMapped() {
        let effect = Picker.effect(SharedSDK.InviteePickerEffectConfirmed(
            invitees: [SharedSDK.Invitee(address: "eva@x.test", name: "Eva", personId: "p-eva")],
            mailboxId: "m2"
        ))
        XCTAssertEqual(
            effect,
            .confirmed([CoreKit.Invitee(address: "eva@x.test", name: "Eva", personId: "p-eva")], mailboxId: "m2")
        )
    }

    // MARK: - Bridge
    // The test host has no stored session, so a search fails as unauthorized without reaching a server.
    @MainActor
    func testASearchReachesTheKotlinViewModelAndReleasingTheBridgeClosesIt() async throws {
        var model: SharedInviteePickerScreenModel? = try XCTUnwrap(
            isolatedFactory().makeInviteePicker(invitesByMail: false) as? SharedInviteePickerScreenModel
        )
        XCTAssertEqual(model?.state.phase, .idle)
        model?.send(.search("eva"))
        XCTAssertEqual(model?.state.query, "eva")
        XCTAssertEqual(model?.state.phase, .searching)
        let deadline = ContinuousClock.now + .seconds(5)
        while model?.state.phase == .searching, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(model?.state.phase, .failed(.unauthorized))

        let lease = try XCTUnwrap(model?.lease)
        model = nil
        XCTAssertTrue(lease.isClosed)
    }
}

// MARK: - Helpers
private extension SharedInviteePickerMappingTests {

    func pickerState(
        phase: SharedSDK.InviteeSearchPhase,
        failure: SharedSDK.FailureKind? = nil,
        rows: [SharedSDK.InviteeRow] = [],
        picked: [SharedSDK.PickedInvitee] = [],
        mailboxes: [SharedSDK.InviteMailbox] = [],
        mailboxId: String? = nil,
        saving: Bool = false,
        notice: SharedSDK.FailureKind? = nil,
        canConfirm: Bool = false,
        noMailbox: Bool = false
    ) -> SharedSDK.InviteePickerState {
        SharedSDK.InviteePickerState(
            query: "eva",
            phase: phase,
            failure: failure,
            rows: rows,
            picked: picked,
            mailboxes: mailboxes,
            mailboxId: mailboxId,
            saving: saving,
            notice: notice,
            canConfirm: canConfirm,
            noMailbox: noMailbox
        )
    }
}
