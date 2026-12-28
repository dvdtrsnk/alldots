import SharedSDK
import XCTest

@testable import CoreKit

/// Checks every branch of the sharing bridges' mappings between Kotlin and Swift values with Kotlin values built here.
/// Both modules declare most of these type names, so each is qualified with its module.
final class ProjectSharingMappingTests: XCTestCase {

    // MARK: - Values
    func testEveryRefusalMapsToItsOwnValue() {
        let refusals: [(SharedSDK.ProjectSharingRefusal, CoreKit.ProjectSharingRefusal)] = [
            (.notFound, .notFound),
            (.ownerRequired, .ownerRequired),
            (.ownerCannotLeave, .ownerCannotLeave),
            (.memberIsOwner, .memberIsOwner),
            (.rateLimited, .rateLimited),
            (.validationFailed, .validationFailed),
            (.notShareable, .notShareable),
            (.transferRunning, .transferRunning),
            (.alreadyShared, .alreadyShared),
            (.notShared, .notShared)
        ]
        XCTAssertEqual(refusals.count, CoreKit.ProjectSharingRefusal.allCases.count)
        for (shared, expected) in refusals {
            XCTAssertEqual(shared.refusal, expected)
        }
    }

    func testEveryBlockAndDirectionMapsToItsOwnValue() {
        let blocks: [(SharedSDK.ProjectSharingBlock, CoreKit.ProjectSharingBlock)] = [
            (.transferRunning, .transferRunning),
            (.systemProject, .systemProject),
            (.partOfShared, .partOfShared),
            (.accountInactive, .accountInactive),
            (.eventsNotSaved, .eventsNotSaved),
            (.calendarSignIn, .calendarSignIn)
        ]
        XCTAssertEqual(blocks.count, CoreKit.ProjectSharingBlock.allCases.count)
        for (shared, expected) in blocks {
            XCTAssertEqual(shared.block, expected)
        }
        let obstacles: [SharedSDK.ProjectTransferObstacle] = [.eventsNotSaved, .calendarSignIn, .storageFull]
        XCTAssertEqual(obstacles.map(\.obstacle), CoreKit.ProjectTransferObstacle.allCases)
        XCTAssertEqual(SharedSDK.ProjectTransferDirection.share.direction, .share)
        XCTAssertEqual(SharedSDK.ProjectTransferDirection.return.direction, .return)
    }

    func testAnInviteeMapsBothWays() {
        let invitee = CoreKit.ProjectInvitee(email: "a@example.com", role: .viewer)
        XCTAssertEqual(CoreKit.ProjectInvitee(invitee.shared), invitee)
    }

    func testAFailureKeepsItsKindOrItsRefusal() {
        XCTAssertEqual(
            CoreKit.ProjectSharingFailure(SharedSDK.ProjectSharingFailure(kind: .unavailable, refusal: nil)),
            CoreKit.ProjectSharingFailure(kind: .unavailable)
        )
        XCTAssertEqual(
            CoreKit.ProjectSharingFailure(SharedSDK.ProjectSharingFailure(kind: nil, refusal: .notShareable)),
            CoreKit.ProjectSharingFailure(kind: nil, refusal: .notShareable)
        )
    }

    // MARK: - Sharing
    @MainActor
    func testSharingMapsEveryPhase() {
        let phases: [(SharedSDK.ProjectSharingPhase, CoreKit.ProjectSharingPhase)] = [
            (.loading, .loading),
            (.error, .error),
            (.none, .none),
            (.preview, .preview),
            (.preparing, .preparing),
            (.shared, .shared),
            (.ending, .ending)
        ]
        for (shared, expected) in phases {
            XCTAssertEqual(SharedProjectSharingScreenModel.state(sharingState(phase: shared)).phase, expected)
        }
    }

