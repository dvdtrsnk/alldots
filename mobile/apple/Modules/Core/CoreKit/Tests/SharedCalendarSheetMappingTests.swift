import SharedSDK
import XCTest

@testable import CoreKit

/// Checks every branch of the mappings of the calendars sheet and the invitations sheet.
@MainActor
final class SharedCalendarSheetMappingTests: XCTestCase {

    // MARK: - Calendars list
    func testTheListMapsEveryPhase() {
        typealias Model = SharedCalendarListScreenModel
        XCTAssertEqual(Model.state(CalendarKotlin.listState(.loading)).phase, .loading)
        XCTAssertEqual(Model.state(CalendarKotlin.listState(.content)).phase, .content)
        XCTAssertEqual(
            Model.state(CalendarKotlin.listState(.error, failure: .unavailable)).phase,
            .failure(.unavailable)
        )
        XCTAssertEqual(Model.state(CalendarKotlin.listState(.error)).phase, .failure(nil))
    }

    func testTheListMapsRowsSwatchesDetailAndImpact() {
        let state = SharedCalendarListScreenModel.state(CalendarKotlin.listState(.content))
        XCTAssertEqual(
            state.calendars,
            [CoreKit.CalendarRow(
                id: "c1", name: "Work", color: "#007AFF", hidden: true, notify: false, group: .own, systemKey: nil,
                isDefault: true, canRename: false, canDelete: true
            ), CoreKit.CalendarRow(CalendarKotlin.spaceRow())]
        )
        XCTAssertEqual(
            state.accounts,
            [
                CoreKit.CalendarAccountSection(
                    id: "m1", name: "Gmail", provider: "gmail", status: .needsConsent, address: "me@gmail.com"
                ),
                CoreKit.CalendarAccountSection(id: "")
            ]
        )
        XCTAssertEqual(state.swatches, [CoreKit.CalendarSwatch(key: "red", hex: "#FF3B30")])
        XCTAssertEqual(state.detailId, "c1")
        XCTAssertEqual(
            state.impact,
            CoreKit.CalendarImpact(calendarId: "c1", eventCount: 4, recipientCount: 2, cancellationCount: 1)
        )
        XCTAssertTrue(state.busy)
        XCTAssertTrue(state.problem)
        XCTAssertEqual(state.problemFailure, .rejected)
    }

    func testCalendarGroupsMapOneToOne() {
        let groups: [SharedSDK.CalendarGroup] = [.own, .system, .subscription, .account, .space]
        XCTAssertEqual(groups.map { CoreKit.CalendarGroup($0) }, [.own, .system, .subscription, .account, .space])
    }

    func testAnAccountRowMapsItsAccountAndProviderValues() {
        XCTAssertEqual(
            CoreKit.CalendarRow(CalendarKotlin.accountRow()),
            CoreKit.CalendarRow(
                id: "g1", name: "Family", color: "#0B8043", hidden: false, notify: true, group: .account,
                systemKey: nil, isDefault: false, canRename: true, canDelete: false, accountId: "m1", readOnly: true,
                remoteName: "Rodina", remoteColor: "#16A765", usesRemoteColor: true, takesNewEvents: false
            )
        )
    }

    func testListActionsMapEveryCase() throws {
        typealias Model = SharedCalendarListScreenModel
        XCTAssertTrue(Model.action(.retry) is SharedSDK.CalendarListActionRetry)
        XCTAssertTrue(Model.action(.refresh) is SharedSDK.CalendarListActionRefresh)
        XCTAssertEqual(
            (
                Model.change(.useRemoteColor(calendarId: "g")) as? SharedSDK.CalendarListActionChangeUseRemoteColor
            )?.calendarId, "g"
        )
        XCTAssertEqual(
            (
                Model.action(.change(.toggleHidden(calendarId: "a"))) as? SharedSDK.CalendarListActionChangeToggleHidden
            )?.calendarId, "a"
        )
        XCTAssertEqual((Model.action(.setAllHidden(true)) as? SharedSDK.CalendarListActionSetAllHidden)?.hidden, true)
        let only = Model.action(.showOnly(calendarId: "work")) as? SharedSDK.CalendarListActionShowOnly
        XCTAssertEqual(only?.calendarId, "work")
        XCTAssertEqual(
            (Model.action(.openDetail(calendarId: "b")) as? SharedSDK.CalendarListActionOpenDetail)?.calendarId,
            "b"
        )
        XCTAssertTrue(Model.action(.closeDetail) is SharedSDK.CalendarListActionCloseDetail)
        let rename = try XCTUnwrap(
            Model.change(.rename(calendarId: "c", name: "N")) as? SharedSDK.CalendarListActionChangeRename
        )
        XCTAssertEqual([rename.calendarId, rename.name], ["c", "N"])
        let color = try XCTUnwrap(
            Model.change(.setColor(calendarId: "d", color: "#000000")) as? SharedSDK.CalendarListActionChangeSetColor
        )
        XCTAssertEqual([color.calendarId, color.color], ["d", "#000000"])
        let notify = try XCTUnwrap(
            Model.change(.setNotify(calendarId: "e", notify: false)) as? SharedSDK.CalendarListActionChangeSetNotify
        )
        XCTAssertEqual(notify.calendarId, "e")
        XCTAssertFalse(notify.notify)
        XCTAssertEqual((Model.action(.add(name: "Trips")) as? SharedSDK.CalendarListActionAdd)?.name, "Trips")
        XCTAssertEqual(
            (
                Model.action(.requestDelete(calendarId: "f")) as? SharedSDK.CalendarListActionRequestDelete
            )?.calendarId, "f"
        )
        XCTAssertTrue(Model.action(.confirmDelete) is SharedSDK.CalendarListActionConfirmDelete)
        XCTAssertTrue(Model.action(.cancelDelete) is SharedSDK.CalendarListActionCancelDelete)
        XCTAssertTrue(Model.action(.openSleep) is SharedSDK.CalendarListActionOpenSleep)
        XCTAssertTrue(Model.action(.dismissProblem) is SharedSDK.CalendarListActionDismissProblem)
    }

