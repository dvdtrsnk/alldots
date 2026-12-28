import CoreKit
import XCTest

@testable import SpacesFeature

final class SpaceSettingsViewModelTests: XCTestCase {

    // MARK: - Properties
    private let jana = SpaceMemberRow(userId: "u1", name: "Jana", role: .owner)
    private let petr = SpaceMemberRow(userId: "u2", name: "petr@example.com", role: .editor)
    private let invitation = SpaceInvitationRow(id: "i1", email: "a@example.com", role: .viewer)

    private func content(
        role: SpaceRole = .owner,
        name: String = "Rodina",
        timezone: String = "Europe/Prague",
        locale: String = "cs",
        invitationSent: Bool = false
    ) -> SpaceSettingsState {
        SpaceSettingsState(
            phase: .content,
            role: role,
            name: name,
            timezone: timezone,
            locale: locale,
            members: [jana, petr],
            invitations: role == .owner ? [invitation] : [],
            invitationSent: invitationSent
        )
    }

    private func feedLinkContent(
        role: SpaceRole,
        active: Bool = true,
        createdAt: String? = "2026-12-20T10:00:00.000Z",
        url: String? = nil
    ) -> SpaceSettingsState {
        SpaceSettingsState(
            phase: .content,
            role: role,
            name: "Rodina",
            timezone: "Europe/Prague",
            locale: "cs",
            members: [jana, petr],
            feedLinkActive: active,
            feedLinkCreatedAt: createdAt,
            feedLinkUrl: url
        )
    }