    @MainActor
    func testSharingTakesWhetherEventsAreInTheWayFromTheSharedState() {
        let cases: [(SharedSDK.ProjectTransferObstacle?, CoreKit.ProjectSharingBlock?)] = [
            (nil, nil), (.eventsNotSaved, .eventsNotSaved), (.calendarSignIn, .calendarSignIn), (.storageFull, nil)
        ]
        for (obstacle, expected) in cases {
            let state = SharedProjectSharingScreenModel.state(sharingState(phase: .shared, obstacle: obstacle))
            XCTAssertEqual(state.obstacleBlock, expected)
            XCTAssertEqual(state.hasEventsInTheWay, expected != nil)
        }
    }

    @MainActor
    func testSharingMapsEveryFieldOfTheState() {
        let state = SharedProjectSharingScreenModel.state(
            sharingState(
                phase: .shared,
                failure: SharedSDK.ProjectSharingFailure(kind: .unavailable, refusal: nil),
                isPartOfShared: true,
                role: .editor,
                spaceId: "s1",
                failedTransfer: .return,
                progress: SharedSDK.ProjectTransferProgress(bytesDone: 5_000_000_000, bytesTotal: 6_000_000_000),
                invitees: [SharedSDK.ProjectInvitee(email: "a@example.com", role: .viewer)],
                invalidAddress: "nobody",
                blocked: .systemProject,
                calendarWriteThrough: false,
                people: [SharedSDK.ProjectPersonRow(userId: "u1", name: "Jana", role: .owner)],
                invitations: [
                    SharedSDK.ProjectPendingInvitationRow(id: "i1", email: "b@example.com", role: .editor)
                ],
                invitationSent: true,
                feedLinkActive: true,
                feedLinkCreatedAt: "2026-12-20T10:00:00.000Z",
                feedLinkUrl: "https://s.example/api/calendar/feeds/tok",
                working: true,
                writeFailure: SharedSDK.ProjectSharingFailure(kind: nil, refusal: .memberIsOwner)
            )
        )
        XCTAssertEqual(state.failure, ProjectSharingFailure(kind: .unavailable))
        XCTAssertEqual(state.projectName, "Chalupa")
        XCTAssertTrue(state.isPartOfShared)
        XCTAssertEqual(state.role, .editor)
        XCTAssertEqual(state.spaceId, "s1")
        XCTAssertEqual(state.failedTransfer, .return)
        XCTAssertEqual(state.progress, ProjectTransferProgress(bytesDone: 5_000_000_000, bytesTotal: 6_000_000_000))
        XCTAssertEqual(state.invitees, [ProjectInvitee(email: "a@example.com", role: .viewer)])
        XCTAssertEqual(state.invalidAddress, "nobody")
        XCTAssertEqual(state.blocked, .systemProject)
        XCTAssertEqual(state.calendarWriteThrough, false)
        XCTAssertEqual(state.people, [ProjectPersonRow(userId: "u1", name: "Jana", role: .owner)])
        XCTAssertEqual(
            state.invitations,
            [ProjectPendingInvitationRow(id: "i1", email: "b@example.com", role: .editor)]
        )
        XCTAssertTrue(state.invitationSent)
        XCTAssertTrue(state.feedLinkActive)
        XCTAssertEqual(state.feedLinkCreatedAt, "2026-12-20T10:00:00.000Z")
        XCTAssertEqual(state.feedLinkUrl, "https://s.example/api/calendar/feeds/tok")
        XCTAssertTrue(state.working)
        XCTAssertEqual(state.writeFailure, ProjectSharingFailure(kind: nil, refusal: .memberIsOwner))

        XCTAssertEqual(
            SharedProjectSharingScreenModel.state(sharingState(phase: .loading)),
            ProjectSharingState(projectName: "Chalupa")
        )
    }

