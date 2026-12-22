import CoreKit
import DesignSystem
import MacKit
import SwiftUI

// MARK: - Invited
extension ItemDetailsPage {

    /// The organizer and the first attendees with their answers, all of them once they were asked for, and the button
    /// that invites more, also before anyone is invited.
    func invitedSection(_ attendance: ItemAttendance) -> some View {
        let preview = AttendanceFormatting.preview(attendance.attendees)
        let shown = showsAllInvited ? attendance.attendees : preview.shown
        return VStack(alignment: .leading, spacing: 0) {
            DetailSectionHeader(
                title: Text(verbatim: AttendanceFormatting.invitedTitle(count: attendance.attendees.count))
            ) {
                if attendance.canInvite { inviteButton(attendance) }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacTasksIdentifiers.invited)
            if let organizer = attendance.organizer {
                AttendeeRow(name: organizer.name, address: organizer.address, status: nil)
            }
            ForEach(Array(shown.enumerated()), id: \.offset) { index, attendee in
                InvitedAttendeeRow(
                    attendee: attendee,
                    attendance: attendance,
                    identifier: MacTasksIdentifiers.invitedPrefix + String(index),
                    send: send,
                    change: { change($0, in: attendance) }
                )
            }
            if preview.hasMore, !showsAllInvited {
                Button { showsAllInvited = true } label: { Text("details.invited.all", bundle: .module) }
                    .buttonStyle(.macQuiet)
                    .accessibilityIdentifier(MacTasksIdentifiers.invitedAll)
            }
        }
        .padding(.top, 20)
    }

    private func inviteButton(_ attendance: ItemAttendance) -> some View {
        Button { isInviting = true } label: {
            Label { Text("details.invitees.add", bundle: .module) } icon: { Image(systemName: "person.badge.plus") }
        }
        .buttonStyle(.macQuiet)
        .accessibilityIdentifier(MacTasksIdentifiers.invitedAdd)
        .macPopover(isPresented: $isInviting, edge: .bottom, width: 340) {
            InviteePicker(
                models: models,
                invitesByMail: attendance.invitesByMail,
                message: InviteeFormatting.message(for: state),
                cancel: { isInviting = false },
                confirm: { invitees, mailboxId in
                    confirmedInvite = .invite(invitees, mailboxId: mailboxId)
                    isInviting = false
                }
            )
            .onDisappear {
                // Asked for once the popover is gone, so that nothing covers the question it may lead to.
                guard let confirmed = confirmedInvite else { return }
                confirmedInvite = nil
                change(confirmed, in: attendance)
            }
        }
    }

    /// Sends `change` at once, or asks first whether it is for this event only or for all events.
    private func change(_ change: InviteeChange, in attendance: ItemAttendance) {
        if let action = change.immediateAction(in: attendance) { send(action) } else { pendingInvitees = change }
    }
}

// MARK: - Rows
/// One person of a meeting: their initials, their name and, for the organizer, the word Organizer. An attendee's answer
/// is a small symbol on the initials.
struct AttendeeRow: View {

    // MARK: - Dependencies
    let name: String?
    let address: String?
    /// `nil` for the organizer, whose answer the meeting does not ask.
    let status: AttendeeStatus?

    // MARK: - Body
    var body: some View {
        HStack(spacing: 10) {
            PersonAvatar(name: AttendanceFormatting.displayName(name: name, address: address), size: 24)
                .overlay(alignment: .bottomTrailing) {
                    if let status {
                        Image(systemName: AttendanceFormatting.symbol(status))
                            .font(.system(size: 10, weight: .bold))
                            .foregroundStyle(AttendanceFormatting.tint(status))
                            .background(Theme.Colors.card, in: .circle)
                            .offset(x: 3, y: 3)
                            .accessibilityHidden(true)
                    }
                }
            Text(verbatim: AttendanceFormatting.displayName(name: name, address: address)).lineLimit(1)
            if status == nil {
                Text("details.organizer", bundle: .module).font(MacTypography.caption).foregroundStyle(.tertiary)
            }
            Spacer(minLength: 0)
        }
        .font(MacTypography.body)
        .frame(height: 34)
        .help(address ?? "")
        .accessibilityElement(children: .combine)
        .accessibilityValue(status.map(AttendanceFormatting.statusLabel) ?? "")
    }
}

/// An attendee, who opens as a person when they are one, with a button under the pointer that takes them off the event
/// where the event allows it.
private struct InvitedAttendeeRow: View {

    let attendee: AttendanceAttendee
    let attendance: ItemAttendance
    let identifier: String
    let send: (ItemDetailsAction) -> Void
    let change: (InviteeChange) -> Void
    @State private var isHovering = false

