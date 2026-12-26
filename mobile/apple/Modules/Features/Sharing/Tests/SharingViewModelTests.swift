import CoreKit
import XCTest

@testable import SharingFeature

final class SharingViewModelTests: XCTestCase {

    // MARK: - Properties
    private let jana = ProjectPersonRow(userId: "u1", name: "Jana", role: .owner)
    private let petr = ProjectPersonRow(userId: "u2", name: "petr@example.com", role: .editor)

    private func shared(
        working: Bool = false,
        invitationSent: Bool = false,
        writeFailure: ProjectSharingFailure? = nil
    ) -> ProjectSharingState {
        ProjectSharingState(
            phase: .shared,
            projectName: "Chalupa",
            spaceId: "s1",
            people: [jana, petr],
            invitationSent: invitationSent,
            working: working,
            writeFailure: writeFailure
        )
    }

    // MARK: - Intents
    @MainActor
    func testEveryIntentWithoutAConfirmationSendsItsAction() {
        let invitation = ProjectPendingInvitationRow(id: "i1", email: "karel@example.com", role: .viewer)
        let intents: [((SharingViewModel) -> Void, ProjectSharingAction)] = [
            ({ $0.retry() }, .retry),
            ({ $0.back() }, .back),
            ({ $0.revoke(invitation) }, .revoke(invitationId: "i1")),
            ({ $0.changeRole(of: self.petr, to: .viewer) }, .changeRole(userId: "u2", role: .viewer)),
            ({ $0.setCalendarWriteThrough(false) }, .setCalendarWriteThrough(false)),
            ({ $0.createFeedLink() }, .createFeedLink),
            ({ $0.dismissFailure() }, .dismissFailure)
        ]
        for (intent, action) in intents {
            let model = ScriptedProjectSharingScreenModel(state: shared())
            intent(SharingViewModel(model: model, router: SharingRouterSpy()))
            XCTAssertEqual(model.actions, [action])
        }
    }

    @MainActor
    func testCancellingAnInvitationDropsItsDrafts() {
        let viewModel = SharingViewModel(
            model: ScriptedProjectSharingScreenModel(state: shared()), router: SharingRouterSpy()
        )
        viewModel.startInviting()
        viewModel.email = "petr@example.com"
        viewModel.role = .viewer

        viewModel.cancelInviting()

        XCTAssertEqual(viewModel.email, "")
        XCTAssertEqual(viewModel.role, .editor)
        XCTAssertFalse(viewModel.isInviting)
    }

    @MainActor
    func testTheTimeOfTheFeedLinkIsReadWithAndWithoutFractionsOfASecond() {
        let times: [(Bool, String?, Date?)] = [
            (true, "2026-12-25T10:00:00Z", Date(timeIntervalSince1970: 1_798_192_800)),
            (true, "2026-12-25T10:00:00.500Z", Date(timeIntervalSince1970: 1_798_192_800.5)),
            (true, "yesterday", nil),
            (true, nil, nil),
            (false, "2026-12-25T10:00:00Z", nil)
        ]
        for (isActive, created, expected) in times {
            let state = ProjectSharingState(phase: .shared, feedLinkActive: isActive, feedLinkCreatedAt: created)
            let model = ScriptedProjectSharingScreenModel(state: state)
            let viewModel = SharingViewModel(model: model, router: SharingRouterSpy())

            XCTAssertEqual(viewModel.feedLinkSince, expected, created ?? "-")
        }
    }

