import CoreKit
import XCTest

@testable import TasksFeature

/// The invitee picker's rows, the message that invites through Messages, when a change of the invitees is sent at
/// once and whom a swipe removes.
final class InviteeFormattingTests: XCTestCase {

    // MARK: - Properties
    private let calendar = Calendar(identifier: .gregorian)
    private let american = Locale(identifier: "en_US")

    // MARK: - Rows
    func testARowIsWrittenByWhatItOffers() {
        let rows: [(InviteeRow, String, String)] = [
            (InviteeRow(kind: .personAddress, name: "Eva", address: "eva@x.test", personId: "p1"), "Eva", "eva@x.test"),
            (InviteeRow(kind: .personAddress, name: " ", address: "eva@x.test", personId: "p1"), "eva@x.test",
             "eva@x.test"),
            (InviteeRow(kind: .newAddress, name: nil, address: "new@x.test"), "new@x.test", "New address"),
            (InviteeRow(kind: .message, name: "Karel", address: nil, phone: "602000111", personId: "p2"), "Karel",
             "602000111 · No e-mail address"),
            (InviteeRow(kind: .message, name: "Jana", address: nil, personId: "p3"), "Jana", "No e-mail address"),
            (InviteeRow(kind: .message, name: nil, address: nil, phone: "602000111"), "602000111", "No e-mail address")
        ]
        for (row, title, subtitle) in rows {
            XCTAssertEqual(InviteeFormatting.title(row), title)
            XCTAssertEqual(InviteeFormatting.subtitle(row), subtitle)
        }
    }

    func testTwoAddressesOfOnePersonAreTwoRows() {
        let work = InviteeRow(kind: .personAddress, name: "Eva", address: "eva@work.test", personId: "p1")
        let home = InviteeRow(kind: .personAddress, name: "Eva", address: "eva@home.test", personId: "p1")
        XCTAssertNotEqual(InviteeFormatting.rowId(work), InviteeFormatting.rowId(home))
    }

    // MARK: - Message
    func testTheMessageHasTheTitleTheDayTheTimeAndThePlace() {
        let state = ItemDetailsState(
            phase: .content,
            kind: .event,
            title: "Schůzka",
            place: " Karlín ",
            date: "2026-12-03",
            timeFrom: "09:00",
            timeTo: "10:30"
        )
        XCTAssertEqual(
            InviteeFormatting.message(for: state, calendar: calendar, locale: american),
            "Invitation: Schůzka\nThursday, December 3, 2026, 9:00–10:30\nKarlín"
        )
    }

    func testTheMessageLeavesOutWhatTheEventDoesNotHave() {
        var state = ItemDetailsState(phase: .content, kind: .event, title: "Den", date: "2026-12-03", allDay: true)
        XCTAssertEqual(
            InviteeFormatting.message(for: state, calendar: calendar, locale: american),
            "Invitation: Den\nThursday, December 3, 2026"
        )
        state.date = nil
        XCTAssertEqual(InviteeFormatting.message(for: state, calendar: calendar, locale: american), "Invitation: Den")
    }

    // MARK: - Changes
    func testARecurringEventAsksBeforeAChangeAndAnotherSendsItAtOnceForAllEvents() {
        let eva = Invitee(address: "eva@x.test", name: "Eva", personId: "p1")
        let changes: [InviteeChange] = [.invite([eva], mailboxId: "m1"), .remove(address: "petr@x.test")]
        let asking = ItemAttendance(organizer: nil, attendees: [], recurring: true, changeAsksOccurrence: true)
        let single = ItemAttendance(organizer: nil, attendees: [])
        for change in changes {
            XCTAssertNil(change.immediateAction(in: asking))
            XCTAssertEqual(change.immediateAction(in: single), change.action(onlyOccurrence: false))
        }
        XCTAssertEqual(
            InviteeChange.invite([eva], mailboxId: "m1").action(onlyOccurrence: true),
            .invite([eva], onlyOccurrence: true, mailboxId: "m1")
        )
        XCTAssertEqual(
            InviteeChange.remove(address: "petr@x.test").action(onlyOccurrence: false),
            .removeAttendee(address: "petr@x.test", onlyOccurrence: false)
        )
    }

    func testOnlyAnotherAttendeeWithAnAddressIsRemovedAndOnlyWhereTheEventAllows() {
        let petr = AttendanceAttendee(name: "Petr", address: "petr@x.test", status: .accepted)
        let myself = AttendanceAttendee(name: "Me", address: "me@x.test", status: .accepted, isSelf: true)
        let unnamed = AttendanceAttendee(name: "Jana", address: nil, status: .accepted)
        let removing = ItemAttendance(organizer: nil, attendees: [petr, myself, unnamed], canRemove: true)
        let keeping = ItemAttendance(organizer: nil, attendees: [petr, myself, unnamed])
        XCTAssertEqual(InviteeChange.removableAddress(of: petr, in: removing), "petr@x.test")
        XCTAssertNil(InviteeChange.removableAddress(of: myself, in: removing))
        XCTAssertNil(InviteeChange.removableAddress(of: unnamed, in: removing))
        XCTAssertNil(InviteeChange.removableAddress(of: petr, in: keeping))
    }

    // MARK: - Identifiers
    func testTheInviteeIdentifiersAreDistinctAndNamed() {
        let identifiers = [
            TasksIdentifiers.invitedAdd, TasksIdentifiers.invitedRemove, TasksIdentifiers.inviteesThisEvent,
            TasksIdentifiers.inviteesAllEvents, TasksIdentifiers.inviteesScreen, TasksIdentifiers.inviteesCancel,
            TasksIdentifiers.inviteesConfirm, TasksIdentifiers.inviteesMailboxes, TasksIdentifiers.inviteesSendLink
        ]
        XCTAssertEqual(
            identifiers,
            [
                "taskDetails.invited.add", "taskDetails.invited.remove", "taskDetails.invitees.thisEvent",
                "taskDetails.invitees.allEvents", "invitees.screen", "invitees.cancel", "invitees.confirm",
                "invitees.mailboxes", "invitees.sendLink"
            ]
        )
        XCTAssertEqual(Set(identifiers).count, identifiers.count)
        XCTAssertEqual(TasksIdentifiers.inviteesRowPrefix + "0", "invitees.row.0")
        XCTAssertEqual(TasksIdentifiers.inviteesPickedPrefix + "eva@x.test", "invitees.picked.eva@x.test")
        XCTAssertEqual(TasksIdentifiers.inviteesSavePrefix + "eva@x.test", "invitees.save.eva@x.test")
    }
}