    var body: some View {
        let removable = InviteeChange.removableAddress(of: attendee, in: attendance)
        HStack(spacing: 0) {
            row
            if let removable {
                Button { change(.remove(address: removable)) } label: { Image(systemName: "minus.circle") }
                    .buttonStyle(.macIcon)
                    .opacity(isHovering ? 1 : 0)
                    .macHelp(Text("details.invitees.remove", bundle: .module))
                    .accessibilityIdentifier(identifier + ".remove")
            }
        }
        .onHover { isHovering = $0 }
        .contextMenu {
            if let removable {
                Button(role: .destructive) { change(.remove(address: removable)) } label: {
                    Text("details.invitees.remove", bundle: .module)
                }
            }
        }
    }

    @ViewBuilder private var row: some View {
        let content = AttendeeRow(name: attendee.name, address: attendee.address, status: attendee.status)
        if let personId = attendee.personId {
            Button { send(.openPerson(personId)) } label: { content.contentShape(.rect) }
                .buttonStyle(.plain)
                .padding(.horizontal, 6)
                .macRow()
                .padding(.horizontal, -6)
                .accessibilityIdentifier(identifier)
        } else {
            content.accessibilityIdentifier(identifier)
        }
    }
}

// MARK: - Occurrence choice
extension View {

    /// Asks whether the `pending` change of a recurring event's invitees is for this event only or for all events,
    /// and sends it with the answer.
    func inviteeChangeScope(
        _ pending: Binding<InviteeChange?>,
        send: @escaping (ItemDetailsAction) -> Void
    ) -> some View {
        occurrenceChoice(pending, title: Text("details.invitees.scope", bundle: .module)) { change, onlyOccurrence in
            send(change.action(onlyOccurrence: onlyOccurrence))
        }
    }

    /// Asks whether `pending` is meant for this event only or for all events of its series.
    func occurrenceChoice<Pending>(
        _ pending: Binding<Pending?>,
        title: Text,
        choose: @escaping (Pending, Bool) -> Void
    ) -> some View {
        confirmationDialog(
            title,
            isPresented: Binding(
                get: { pending.wrappedValue != nil },
                set: { if !$0 { pending.wrappedValue = nil } }
            ),
            titleVisibility: .visible,
            presenting: pending.wrappedValue
        ) { value in
            Button { choose(value, true) } label: { Text("details.attendance.thisEvent", bundle: .module) }
            Button { choose(value, false) } label: { Text("details.attendance.allEvents", bundle: .module) }
        }
    }
}

// MARK: - Answer
/// The line under an event the person is invited to: accept, maybe and decline, with the current answer marked. For a
/// recurring event a click first asks whether the answer is for this event only or for all events.
struct AttendanceAnswerBar: View {

    // MARK: - Dependencies
    let attendance: ItemAttendance
    let send: (ItemDetailsAction) -> Void

    // MARK: - State
    /// The answer waiting for the choice between this event and all events.
    @State private var asking: AttendanceReply?

    // MARK: - Body
    var body: some View {
        HStack(spacing: 6) {
            ForEach(AttendanceReply.allCases, id: \.self) { button($0) }
        }
        .padding(.horizontal, 16)
        .frame(height: 48)
        .frame(maxWidth: .infinity)
        .background(.bar)
        .overlay(alignment: .top) { Divider() }
        .occurrenceChoice($asking, title: Text("details.attendance.scope", bundle: .module)) { reply, onlyOccurrence in
            send(.answerAttendance(reply, onlyOccurrence: onlyOccurrence))
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacTasksIdentifiers.answerBar)
    }

    // MARK: - Methods
    /// What a click on `reply` sends at once; `nil` when the event is recurring and the bar asks first.
    static func immediateAction(for reply: AttendanceReply, in attendance: ItemAttendance) -> ItemDetailsAction? {
        attendance.recurring ? nil : .answerAttendance(reply, onlyOccurrence: false)
    }

    private func button(_ reply: AttendanceReply) -> some View {
        let isMarked = attendance.answer == reply
        return Button {
            if let action = Self.immediateAction(for: reply, in: attendance) { send(action) } else { asking = reply }
        } label: {
            HStack(spacing: 5) {
                if isMarked { Image(systemName: "checkmark").font(.system(size: 10, weight: .bold)) }
                Text(verbatim: AttendanceFormatting.replyTitle(reply))
            }
            .font(MacTypography.bodyStrong)
            .foregroundStyle(isMarked ? Color.white : .primary)
            .frame(maxWidth: 160, minHeight: 28)
            .background(
                isMarked ? Theme.Colors.appAccent : Color.primary.opacity(0.07),
                in: .rect(cornerRadius: MacMetrics.Radius.small)
            )
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isMarked ? .isSelected : [])
        .accessibilityIdentifier(MacTasksIdentifiers.answerPrefix + "\(reply)")
    }
}