    // MARK: - Invitations
    @MainActor
    func testContinueInviteAndConfirmSendTheAddressAndRoleTyped() {
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .none))
        let viewModel = SharingViewModel(model: model, router: SharingRouterSpy())
        viewModel.email = "  petr@example.com "
        viewModel.role = .viewer

        viewModel.continueToPreview()
        viewModel.invite()
        viewModel.confirmSharing()

        XCTAssertEqual(
            model.actions,
            [
                .continue(invitees: [ProjectInvitee(email: "petr@example.com", role: .viewer)]),
                .invite(email: "petr@example.com", role: .viewer),
                .confirm
            ]
        )
    }

    @MainActor
    func testTheDraftsStayThroughThePreviewAndAFailedShare() async throws {
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .none))
        let viewModel = SharingViewModel(model: model, router: SharingRouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        viewModel.email = "petr@example.com"
        viewModel.role = .viewer

        let states = [
            ProjectSharingState(phase: .preview),
            ProjectSharingState(phase: .none),
            ProjectSharingState(phase: .preparing),
            ProjectSharingState(phase: .none, failedTransfer: .share)
        ]
        for state in states {
            model.publish(state)
            try await eventually { viewModel.state == state }
            XCTAssertEqual(viewModel.email, "petr@example.com")
            XCTAssertEqual(viewModel.role, .viewer)
        }
    }

    @MainActor
    func testTheDraftsGoAfterASentInvitationAlsoTheSecondOne() async throws {
        let model = ScriptedProjectSharingScreenModel(state: shared())
        let viewModel = SharingViewModel(model: model, router: SharingRouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }

        viewModel.startInviting()
        viewModel.email = "a@example.com"
        viewModel.invite()
        model.publish(shared(invitationSent: true))
        try await eventually { viewModel.email.isEmpty }
        XCTAssertFalse(viewModel.isInviting)

        viewModel.startInviting()
        viewModel.email = "b@example.com"
        viewModel.invite()
        model.publish(shared(working: true, invitationSent: true))
        try await eventually { viewModel.state.working }
        XCTAssertEqual(viewModel.email, "b@example.com")
        model.publish(shared(invitationSent: true))
        try await eventually { viewModel.email.isEmpty }
        XCTAssertFalse(viewModel.isInviting)
    }

    @MainActor
    func testAFailedSecondInvitationKeepsTheDrafts() async throws {
        let model = ScriptedProjectSharingScreenModel(state: shared(invitationSent: true))
        let viewModel = SharingViewModel(model: model, router: SharingRouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        viewModel.startInviting()
        viewModel.email = "b@example.com"
        viewModel.invite()
        model.publish(shared(working: true, invitationSent: true))
        try await eventually { viewModel.state.working }

        let failure = ProjectSharingFailure(kind: nil, refusal: .rateLimited)
        model.publish(shared(invitationSent: true, writeFailure: failure))
        try await eventually { viewModel.state.writeFailure != nil }

        XCTAssertEqual(viewModel.email, "b@example.com")
        XCTAssertTrue(viewModel.isInviting)
    }

    @MainActor
    func testTheDraftsGoWhenTheProjectIsShared() async throws {
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .preparing))
        let viewModel = SharingViewModel(model: model, router: SharingRouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        viewModel.email = "petr@example.com"

        model.publish(shared())

        try await eventually { viewModel.email.isEmpty }
    }

    @MainActor
    func testTypingAfterAnInvalidAddressDismissesTheFailure() {
        let model = ScriptedProjectSharingScreenModel(
            state: ProjectSharingState(phase: .none, invalidAddress: "petr")
        )
        let viewModel = SharingViewModel(model: model, router: SharingRouterSpy())

        viewModel.email = "petr@"

        XCTAssertEqual(model.actions, [.dismissFailure])
    }

    // MARK: - Confirmations
    @MainActor
    func testNothingIsSentBeforeTheConfirmationAndExactlyOneActionAfterIt() {
        let expected: [(SharingConfirmation, ProjectSharingAction)] = [
            (.end, .end(trash: false)),
            (.trash, .end(trash: true)),
            (.leave, .leave),
            (.remove(petr), .remove(userId: "u2")),
            (.handOver(petr), .handOver(userId: "u2")),
            (.replaceFeedLink, .replaceFeedLink),
            (.revokeFeedLink, .revokeFeedLink)
        ]
        for (confirmation, action) in expected {
            let model = ScriptedProjectSharingScreenModel(state: shared())
            let viewModel = SharingViewModel(model: model, router: SharingRouterSpy())
            viewModel.confirmation = confirmation
            XCTAssertTrue(model.actions.isEmpty, "\(confirmation)")

            viewModel.perform(confirmation)

            XCTAssertEqual(model.actions, [action], "\(confirmation)")
        }
    }
}

