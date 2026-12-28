import SharedSDK
import XCTest

@testable import CoreKit

/// Checks every branch of the spaces bridges' mappings between Kotlin and Swift values with Kotlin values built here.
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

    // MARK: - Spaces
    @MainActor
    func testSpacesMapsEveryPhaseTheRowsAndTheFailures() {
        let phases: [(SharedSDK.SpacesPhase, CoreKit.SpacesPhase)] = [
            (.loading, .loading), (.content, .content), (.error, .error)
        ]
        for (shared, expected) in phases {
            XCTAssertEqual(SharedSpacesScreenModel.state(spacesState(phase: shared)).phase, expected)
        }
        let state = SharedSpacesScreenModel.state(
            spacesState(
                phase: .content,
                failure: .unavailable,
                spaces: [
                    SharedSDK.SpaceRow(id: "s1", name: "Rodina", role: .owner),
                    SharedSDK.SpaceRow(id: "s2", name: "Tým", role: .viewer)
                ],
                invitations: [
                    SharedSDK.SpaceInvitationOfferRow(id: "o1", spaceName: "Klub", inviterName: "Jana", role: .editor)
                ],
                working: true,
                writeFailure: SharedSDK.SpaceFailure(kind: nil, refusal: .notFound)
            )
        )
        XCTAssertEqual(state.failure, .unavailable)
        XCTAssertEqual(
            state.spaces,
            [SpaceRow(id: "s1", name: "Rodina", role: .owner), SpaceRow(id: "s2", name: "Tým", role: .viewer)]
        )
        XCTAssertEqual(
            state.invitations,
            [SpaceInvitationOfferRow(id: "o1", spaceName: "Klub", inviterName: "Jana", role: .editor)]
        )
        XCTAssertTrue(state.working)
        XCTAssertEqual(state.writeFailure, SpaceFailure(kind: nil, refusal: .notFound))
        XCTAssertNil(SharedSpacesScreenModel.state(spacesState(phase: .error)).failure)
        XCTAssertNil(SharedSpacesScreenModel.state(spacesState(phase: .error)).writeFailure)
    }

    @MainActor
    func testSpacesActionsMapToTheirKotlinActions() throws {
        XCTAssertTrue(SharedSpacesScreenModel.action(.retry) is SharedSDK.SpacesActionRetry)
        XCTAssertTrue(SharedSpacesScreenModel.action(.dismissFailure) is SharedSDK.SpacesActionDismissFailure)
        let accept = try XCTUnwrap(
            SharedSpacesScreenModel.action(.accept(invitationId: "o1")) as? SharedSDK.SpacesActionAccept
        )
        XCTAssertEqual(accept.invitationId, "o1")
        let decline = try XCTUnwrap(
            SharedSpacesScreenModel.action(.decline(invitationId: "o2")) as? SharedSDK.SpacesActionDecline
        )
        XCTAssertEqual(decline.invitationId, "o2")
        let create = try XCTUnwrap(
            SharedSpacesScreenModel.action(.create(name: "Klub")) as? SharedSDK.SpacesActionCreate
        )
        XCTAssertEqual(create.name, "Klub")
    }

    // MARK: - Space settings
    @MainActor
    func testSettingsMapsEveryPhaseAndTheProfileMembersAndInvitations() {
        let phases: [(SharedSDK.SpaceSettingsPhase, CoreKit.SpaceSettingsPhase)] = [
            (.loading, .loading), (.content, .content), (.error, .error)
        ]
        for (shared, expected) in phases {
            XCTAssertEqual(SharedSpaceSettingsScreenModel.state(settingsState(phase: shared)).phase, expected)
        }
        let state = SharedSpaceSettingsScreenModel.state(
            settingsState(
                phase: .content,
                failure: SharedSDK.SpaceFailure(kind: .unavailable, refusal: nil),
                role: .editor,
                members: [
                    SharedSDK.SpaceMemberRow(userId: "u1", name: "Jana", role: .owner),
                    SharedSDK.SpaceMemberRow(userId: "u2", name: "petr@example.com", role: .viewer)
                ],
                invitations: [SharedSDK.SpaceInvitationRow(id: "i1", email: "a@example.com", role: .editor)],
                working: true,
                writeFailure: SharedSDK.SpaceFailure(kind: nil, refusal: .memberIsOwner),
                invitationSent: true,
                feedLinkActive: true,
                feedLinkCreatedAt: "2026-12-20T10:00:00.000Z",
                feedLinkUrl: "https://s.example/api/calendar/feeds/tok"
            )
        )
        XCTAssertEqual(state.failure, SpaceFailure(kind: .unavailable))
        XCTAssertEqual(state.role, .editor)
        XCTAssertEqual([state.name, state.timezone, state.locale], ["Rodina", "Europe/Prague", "cs"])
        XCTAssertEqual(
            state.members,
            [
                SpaceMemberRow(userId: "u1", name: "Jana", role: .owner),
                SpaceMemberRow(userId: "u2", name: "petr@example.com", role: .viewer)
            ]
        )
        XCTAssertEqual(state.invitations, [SpaceInvitationRow(id: "i1", email: "a@example.com", role: .editor)])
        XCTAssertTrue(state.working)
        XCTAssertEqual(state.writeFailure, SpaceFailure(kind: nil, refusal: .memberIsOwner))
        XCTAssertTrue(state.invitationSent)
        XCTAssertTrue(state.feedLinkActive)
        XCTAssertEqual(state.feedLinkCreatedAt, "2026-12-20T10:00:00.000Z")
        XCTAssertEqual(state.feedLinkUrl, "https://s.example/api/calendar/feeds/tok")

        let bare = SharedSpaceSettingsScreenModel.state(settingsState(phase: .loading, role: nil))
        XCTAssertNil(bare.role)
        XCTAssertNil(bare.failure)
        XCTAssertNil(bare.writeFailure)
        XCTAssertFalse(bare.invitationSent)
        XCTAssertFalse(bare.feedLinkActive)
        XCTAssertNil(bare.feedLinkCreatedAt)
        XCTAssertNil(bare.feedLinkUrl)
    }

    @MainActor
    func testSettingsMapsTheSwitchOfWritingMembersChangesToTheCalendar() {
        let isOn = SharedSpaceSettingsScreenModel.state(settingsState(phase: .content, writeThrough: true))
        XCTAssertTrue(isOn.writeThrough)
        XCTAssertFalse(SharedSpaceSettingsScreenModel.state(settingsState(phase: .content)).writeThrough)
    }

    @MainActor
    func testSetWriteThroughMapsToItsKotlinActionWithTheValue() throws {
        typealias SetWriteThrough = SharedSDK.SpaceSettingsActionSetWriteThrough
        let isOn = try XCTUnwrap(SharedSpaceSettingsScreenModel.action(.setWriteThrough(true)) as? SetWriteThrough)
        XCTAssertTrue(isOn.on)
        let isOff = try XCTUnwrap(SharedSpaceSettingsScreenModel.action(.setWriteThrough(false)) as? SetWriteThrough)
        XCTAssertFalse(isOff.on)
    }

    @MainActor
    func testSettingsActionsMapToTheirKotlinActions() throws {
        XCTAssertTrue(SharedSpaceSettingsScreenModel.action(.retry) is SharedSDK.SpaceSettingsActionRetry)
        XCTAssertTrue(SharedSpaceSettingsScreenModel.action(.leave) is SharedSDK.SpaceSettingsActionLeave)
        XCTAssertTrue(
            SharedSpaceSettingsScreenModel.action(.createFeedLink) is SharedSDK.SpaceSettingsActionCreateFeedLink
        )
        XCTAssertTrue(
            SharedSpaceSettingsScreenModel.action(.replaceFeedLink) is SharedSDK.SpaceSettingsActionReplaceFeedLink
        )
        XCTAssertTrue(
            SharedSpaceSettingsScreenModel.action(.revokeFeedLink) is SharedSDK.SpaceSettingsActionRevokeFeedLink
        )
        XCTAssertTrue(
            SharedSpaceSettingsScreenModel.action(.dismissFailure) is SharedSDK.SpaceSettingsActionDismissFailure
        )
        let save = try XCTUnwrap(
            SharedSpaceSettingsScreenModel.action(.saveProfile(name: "N", timezone: "UTC", locale: "en"))
                as? SharedSDK.SpaceSettingsActionSaveProfile
        )
        XCTAssertEqual([save.name, save.timezone, save.locale], ["N", "UTC", "en"])
        let invite = try XCTUnwrap(
            SharedSpaceSettingsScreenModel.action(.invite(email: "a@example.com", role: .viewer))
                as? SharedSDK.SpaceSettingsActionInvite
        )
        XCTAssertEqual(invite.email, "a@example.com")
        XCTAssertEqual(invite.role, .viewer)
        let revoke = try XCTUnwrap(
            SharedSpaceSettingsScreenModel.action(.revoke(invitationId: "i1")) as? SharedSDK.SpaceSettingsActionRevoke
        )
        XCTAssertEqual(revoke.invitationId, "i1")
        let change = try XCTUnwrap(
            SharedSpaceSettingsScreenModel.action(.changeRole(userId: "u2", role: .editor))
                as? SharedSDK.SpaceSettingsActionChangeRole
        )
        XCTAssertEqual(change.userId, "u2")
        XCTAssertEqual(change.role, .editor)
        let remove = try XCTUnwrap(
            SharedSpaceSettingsScreenModel.action(.remove(userId: "u2")) as? SharedSDK.SpaceSettingsActionRemove
        )
        XCTAssertEqual(remove.userId, "u2")
        let transfer = try XCTUnwrap(
            SharedSpaceSettingsScreenModel.action(.transferOwnership(userId: "u3"))
                as? SharedSDK.SpaceSettingsActionTransferOwnership
        )
        XCTAssertEqual(transfer.userId, "u3")
        let delete = try XCTUnwrap(
            SharedSpaceSettingsScreenModel.action(.delete(name: "Rodina")) as? SharedSDK.SpaceSettingsActionDelete
        )
        XCTAssertEqual(delete.name, "Rodina")
    }

    @MainActor
    func testSettingsMapsItsOnlyEffect() {
        XCTAssertEqual(SharedSpaceSettingsScreenModel.effect(SharedSDK.SpaceSettingsEffectClose.shared), .close)
    }
}

