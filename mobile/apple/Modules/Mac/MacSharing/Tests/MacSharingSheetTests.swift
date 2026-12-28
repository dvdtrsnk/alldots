import CoreKit
import MacKit
@testable import MacSharing
import XCTest

@MainActor
final class MacSharingSheetTests: XCTestCase {

    private let ids = MacSharingIdentifiers.self

    func testEachPhaseShowsItsContentAndItsButtons() async throws {
        let cases: [(ProjectSharingState, [String], [String])] = [
            (ProjectSharingState(phase: .loading), [ids.cancel], [ids.done, ids.confirm]),
            (ProjectSharingState(phase: .none), [ids.email, ids.role, ids.cancel, ids.continue], [ids.confirm]),
            (
                ProjectSharingState(phase: .preview, contents: ProjectSharingContents()),
                [ids.contents, ids.back, ids.confirm], [ids.done]
            ),
            (ProjectSharingState(phase: .preparing), [ids.progress, ids.done], [ids.cancel, ids.confirm]),
            (ProjectSharingState(phase: .shared), [ids.end, ids.done, ids.feedCreate, ids.invite], [ids.leave]),
            (ProjectSharingState(phase: .ending), [ids.progress, ids.done], [ids.end])
        ]
        for (state, shown, hidden) in cases {
            let sheet = ShownSheet(session(state))
            try await eventually { shown.allSatisfy { sheet.identifiers.contains($0) } }
            XCTAssertTrue(Set(sheet.identifiers).isDisjoint(with: hidden), "\(state.phase)")
            sheet.close()
        }
    }

    func testABlockedPreviewCannotBeConfirmed() async throws {
        for blocked in ProjectSharingBlock.allCases {
            let sheet = ShownSheet(session(ProjectSharingState(phase: .preview, blocked: blocked)))
            try await eventually { sheet.identifiers.contains(ids.back) }
            XCTAssertTrue(sheet.identifiers.contains(ids.notice), "\(blocked)")
            XCTAssertFalse(sheet.identifiers.contains(ids.confirm), "\(blocked)")
            sheet.close()
        }
        XCTAssertEqual(Set(ProjectSharingBlock.allCases.map(\.macMessage)).count, ProjectSharingBlock.allCases.count)
    }

    func testAFailedReadSaysWhyAndTriesAgain() async throws {
        let refused = ProjectSharingFailure(kind: nil, refusal: .ownerRequired)
        let unreached = ProjectSharingFailure(kind: .unavailable)
        XCTAssertNotEqual(refused.macMessage, unreached.macMessage)
        for failure in [refused, unreached] {
            let model = ScriptedProjectSharingScreenModel(
                state: ProjectSharingState(phase: .error, failure: failure)
            )
            let sheet = ShownSheet(SharingSession(projectId: "p", model: model))
            try await eventually { sheet.press(MacKitIdentifiers.emptyAction) }
            XCTAssertEqual(model.actions, [.retry])
            sheet.close()
        }
    }

    func testEventsInTheWayAreListedAndNothingCanBeTriedAgain() async throws {
        let events = [BlockingEvent(id: "e1", name: "Standup", date: "2026-12-30"), BlockingEvent(id: "e2")]
        for obstacle in [ProjectTransferObstacle.eventsNotSaved, .calendarSignIn] {
            let block: ProjectSharingBlock = obstacle == .calendarSignIn ? .calendarSignIn : .eventsNotSaved
            let states = [
                ProjectSharingState(phase: .preview, blocked: block, blockedEvents: events),
                ProjectSharingState(
                    phase: .none, failedTransfer: .share, obstacle: obstacle, obstacleEvents: events,
                    hasEventsInTheWay: true
                ),
                ProjectSharingState(
                    phase: .shared, failedTransfer: .return, obstacle: obstacle, obstacleEvents: events,
                    hasEventsInTheWay: true
                )
            ]
            for state in states {
                let sheet = ShownSheet(session(state))
                let rows = events.map { ids.blockedEventPrefix + $0.id }
                try await eventually { rows.allSatisfy { sheet.identifiers.contains($0) } }
                let hidden = [ids.continue, ids.confirm, ids.retry, ids.email]
                XCTAssertTrue(Set(sheet.identifiers).isDisjoint(with: hidden), "\(obstacle) \(state.phase)")
                sheet.close()
            }
        }
    }

    func testAFailedEndAsksForTheSharingToBeEndedAgain() {
        XCTAssertNotEqual(
            ProjectTransferObstacle.eventsNotSaved.macReason(after: .return),
            ProjectTransferObstacle.eventsNotSaved.macReason(after: .share)
        )
        XCTAssertNil(ProjectTransferObstacle.storageFull.macReason(after: .return))
    }