// MARK: - Endings
extension SharingViewModelTests {

    @MainActor
    func testADeletionThatOutlivesItsSheetLeavesThePageOnlyWhenTheProjectIsGone() async throws {
        let refusal = ProjectSharingFailure(kind: .unavailable)
        let cases: [(name: String, states: [ProjectSharingState], left: Int)] = [
            ("gone", [ProjectSharingState(phase: .ending)], 1),
            ("refused", [ProjectSharingState(phase: .shared, writeFailure: refusal)], 0),
            ("shared again, the ending never seen", [shared()], 0)
        ]
        for row in cases {
            let model = ScriptedProjectSharingScreenModel(state: shared())
            let router = SharingRouterSpy()
            let viewModel = SharingViewModel(model: model, router: router)
            let observer = Task { await viewModel.observe() }
            try await eventually { model.observations == 1 }
            viewModel.perform(.trash)
            model.publish(ProjectSharingState(phase: .shared, working: true))
            try await eventually { viewModel.state.working }

            observer.cancel()
            await observer.value
            try await eventually { model.observations == 2 }
            for state in row.states {
                model.publish(state)
                try await Task.sleep(for: .milliseconds(100))
            }
            model.emit(.projectGone)
            try await eventually { router.ended == 1 }

            XCTAssertEqual(router.abandoned, row.left, row.name)
            XCTAssertEqual(router.closed, 0, row.name)
        }
    }

    @MainActor
    func testARequestThatLeavesTheProjectSharedDoesNotEndTheSheetsOwnEnding() async throws {
        for confirmation in [SharingConfirmation.leave, .trash] {
            let model = ScriptedProjectSharingScreenModel(state: shared())
            let router = SharingRouterSpy()
            let viewModel = SharingViewModel(model: model, router: router)
            let observer = Task { await viewModel.observe() }
            try await eventually { model.observations == 1 }
            viewModel.perform(confirmation)
            model.publish(ProjectSharingState(phase: .shared, working: true))
            try await eventually { viewModel.state.working }
            model.publish(shared())
            try await eventually { !viewModel.state.working }

            // Someone else ends the project afterwards: the page is not closed as the person's own doing.
            model.emit(.projectGone)
            try await eventually { viewModel.isFinished }
            observer.cancel()
            await observer.value

            XCTAssertEqual(router.closed, 0, "\(confirmation)")
            XCTAssertEqual(router.ended, 0, "No wait is left behind: \(confirmation)")
        }
    }