    @MainActor
    func testSharingMapsEveryCountOfThePreviewContents() {
        let contents = SharedProjectSharingScreenModel.state(
            sharingState(phase: .preview, contents: sharingContents())
        ).contents
        XCTAssertEqual(
            contents,
            ProjectSharingContents(
                shared: ProjectSharedParts(
                    subprojects: 1,
                    tasks: 2,
                    pages: 3,
                    files: 4,
                    fileBytes: 5_000_000_000,
                    events: 6,
                    recordings: 7,
                    transcripts: 8,
                    databases: 9,
                    heartbeats: 10,
                    mailThreads: 18,
                    lockedEvents: 19,
                    hasAgentInstructions: true
                ),
                copied: ProjectCopiedParts(people: 11, companies: 12, healthRecords: 20),
                staysYours: ProjectKeptParts(
                    links: [
                        ProjectKeptLinks(databaseKey: "tasks", count: 13),
                        ProjectKeptLinks(databaseName: "Books", count: 14)
                    ],
                    trashedItems: 15,
                    hasOlderPageVersions: true,
                    agentRuns: 16,
                    mcpTools: 17
                ),
                notShared: ProjectUnsharedParts(
                    sharedSubprojects: [ProjectSharedApart(projectId: "p9", name: "Zahrada")]
                ),
                connectedCalendarEvents: 21
            )
        )
    }

    @MainActor
    func testSharingMapsTheObstacleAndTheEventsInTheWay() {
        let events = [SharedSDK.BlockingEvent(id: "e", name: "Boiler", date: "2027-03-14", account: "a@example.com")]
        let mapped = [CoreKit.BlockingEvent(id: "e", name: "Boiler", date: "2027-03-14", account: "a@example.com")]

        let state = SharedProjectSharingScreenModel.state(
            sharingState(phase: .preview, obstacle: .calendarSignIn, obstacleEvents: events, blockedEvents: events)
        )

        XCTAssertEqual(state.obstacle, .calendarSignIn)
        XCTAssertEqual(state.obstacleEvents, mapped)
        XCTAssertEqual(state.blockedEvents, mapped)
        XCTAssertTrue(state.hasEventsInTheWay)
    }

    @MainActor
    func testSharingActionsMapToTheirKotlinActions() throws {
        typealias Model = SharedProjectSharingScreenModel
        XCTAssertTrue(Model.action(.retry) is SharedSDK.ProjectSharingActionRetry)
        XCTAssertTrue(Model.action(.back) is SharedSDK.ProjectSharingActionBack)
        XCTAssertTrue(Model.action(.confirm) is SharedSDK.ProjectSharingActionConfirm)
        XCTAssertTrue(Model.action(.createFeedLink) is SharedSDK.ProjectSharingActionCreateFeedLink)
        XCTAssertTrue(Model.action(.replaceFeedLink) is SharedSDK.ProjectSharingActionReplaceFeedLink)
        XCTAssertTrue(Model.action(.revokeFeedLink) is SharedSDK.ProjectSharingActionRevokeFeedLink)
        XCTAssertTrue(Model.action(.leave) is SharedSDK.ProjectSharingActionLeave)
        XCTAssertTrue(Model.action(.dismissFailure) is SharedSDK.ProjectSharingActionDismissFailure)

        let next = try XCTUnwrap(
            Model.action(.continue(invitees: [ProjectInvitee(email: "a@example.com", role: .editor)]))
                as? SharedSDK.ProjectSharingActionContinue
        )
        XCTAssertEqual(next.invitees.map(\.email), ["a@example.com"])
        XCTAssertEqual(next.invitees.map(\.role), [.editor])
        let invite = try XCTUnwrap(
            Model.action(.invite(email: "b@example.com", role: .viewer)) as? SharedSDK.ProjectSharingActionInvite
        )
        XCTAssertEqual(invite.email, "b@example.com")
        XCTAssertEqual(invite.role, .viewer)
        let revoke = try XCTUnwrap(
            Model.action(.revoke(invitationId: "i1")) as? SharedSDK.ProjectSharingActionRevoke
        )
        XCTAssertEqual(revoke.invitationId, "i1")
        let role = try XCTUnwrap(
            Model.action(.changeRole(userId: "u2", role: .editor)) as? SharedSDK.ProjectSharingActionChangeRole
        )
        XCTAssertEqual(role.userId, "u2")
        XCTAssertEqual(role.role, .editor)
        let remove = try XCTUnwrap(Model.action(.remove(userId: "u3")) as? SharedSDK.ProjectSharingActionRemove)
        XCTAssertEqual(remove.userId, "u3")
        let handOver = try XCTUnwrap(
            Model.action(.handOver(userId: "u4")) as? SharedSDK.ProjectSharingActionHandOver
        )
        XCTAssertEqual(handOver.userId, "u4")
        let writeThrough = try XCTUnwrap(
            Model.action(.setCalendarWriteThrough(true))
                as? SharedSDK.ProjectSharingActionSetCalendarWriteThrough
        )
        XCTAssertTrue(writeThrough.on)
        let end = try XCTUnwrap(Model.action(.end(trash: true)) as? SharedSDK.ProjectSharingActionEnd)
        XCTAssertTrue(end.trash)
    }