    // MARK: - Tests
    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedSpaceSettingsScreenModel(state: SpaceSettingsState())
        let viewModel = SpaceSettingsViewModel(model: model, router: SpyRouter())
        XCTAssertEqual(viewModel.state.phase, .loading)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.publish(content())
        try await eventually { viewModel.state.members == [jana, petr] }
        XCTAssertTrue(viewModel.isOwner)
        model.publish(content(role: .viewer))
        try await eventually { !viewModel.isOwner }
    }

    @MainActor
    func testTheDraftsFollowTheProfileOnlyWhenTheSharedProfileChanges() async throws {
        let model = ScriptedSpaceSettingsScreenModel(state: content())
        let viewModel = SpaceSettingsViewModel(model: model, router: SpyRouter())
        XCTAssertEqual(viewModel.draftName, "Rodina")
        XCTAssertEqual(viewModel.draftTimezone, "Europe/Prague")
        XCTAssertEqual(viewModel.draftLocale, "cs")
        XCTAssertFalse(viewModel.hasProfileChanges)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }

        viewModel.draftName = "Domov"
        XCTAssertTrue(viewModel.hasProfileChanges)
        model.publish(content(invitationSent: true))
        try await eventually { viewModel.state.invitationSent }
        XCTAssertEqual(viewModel.draftName, "Domov", "A change that is not of the profile leaves the draft")

        model.publish(content(name: "Domov", timezone: "UTC", locale: "en"))
        try await eventually { viewModel.state.name == "Domov" }
        XCTAssertEqual([viewModel.draftName, viewModel.draftTimezone, viewModel.draftLocale], ["Domov", "UTC", "en"])
        XCTAssertFalse(viewModel.hasProfileChanges)
    }

    @MainActor
    func testIntentsAreForwardedToTheModel() {
        let model = ScriptedSpaceSettingsScreenModel(state: content())
        let viewModel = SpaceSettingsViewModel(model: model, router: SpyRouter())
        viewModel.draftName = "Domov"
        viewModel.draftTimezone = "UTC"
        viewModel.draftLocale = "en"
        viewModel.saveProfile()
        viewModel.inviteEmail = " a@example.com "
        viewModel.inviteRole = .viewer
        viewModel.invite()
        viewModel.revoke(invitation)
        viewModel.changeRole(of: petr, to: .viewer)
        viewModel.remove(petr)
        viewModel.transferOwnership(to: petr)
        viewModel.delete(typedName: "Rodina")
        viewModel.leave()
        viewModel.createFeedLink()
        viewModel.replaceFeedLink()
        viewModel.revokeFeedLink()
        viewModel.setWriteThrough(true)
        viewModel.setWriteThrough(false)
        viewModel.retry()
        viewModel.dismissFailure()
        XCTAssertEqual(
            model.actions,
            [
                .saveProfile(name: "Domov", timezone: "UTC", locale: "en"),
                .invite(email: "a@example.com", role: .viewer),
                .revoke(invitationId: "i1"),
                .changeRole(userId: "u2", role: .viewer),
                .remove(userId: "u2"),
                .transferOwnership(userId: "u2"),
                .delete(name: "Rodina"),
                .leave,
                .createFeedLink,
                .replaceFeedLink,
                .revokeFeedLink,
                .setWriteThrough(true),
                .setWriteThrough(false),
                .retry,
                .dismissFailure
            ]
        )
    }

    @MainActor
    func testTheSwitchOfWritingMembersChangesToTheCalendarIsOfferedToAnOwnerAndAnEditorOnly() {
        let offered: [(SpaceRole, Bool)] = [(.owner, true), (.editor, true), (.viewer, false)]
        for (role, expected) in offered {
            let viewModel = SpaceSettingsViewModel(
                model: ScriptedSpaceSettingsScreenModel(state: content(role: role)),
                router: SpyRouter()
            )
            XCTAssertEqual(viewModel.offersWriteThrough, expected, "\(role)")
        }
        let loading = SpaceSettingsViewModel(
            model: ScriptedSpaceSettingsScreenModel(state: SpaceSettingsState()),
            router: SpyRouter()
        )
        XCTAssertFalse(loading.offersWriteThrough)
    }

    @MainActor
    func testEveryRoleSeesWhetherItsFeedLinkIsActiveAndSinceWhen() {
        for role in [SpaceRole.owner, .editor, .viewer] {
            let active = SpaceSettingsViewModel(
                model: ScriptedSpaceSettingsScreenModel(state: feedLinkContent(role: role)),
                router: SpyRouter()
            )
            XCTAssertEqual(active.feedLinkSince, Date(timeIntervalSince1970: 1_797_760_800), "\(role)")
            XCTAssertNil(active.feedLinkSubscribeUrl, "The address is not shown again")

            let none = SpaceSettingsViewModel(
                model: ScriptedSpaceSettingsScreenModel(
                    state: feedLinkContent(role: role, active: false, createdAt: nil)
                ),
                router: SpyRouter()
            )
            XCTAssertNil(none.feedLinkSince, "\(role)")
        }
    }

    @MainActor
    func testAnActiveLinkWithoutATimeHasNoSinceAndKeepsItsState() {
        let viewModel = SpaceSettingsViewModel(
            model: ScriptedSpaceSettingsScreenModel(state: feedLinkContent(role: .editor, createdAt: nil)),
            router: SpyRouter()
        )
        XCTAssertTrue(viewModel.state.feedLinkActive)
        XCTAssertNil(viewModel.feedLinkSince)
    }

    @MainActor
    func testAFeedLinkTimeWithoutFractionsIsReadAndOneThatIsNotATimeIsNot() {
        let plain = SpaceSettingsViewModel(
            model: ScriptedSpaceSettingsScreenModel(
                state: feedLinkContent(role: .viewer, createdAt: "2026-12-20T10:00:00Z")
            ),
            router: SpyRouter()
        )
        XCTAssertEqual(plain.feedLinkSince, Date(timeIntervalSince1970: 1_797_760_800))
        let broken = SpaceSettingsViewModel(
            model: ScriptedSpaceSettingsScreenModel(state: feedLinkContent(role: .viewer, createdAt: "yesterday")),
            router: SpyRouter()
        )
        XCTAssertNil(broken.feedLinkSince)
    }

    @MainActor
    func testTheNewLinkIsCopiedAsItIsAndSubscribedToWithTheWebcalScheme() {
        for role in [SpaceRole.owner, .editor, .viewer] {
            var copied: [String] = []
            let address = "https://s.example/api/calendar/feeds/tok"
            let viewModel = SpaceSettingsViewModel(
                model: ScriptedSpaceSettingsScreenModel(state: feedLinkContent(role: role, url: address)),
                router: SpyRouter(),
                copyToPasteboard: { copied.append($0) }
            )
            viewModel.copyFeedLink()
            XCTAssertEqual(copied, [address], "\(role)")
            XCTAssertEqual(viewModel.feedLinkSubscribeUrl?.absoluteString, "webcal://s.example/api/calendar/feeds/tok")
        }
    }

    @MainActor
    func testWithoutANewLinkNothingIsCopiedOrSubscribedTo() {
        var copied: [String] = []
        let viewModel = SpaceSettingsViewModel(
            model: ScriptedSpaceSettingsScreenModel(state: feedLinkContent(role: .owner)),
            router: SpyRouter(),
            copyToPasteboard: { copied.append($0) }
        )
        viewModel.copyFeedLink()
        XCTAssertEqual(copied, [])
        XCTAssertNil(viewModel.feedLinkSubscribeUrl)
    }

    @MainActor
    func testAnInvitationNeedsAnAddressAndIsClearedOnceItIsSent() async throws {
        let model = ScriptedSpaceSettingsScreenModel(state: content())
        let viewModel = SpaceSettingsViewModel(model: model, router: SpyRouter())
        XCTAssertFalse(viewModel.canInvite)
        viewModel.inviteEmail = "   "
        XCTAssertFalse(viewModel.canInvite)
        viewModel.inviteEmail = "a@example.com"
        XCTAssertTrue(viewModel.canInvite)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.publish(content(invitationSent: true))
        try await eventually { viewModel.inviteEmail.isEmpty }
        XCTAssertTrue(viewModel.state.invitationSent)
    }

    @MainActor
    func testTheCloseEffectClosesTheSettingsThroughTheRouter() async throws {
        let model = ScriptedSpaceSettingsScreenModel(state: content(), effects: [.close])
        let router = SpyRouter()
        let viewModel = SpaceSettingsViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { router.closed == 1 }
    }

    @MainActor
    func testReleasingTheViewModelReleasesItsModel() {
        weak var weakModel: ScriptedSpaceSettingsScreenModel?
        var viewModel: SpaceSettingsViewModel?
        do {
            let model = ScriptedSpaceSettingsScreenModel(state: SpaceSettingsState())
            weakModel = model
            viewModel = SpaceSettingsViewModel(model: model, router: SpyRouter())
        }
        XCTAssertNotNil(weakModel)
        viewModel = nil
        XCTAssertNil(weakModel)
        XCTAssertNil(viewModel)
    }

    // MARK: - Helpers
    @MainActor
    private func eventually(_ condition: @MainActor () -> Bool) async throws {
        for _ in 0..<200 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("The condition did not hold in time")
    }
}