    func testTheListEffectMaps() {
        XCTAssertEqual(SharedCalendarListScreenModel.effect(SharedSDK.CalendarListEffectOpenSleep.shared), .openSleep)
    }

    // MARK: - Invitations
    func testInvitationsMapEveryPhase() {
        typealias Model = SharedInvitationsScreenModel
        XCTAssertEqual(Model.state(CalendarKotlin.invitationsState(.loading)).phase, .loading)
        XCTAssertEqual(Model.state(CalendarKotlin.invitationsState(.content)).phase, .content)
        XCTAssertEqual(
            Model.state(CalendarKotlin.invitationsState(.error, failure: .notFound)).phase,
            .failure(.notFound)
        )
        XCTAssertEqual(Model.state(CalendarKotlin.invitationsState(.error)).phase, .failure(nil))
    }

    func testInvitationsMapTabsItemsAndCounts() {
        let state = SharedInvitationsScreenModel.state(CalendarKotlin.invitationsState(
            .content, tab: .answered, items: [CalendarKotlin.invitation(
                kind: .sharedCalendarNotice,
                status: .acknowledged
            )]
        ))
        XCTAssertEqual(state.tab, .answered)
        XCTAssertEqual(state.pending, 2)
        XCTAssertEqual(state.answering, "i1")
        XCTAssertTrue(state.problem)
        XCTAssertEqual(state.problemFailure, .unavailable)
        let item = state.items.first
        XCTAssertEqual(item?.kind, .sharedCalendarNotice)
        XCTAssertEqual(item?.status, .acknowledged)
        XCTAssertEqual(item?.title, "Review")
        XCTAssertEqual(item?.startsAt, "2026-10-22T11:00:00.000Z")
        XCTAssertEqual(item?.timeZone, "Europe/Prague")
        XCTAssertEqual(item?.place, "Office")
        XCTAssertEqual(item?.organizerName, "Petr")
        XCTAssertEqual([item?.firstDay, item?.lastDay], ["2026-10-22", "2026-10-23"])
        XCTAssertEqual(
            SharedInvitationsScreenModel.state(CalendarKotlin.invitationsState(.content)).tab, .pending
        )
    }

    func testInvitationStatusesMapOneToOne() {
        let statuses: [SharedSDK.InvitationItemStatus] = [
            .pending, .accepted, .tentative, .declined, .acknowledged, .cancelled
        ]
        XCTAssertEqual(
            statuses.map { CoreKit.InvitationItemStatus($0) },
            [.pending, .accepted, .tentative, .declined, .acknowledged, .cancelled]
        )
        XCTAssertEqual(CoreKit.InvitationItemKind(.invite), .invite)
    }

    func testInvitationActionsMapEveryCase() throws {
        typealias Model = SharedInvitationsScreenModel
        XCTAssertTrue(Model.action(.retry) is SharedSDK.InvitationsActionRetry)
        XCTAssertEqual((Model.action(.showTab(.answered)) as? SharedSDK.InvitationsActionShowTab)?.tab, .answered)
        XCTAssertEqual((Model.action(.showTab(.pending)) as? SharedSDK.InvitationsActionShowTab)?.tab, .pending)
        XCTAssertTrue(Model.action(.dismissProblem) is SharedSDK.InvitationsActionDismissProblem)
        let replies: [(CoreKit.InvitationReply, SharedSDK.InvitationReply)] = [
            (.accept, .accept), (.tentative, .tentative), (.decline, .decline), (.acknowledge, .acknowledge)
        ]
        for (reply, expected) in replies {
            let answer = try XCTUnwrap(
                Model.action(.answer(invitationId: "i1", reply: reply)) as? SharedSDK.InvitationsActionAnswer
            )
            XCTAssertEqual(answer.invitationId, "i1")
            XCTAssertEqual(answer.reply, expected)
        }
    }
}