    @MainActor
    func testSharingEffectsMap() {
        XCTAssertEqual(
            SharedProjectSharingScreenModel.effect(SharedSDK.ProjectSharingEffectSharingEnded.shared),
            .sharingEnded
        )
        XCTAssertEqual(
            SharedProjectSharingScreenModel.effect(SharedSDK.ProjectSharingEffectProjectGone.shared),
            .projectGone
        )
    }

    // MARK: - Invitations
    @MainActor
    func testInvitationsMapEveryPhaseAndField() {
        let phases: [(SharedSDK.ProjectInvitationsPhase, CoreKit.ProjectInvitationsPhase)] = [
            (.loading, .loading), (.content, .content), (.error, .error)
        ]
        for (shared, expected) in phases {
            XCTAssertEqual(SharedProjectInvitationsScreenModel.state(invitationsState(phase: shared)).phase, expected)
        }
        let state = SharedProjectInvitationsScreenModel.state(
            invitationsState(
                phase: .content,
                failure: .unavailable,
                invitations: [
                    SharedSDK.ProjectInvitationRow(
                        id: "i1",
                        projectId: "p1",
                        projectName: "Chalupa",
                        inviterName: "Jana",
                        role: .editor
                    )
                ],
                answeringId: "i1",
                writeFailure: SharedSDK.ProjectSharingFailure(kind: nil, refusal: .transferRunning)
            )
        )
        XCTAssertEqual(state.failure, .unavailable)
        XCTAssertEqual(
            state.invitations,
            [
                ProjectInvitationRow(
                    id: "i1",
                    projectId: "p1",
                    projectName: "Chalupa",
                    inviterName: "Jana",
                    role: .editor
                )
            ]
        )
        XCTAssertEqual(state.answeringId, "i1")
        XCTAssertEqual(state.writeFailure, ProjectSharingFailure(kind: nil, refusal: .transferRunning))
        XCTAssertEqual(
            SharedProjectInvitationsScreenModel.state(invitationsState(phase: .loading)),
            ProjectInvitationsState()
        )
    }

    @MainActor
    func testInvitationActionsAndTheEffectMap() throws {
        typealias Model = SharedProjectInvitationsScreenModel
        XCTAssertTrue(Model.action(.retry) is SharedSDK.ProjectInvitationsActionRetry)
        XCTAssertTrue(Model.action(.dismissFailure) is SharedSDK.ProjectInvitationsActionDismissFailure)
        let accept = try XCTUnwrap(
            Model.action(.accept(invitationId: "i1")) as? SharedSDK.ProjectInvitationsActionAccept
        )
        XCTAssertEqual(accept.invitationId, "i1")
        let decline = try XCTUnwrap(
            Model.action(.decline(invitationId: "i2")) as? SharedSDK.ProjectInvitationsActionDecline
        )
        XCTAssertEqual(decline.invitationId, "i2")
        XCTAssertEqual(
            Model.effect(
                SharedSDK.ProjectInvitationsEffectOpenProject(projectId: "p1", spaceId: "s1", name: "Chalupa")
            ),
            .openProject(projectId: "p1", spaceId: "s1", name: "Chalupa")
        )
    }
}