    func testAFullDiskSaysSoAndOffersAnotherTry() async throws {
        let sheet = ShownSheet(session(ProjectSharingState(
            phase: .none, failedTransfer: .share, obstacle: .storageFull,
            invitees: [ProjectInvitee(email: "a@b.cz", role: .viewer)]
        )))
        try await eventually { sheet.identifiers.contains(ids.retry) }
        XCTAssertTrue(sheet.identifiers.contains(ids.notice))
        sheet.close()
    }

    func testAPressedEventClosesTheSheetAndOpensItInTheTenantOfTheProject() async throws {
        let cases: [(ProjectSharingState, String?)] = [
            (ProjectSharingState(
                phase: .preview, spaceId: "s", blocked: .eventsNotSaved, blockedEvents: [BlockingEvent(id: "e")]
            ), nil),
            (ProjectSharingState(
                phase: .shared, spaceId: "s", failedTransfer: .return, obstacle: .eventsNotSaved,
                obstacleEvents: [BlockingEvent(id: "e")], hasEventsInTheWay: true
            ), "s")
        ]
        for (state, spaceId) in cases {
            let navigator = RecordingMacNavigator()
            let sheet = ShownSheet(session(state), navigator: MacNavigator(navigator))
            try await eventually { sheet.press(ids.blockedEventPrefix + "e") }
            XCTAssertEqual(navigator.calls, [.open(.item(kind: .event, id: "e", spaceId: spaceId), .current)])
            sheet.close()
        }
    }