// MARK: - Kotlin values
private func spacesState(
    phase: SharedSDK.SpacesPhase,
    failure: SharedSDK.FailureKind? = nil,
    spaces: [SharedSDK.SpaceRow] = [],
    invitations: [SharedSDK.SpaceInvitationOfferRow] = [],
    working: Bool = false,
    writeFailure: SharedSDK.SpaceFailure? = nil
) -> SharedSDK.SpacesState {
    SharedSDK.SpacesState(
        phase: phase,
        failure: failure,
        spaces: spaces,
        invitations: invitations,
        working: working,
        writeFailure: writeFailure
    )
}

private func settingsState(
    phase: SharedSDK.SpaceSettingsPhase,
    failure: SharedSDK.SpaceFailure? = nil,
    role: SharedSDK.SpaceRole? = .owner,
    members: [SharedSDK.SpaceMemberRow] = [],
    invitations: [SharedSDK.SpaceInvitationRow] = [],
    working: Bool = false,
    writeFailure: SharedSDK.SpaceFailure? = nil,
    invitationSent: Bool = false,
    feedLinkActive: Bool = false,
    feedLinkCreatedAt: String? = nil,
    feedLinkUrl: String? = nil,
    writeThrough: Bool = false
) -> SharedSDK.SpaceSettingsState {
    SharedSDK.SpaceSettingsState(
        phase: phase,
        failure: failure,
        role: role,
        name: "Rodina",
        timezone: "Europe/Prague",
        locale: "cs",
        members: members,
        invitations: invitations,
        working: working,
        writeFailure: writeFailure,
        invitationSent: invitationSent,
        feedLinkActive: feedLinkActive,
        feedLinkCreatedAt: feedLinkCreatedAt,
        feedLinkUrl: feedLinkUrl,
        writeThrough: writeThrough
    )
}
