import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// Who a meeting invites and what each answered, with adding and removing where the event lets the person do it.
struct CalendarAttendanceView: View {

    // MARK: - Dependencies
    let state: ItemDetailsState
    let attendance: ItemAttendance
    let send: (ItemDetailsAction) -> Void

    // MARK: - State
    @State private var showsAll = false
    @State private var isInviting = false
    /// The change that waits to be told whether it is for this event only or for all.
    @State private var pending: Change?

    /// How many attendees show before the rest is asked for.
    private static let preview = 5

    enum Change: Equatable {

        case invite([Invitee], mailboxId: String?)
        case remove(address: String)

        func action(onlyOccurrence: Bool) -> ItemDetailsAction {
            switch self {
            case .invite(let invitees, let mailboxId):
                .invite(invitees, onlyOccurrence: onlyOccurrence, mailboxId: mailboxId)
            case .remove(let address): .removeAttendee(address: address, onlyOccurrence: onlyOccurrence)
            }
        }
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack {
                Text(verbatim: String(
                    format: String(localized: "details.invited", bundle: .module), locale: .current,
                    attendance.attendees.count
                ))
                .font(MacTypography.groupHeader)
                .foregroundStyle(.secondary)
                Spacer()
                if attendance.canInvite { inviteButton }
            }
            if let organizer = attendance.organizer {
                CalendarAttendeeRow(name: organizer.name, address: organizer.address, status: nil)
            }
            ForEach(Array(shown.enumerated()), id: \.offset) { _, attendee in row(attendee) }
            if attendance.attendees.count > Self.preview, !showsAll {
                Button { showsAll = true } label: { Text("details.invited.all", bundle: .module) }
                    .buttonStyle(.link)
                    .padding(.top, 2)
            }
        }
        .confirmationDialog(
            Text("details.invitees.scope", bundle: .module),
            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
            presenting: pending
        ) { change in
            Button { send(change.action(onlyOccurrence: true)) } label: {
                Text("details.attendance.thisEvent", bundle: .module)
            }
            Button { send(change.action(onlyOccurrence: false)) } label: {
                Text("details.attendance.allEvents", bundle: .module)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCalendarIdentifiers.attendance)
    }

    private var shown: [AttendanceAttendee] {
        showsAll ? attendance.attendees : Array(attendance.attendees.prefix(Self.preview))
    }

    private var inviteButton: some View {
        Button { isInviting = true } label: { Image(systemName: "person.badge.plus") }
            .buttonStyle(.macIcon)
            .macHelp(Text("details.invitees.add", bundle: .module))
            .accessibilityIdentifier(MacCalendarIdentifiers.invite)
            .macPopover(isPresented: $isInviting, edge: .trailing, width: 320) {
                CalendarInviteePicker(invitesByMail: attendance.invitesByMail) { invitees, mailboxId in
                    isInviting = false
                    request(.invite(invitees, mailboxId: mailboxId))
                }
            }
    }

    @ViewBuilder
    private func row(_ attendee: AttendanceAttendee) -> some View {
        let row = CalendarAttendeeRow(name: attendee.name, address: attendee.address, status: attendee.status)
        Group {
            if let personId = attendee.personId {
                Button { send(.openPerson(personId)) } label: { row }.buttonStyle(.plain)
            } else {
                row
            }
        }
        .contextMenu {
            if attendance.canRemove, !attendee.isSelf, let address = attendee.address {
                Button(role: .destructive) { request(.remove(address: address)) } label: {
                    Text("details.invitees.remove", bundle: .module)
                }
            }
        }
    }

    private func request(_ change: Change) {
        if attendance.changeAsksOccurrence {
            pending = change
        } else {
            send(change.action(onlyOccurrence: false))
        }
    }
}

/// One person of a meeting: their initials with the mark of their answer, and their name.
struct CalendarAttendeeRow: View {

    // MARK: - Dependencies
    let name: String?
    let address: String?
    /// nil for the organizer, whom nobody asks.
    let status: AttendeeStatus?