    @MainActor
    func testADeletionAskedWhileARequestRunsIsNotWaitedFor() async throws {
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .shared, working: true))
        let router = SharingRouterSpy()
        let viewModel = SharingViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        try await eventually { model.observations == 1 }
        viewModel.perform(.trash)

        observer.cancel()
        await observer.value
        try await Task.sleep(for: .milliseconds(100))

        XCTAssertEqual(model.observations, 1, "Nothing waits for a request the shared screen did not take")
        XCTAssertEqual(router.ended, 0)
    }

    @MainActor
    func testADeletionThatNeverStartedEndsItsWaitAtOnce() async throws {
        let model = ScriptedProjectSharingScreenModel(state: shared())
        let router = SharingRouterSpy()
        let viewModel = SharingViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        try await eventually { model.observations == 1 }
        viewModel.perform(.trash)

        observer.cancel()
        await observer.value
        try await eventually { router.ended == 1 }

        XCTAssertEqual(router.ended, 1)
        XCTAssertEqual(router.abandoned, 0)
    }

    @MainActor
    func testTheWaitForADeletionEndsAtItsLimitAndWithItsTask() async throws {
        for (limit, isCancelled) in [(Duration.milliseconds(50), false), (AbandonedDeletion.limit, true)] {
            let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .ending))
            let router = SharingRouterSpy()
            let deletion = AbandonedDeletion(model: model, router: router)
            var ended = false
            let waiting = Task {
                await deletion.wait(limit: limit)
                ended = true
            }
            try await eventually { model.observations == 1 }

            if isCancelled { waiting.cancel() }
            try await eventually { ended }

            XCTAssertTrue(ended, "cancelled: \(isCancelled)")
            XCTAssertEqual(router.abandoned, 0)
        }
    }

    @MainActor
    func testTheLossOfTheProjectClosesItOnlyWhenThePersonsOwnLeaveOrDeletionCausedIt() async throws {
        let endings: [(SharingConfirmation?, ProjectSharingEffect, Int)] = [
            (.leave, .projectGone, 1),
            (.trash, .projectGone, 1),
            (.end, .projectGone, 0),
            (nil, .projectGone, 0),
            (nil, .sharingEnded, 0),
            (.leave, .sharingEnded, 0)
        ]
        for (confirmation, effect, closed) in endings {
            let model = ScriptedProjectSharingScreenModel(state: shared())
            let router = SharingRouterSpy()
            let viewModel = SharingViewModel(model: model, router: router)
            let observer = Task { await viewModel.observe() }
            defer { observer.cancel() }
            if let confirmation { viewModel.perform(confirmation) }

            model.emit(effect)

            try await eventually { viewModel.isFinished }
            XCTAssertEqual(router.closed, closed, "\(String(describing: confirmation)) \(effect)")
        }
    }

    @MainActor
    func testAFailedLeaveFollowedByALossFromElsewhereDoesNotCloseTheProject() async throws {
        let model = ScriptedProjectSharingScreenModel(state: shared())
        let router = SharingRouterSpy()
        let viewModel = SharingViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        viewModel.perform(.leave)
        model.publish(shared(writeFailure: ProjectSharingFailure(kind: .unavailable)))
        try await eventually { viewModel.state.writeFailure != nil }

        model.emit(.projectGone)

        try await eventually { viewModel.isFinished }
        XCTAssertEqual(router.closed, 0)
    }

    // MARK: - Feed link
    @MainActor
    func testOnlyThePressedButtonShowsTheProgressOfItsRequest() async throws {
        let model = ScriptedProjectSharingScreenModel(state: shared())
        let viewModel = SharingViewModel(model: model, router: SharingRouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }

        viewModel.perform(.revokeFeedLink)
        model.publish(shared(working: true))
        try await eventually { viewModel.state.working }
        XCTAssertTrue(viewModel.isBusy(.feedRevocation))
        XCTAssertFalse(viewModel.isBusy(.feed))

        viewModel.setCalendarWriteThrough(false)
        XCTAssertFalse(viewModel.isBusy(.feedRevocation))
    }

    @MainActor
    func testTheAddressOfTheLinkIsCopiedAndSubscribedWithWebcal() {
        let address = "https://api.example.com/feed/abc.ics"
        var copied: [String] = []
        let model = ScriptedProjectSharingScreenModel(
            state: ProjectSharingState(phase: .shared, feedLinkActive: true, feedLinkUrl: address)
        )
        let viewModel = SharingViewModel(model: model, router: SharingRouterSpy()) { copied.append($0) }

        viewModel.copyFeedLink()

        XCTAssertEqual(copied, [address])
        XCTAssertEqual(viewModel.feedLinkSubscribeUrl?.absoluteString, "webcal://api.example.com/feed/abc.ics")
    }
}