func sharingContents() -> SharedSDK.ProjectSharingContents {
    SharedSDK.ProjectSharingContents(
        shared: SharedSDK.ProjectSharedParts(
            subprojects: 1,
            tasks: 2,
            pages: 3,
            files: 4,
            fileBytes: 5_000_000_000,
            events: 6,
            recordings: 7,
            transcripts: 8,
            databases: 9,
            heartbeats: 10,
            mailThreads: 18,
            lockedEvents: 19,
            hasAgentInstructions: true
        ),
        copied: SharedSDK.ProjectCopiedParts(people: 11, companies: 12, healthRecords: 20),
        staysYours: SharedSDK.ProjectKeptParts(
            links: [
                SharedSDK.ProjectKeptLinks(databaseKey: "tasks", databaseName: nil, count: 13),
                SharedSDK.ProjectKeptLinks(databaseKey: nil, databaseName: "Books", count: 14)
            ],
            trashedItems: 15,
            hasOlderPageVersions: true,
            agentRuns: 16,
            mcpTools: 17
        ),
        notShared: SharedSDK.ProjectUnsharedParts(
            sharedSubprojects: [SharedSDK.ProjectSharedApart(projectId: "p9", name: "Zahrada")]
        ),
        connectedCalendarEvents: 21
    )
}

private func sharingState(
    phase: SharedSDK.ProjectSharingPhase,
    failure: SharedSDK.ProjectSharingFailure? = nil,
    isPartOfShared: Bool = false,
    role: SharedSDK.SpaceRole = .owner,
    spaceId: String? = nil,
    failedTransfer: SharedSDK.ProjectTransferDirection? = nil,
    obstacle: SharedSDK.ProjectTransferObstacle? = nil,
    obstacleEvents: [SharedSDK.BlockingEvent] = [],
    progress: SharedSDK.ProjectTransferProgress? = nil,
    invitees: [SharedSDK.ProjectInvitee] = [],
    invalidAddress: String? = nil,
    blocked: SharedSDK.ProjectSharingBlock? = nil,
    contents: SharedSDK.ProjectSharingContents? = nil,
    blockedEvents: [SharedSDK.BlockingEvent] = [],
    calendarWriteThrough: Bool? = nil,
    people: [SharedSDK.ProjectPersonRow] = [],
    invitations: [SharedSDK.ProjectPendingInvitationRow] = [],
    invitationSent: Bool = false,
    feedLinkActive: Bool = false,
    feedLinkCreatedAt: String? = nil,
    feedLinkUrl: String? = nil,
    working: Bool = false,
    writeFailure: SharedSDK.ProjectSharingFailure? = nil
) -> SharedSDK.ProjectSharingState {
    SharedSDK.ProjectSharingState(
        phase: phase,
        failure: failure,
        projectName: "Chalupa",
        isPartOfShared: isPartOfShared,
        role: role,
        spaceId: spaceId,
        failedTransfer: failedTransfer,
        obstacle: obstacle,
        obstacleEvents: obstacleEvents,
        progress: progress,
        invitees: invitees,
        invalidAddress: invalidAddress,
        blocked: blocked,
        contents: contents,
        blockedEvents: blockedEvents,
        calendarWriteThrough: calendarWriteThrough.map { SharedSDK.KotlinBoolean(bool: $0) },
        people: people,
        invitations: invitations,
        invitationSent: invitationSent,
        feedLinkActive: feedLinkActive,
        feedLinkCreatedAt: feedLinkCreatedAt,
        feedLinkUrl: feedLinkUrl,
        working: working,
        writeFailure: writeFailure
    )
}

private func invitationsState(
    phase: SharedSDK.ProjectInvitationsPhase,
    failure: SharedSDK.FailureKind? = nil,
    invitations: [SharedSDK.ProjectInvitationRow] = [],
    answeringId: String? = nil,
    writeFailure: SharedSDK.ProjectSharingFailure? = nil
) -> SharedSDK.ProjectInvitationsState {
    SharedSDK.ProjectInvitationsState(
        phase: phase,
        failure: failure,
        invitations: invitations,
        answeringId: answeringId,
        writeFailure: writeFailure
    )
}