    func testContinuingSendsOneInviteeWithTheRole() {
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .none))
        let session = SharingSession(projectId: "p", model: model)
        session.address = "  petr@example.com "
        session.role = .viewer
        session.continueSharing()
        XCTAssertEqual(model.actions, [.continue(invitees: [ProjectInvitee(email: "petr@example.com", role: .viewer)])])
    }

    func testAFailedShareIsFilledInAgainAndOffersAnotherTry() async throws {
        let state = ProjectSharingState(
            phase: .none, failedTransfer: .share, invitees: [ProjectInvitee(email: "a@b.cz", role: .viewer)]
        )
        let session = session(state)
        let sheet = ShownSheet(session)
        try await eventually { session.address == "a@b.cz" }
        XCTAssertEqual(session.role, .viewer)
        XCTAssertTrue(sheet.identifiers.contains(ids.retry))
        XCTAssertTrue(sheet.identifiers.contains(ids.notice))
        sheet.close()
    }

    func testAnInvitationThatWentOutClearsTheAddressAndARefusedOneKeepsIt() {
        let session = session(ProjectSharingState(phase: .shared))
        let sent = ProjectSharingState(phase: .shared, invitationSent: true)
        session.address = "a@b.cz"
        session.invite()
        session.follow(ProjectSharingState(phase: .shared), ProjectSharingState(phase: .shared, invalidAddress: "a"))
        XCTAssertEqual(session.address, "a@b.cz")
        session.invite()
        session.follow(ProjectSharingState(phase: .shared), sent)
        XCTAssertEqual(session.address, "")
    }

    func testEveryQuestionAsksWithItsWordsAndSendsOnlyAfterAYes() async throws {
        let person = ProjectPersonRow(userId: "u", name: "Jana", role: .editor)
        let invitation = ProjectPendingInvitationRow(id: "i", email: "a@b.cz", role: .viewer)
        let questions: [(SharingQuestion, ProjectSharingAction, Bool)] = [
            (.end, .end(trash: false), true), (.leave, .leave, true), (.remove(person), .remove(userId: "u"), true),
            (.handOver(person), .handOver(userId: "u"), false),
            (.revoke(invitation), .revoke(invitationId: "i"), true),
            (.replaceFeedLink, .replaceFeedLink, false), (.revokeFeedLink, .revokeFeedLink, true)
        ]
        XCTAssertEqual(Set(questions.map(\.0.alert.title)).count, questions.count)
        for (question, action, isDestructive) in questions {
            let alert = question.alert
            XCTAssertEqual(alert.isDestructive, isDestructive, alert.title)
            XCTAssertNotNil(alert.confirm)
            XCTAssertNotNil(alert.cancel)
            XCTAssertFalse(alert.message.isEmpty)
            for agrees in [false, true] {
                let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .shared))
                let session = SharingSession(projectId: "p", model: model) { _, _ in agrees }
                await session.ask(question).value
                XCTAssertEqual(model.actions, agrees ? [action] : [], alert.title)
            }
        }
        XCTAssertTrue(SharingQuestion.remove(person).alert.title.contains("Jana"))
        XCTAssertTrue(SharingQuestion.handOver(person).alert.message.contains("Jana"))
        XCTAssertTrue(SharingQuestion.revoke(invitation).alert.title.contains("a@b.cz"))
    }

    func testTheOwnerManagesPeopleAndAMemberOnlyLeaves() async throws {
        let people = [
            ProjectPersonRow(userId: "o", name: "Jana", role: .owner),
            ProjectPersonRow(userId: "e", name: "Petr", role: .editor)
        ]
        for role in [SpaceRole.owner, .editor, .viewer] {
            let sheet = ShownSheet(session(ProjectSharingState(phase: .shared, role: role, people: people)))
            try await eventually { sheet.identifiers.contains(ids.personPrefix + "e") }
            let isOwner = role == .owner
            XCTAssertEqual(sheet.identifiers.contains(ids.personMenuPrefix + "e"), isOwner, "\(role)")
            XCTAssertFalse(sheet.identifiers.contains(ids.personMenuPrefix + "o"))
            XCTAssertEqual(sheet.identifiers.contains(ids.end), isOwner)
            XCTAssertEqual(sheet.identifiers.contains(ids.leave), !isOwner)
            XCTAssertFalse(sheet.identifiers.contains(ids.calendar))
            sheet.close()
        }
        let switched = ShownSheet(session(ProjectSharingState(phase: .shared, calendarWriteThrough: false)))
        try await eventually { switched.identifiers.contains(ids.calendar) }
        switched.close()
    }

    func testOnlyTheOwnerIsOfferedAnotherTryOfAFailedReturn() async throws {
        for role in [SpaceRole.owner, .editor, .viewer] {
            let sheet = ShownSheet(session(ProjectSharingState(phase: .shared, role: role, failedTransfer: .return)))
            try await eventually { sheet.identifiers.contains(ids.notice) }
            XCTAssertEqual(sheet.identifiers.contains(ids.retry), role == .owner, "\(role)")
            sheet.close()
        }
    }

    func testTheCalendarLinkInItsThreeStates() async throws {
        let cases: [(ProjectSharingState, [String])] = [
            (ProjectSharingState(phase: .shared), [ids.feedStatus, ids.feedCreate]),
            (
                ProjectSharingState(phase: .shared, feedLinkActive: true),
                [ids.feedStatus, ids.feedReplace, ids.feedRevoke]
            ),
            (
                ProjectSharingState(phase: .shared, feedLinkActive: true, feedLinkUrl: "https://a.example/f.ics"),
                [ids.feedUrl, ids.feedCopy, ids.feedSubscribe]
            )
        ]
        for (state, shown) in cases {
            let sheet = ShownSheet(session(state))
            try await eventually { shown.allSatisfy { sheet.identifiers.contains($0) } }
            sheet.close()
        }
        XCTAssertEqual(
            SharingFeedLink.subscription(to: "https://a.example/f.ics")?.absoluteString, "webcal://a.example/f.ics"
        )
        let dated = ProjectSharingState(
            phase: .shared, feedLinkActive: true, feedLinkCreatedAt: "2026-12-25T10:00:00.000Z"
        )
        XCTAssertNotNil(SharingFeedLink.since(dated))
        XCTAssertNil(SharingFeedLink.since(ProjectSharingState(phase: .shared, feedLinkActive: true)))
    }

    func testAClosedSheetKeepsItsModelUntilTheWriteEnded() async throws {
        weak var written: ScriptedProjectSharingScreenModel?
        do {
            let model = ScriptedProjectSharingScreenModel(
                state: ProjectSharingState(phase: .shared, working: true)
            )
            written = model
            SharingSession(projectId: "p", model: model).send(.createFeedLink)
        }
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertNotNil(written)
        written?.publish(ProjectSharingState(phase: .shared))
        try await eventually { written == nil }
    }

    func testAFailedWriteShowsInEveryPhaseAndIsDismissed() async throws {
        let failure = ProjectSharingFailure(kind: .rejected)
        let phases: [ProjectSharingPhase] = [.loading, .error, .none, .preview, .preparing, .shared, .ending]
        for phase in phases {
            let model = ScriptedProjectSharingScreenModel(
                state: ProjectSharingState(phase: phase, writeFailure: failure)
            )
            let sheet = ShownSheet(SharingSession(projectId: "p", model: model))
            try await eventually { sheet.press(ids.failureDismiss) }
            XCTAssertEqual(model.actions, [.dismissFailure], "\(phase)")
            sheet.close()
        }
    }

    func testAProjectThatGoesAwayIsToldUnlessTheSheetAskedForIt() async throws {
        var told: [MacAlert] = []
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .shared))
        let present: SharingSession.Present = { alert, _ in
            told.append(alert)
            return true
        }
        let left = SharingSession(projectId: "p", model: model, present: present)
        await left.ask(.leave).value
        told = []
        left.ended(.projectGone)
        let other = SharingSession(projectId: "p", model: model, present: present)
        other.follow(ProjectSharingState(), ProjectSharingState(phase: .shared, projectName: "Chalupa"))
        other.ended(.sharingEnded)
        other.ended(.projectGone)
        try await eventually { told.count == 1 }
        XCTAssertTrue(told.first?.message.contains("Chalupa") ?? false)
        XCTAssertNil(told.first?.confirm)
    }

    private func session(_ state: ProjectSharingState) -> SharingSession {
        SharingSession(projectId: "p", model: ScriptedProjectSharingScreenModel(state: state))
    }
}