    // MARK: - Body
    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: symbol).foregroundStyle(tint).font(.system(size: 12)).frame(width: 15)
            Text(verbatim: shownName).lineLimit(1)
            if status == nil {
                Text("details.organizer", bundle: .module).font(MacTypography.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 5)
        .frame(height: 23)
        .macRow()
        .help([name, address, status.map(Self.words)].compactMap { $0 }.joined(separator: "\n"))
        .accessibilityElement(children: .combine)
        .accessibilityValue(status.map(Self.words) ?? "")
    }

    private var shownName: String {
        for text in [name, address] {
            if let text = text?.trimmingCharacters(in: .whitespaces), !text.isEmpty { return text }
        }
        return String(localized: "details.attendance.unnamed", bundle: .module)
    }

    private var symbol: String {
        switch status {
        case nil: "person.crop.circle.badge.checkmark"
        case .accepted: "checkmark.circle.fill"
        case .declined: "xmark.circle.fill"
        case .tentative: "questionmark.circle.fill"
        case .needsAction, .unknown: "circle.dashed"
        }
    }

    private var tint: Color {
        switch status {
        case .accepted: .green
        case .declined: Theme.Colors.destructive
        case .tentative: .orange
        case nil, .needsAction, .unknown: .secondary
        }
    }

    private static func words(_ status: AttendeeStatus) -> String {
        switch status {
        case .accepted: String(localized: "details.attendance.status.accepted", bundle: .module)
        case .declined: String(localized: "details.attendance.status.declined", bundle: .module)
        case .tentative: String(localized: "details.attendance.status.tentative", bundle: .module)
        case .needsAction, .unknown: String(localized: "details.attendance.status.none", bundle: .module)
        }
    }
}

/// Accept, Maybe and Decline of a meeting the person is invited to, the given answer marked. A recurring one asks first
/// whether the answer is for this event only.
struct CalendarAnswerBar: View {

    // MARK: - Dependencies
    let attendance: ItemAttendance
    let send: (ItemDetailsAction) -> Void
    @State private var asking: AttendanceReply?

    // MARK: - Body
    var body: some View {
        HStack(spacing: 6) {
            ForEach(AttendanceReply.allCases, id: \.self) { reply in
                Button { answer(reply) } label: {
                    Text(verbatim: Self.title(reply)).frame(maxWidth: .infinity)
                }
                .buttonStyle(CalendarChoiceStyle(isChosen: attendance.answer == reply))
                .accessibilityAddTraits(attendance.answer == reply ? .isSelected : [])
                .accessibilityIdentifier(MacCalendarIdentifiers.answer(reply))
            }
        }
        .padding(10)
        .confirmationDialog(
            Text("details.attendance.scope", bundle: .module),
            isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
            presenting: asking
        ) { reply in
            Button { send(.answerAttendance(reply, onlyOccurrence: true)) } label: {
                Text("details.attendance.thisEvent", bundle: .module)
            }
            Button { send(.answerAttendance(reply, onlyOccurrence: false)) } label: {
                Text("details.attendance.allEvents", bundle: .module)
            }
        }
    }

    private func answer(_ reply: AttendanceReply) {
        if attendance.recurring {
            asking = reply
        } else {
            send(.answerAttendance(reply, onlyOccurrence: false))
        }
    }

    private static func title(_ reply: AttendanceReply) -> String {
        switch reply {
        case .accept: String(localized: "details.attendance.accept", bundle: .module)
        case .tentative: String(localized: "details.attendance.tentative", bundle: .module)
        case .decline: String(localized: "details.attendance.decline", bundle: .module)
        }
    }
}

/// One of a few answers beside each other, the chosen one in the app's accent.
struct CalendarChoiceStyle: ButtonStyle {

    let isChosen: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(MacTypography.bodyStrong)
            .foregroundStyle(isChosen ? AnyShapeStyle(.white) : AnyShapeStyle(.primary))
            .padding(.horizontal, 8)
            .frame(minHeight: 26)
            .background(
                isChosen ? Theme.Colors.appAccent : Color.primary.opacity(configuration.isPressed ? 0.14 : 0.07),
                in: .rect(cornerRadius: MacMetrics.Radius.small)
            )
            .contentShape(.rect)
    }
}
