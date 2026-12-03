import CoreKit
import DesignSystem
import SwiftUI

/// An attendee in the Invited section and on the page of all of them: opens the attendee's person when there is one
/// and the sheet can open it, and offers a swipe to remove the attendee when the event lets the person remove them.
struct InvitedAttendeeRow: View {

    // MARK: - Dependencies
    let attendee: AttendanceAttendee
    let attendance: ItemAttendance
    let opensPeople: Bool
    let send: (ItemDetailsAction) -> Void
    /// Asks for a change of the invitees, which a recurring event confirms first.
    let change: (InviteeChange) -> Void

    // MARK: - Body
    var body: some View {
        content
            .swipeActions(edge: .trailing) {
                if let address = InviteeChange.removableAddress(of: attendee, in: attendance) {
                    Button(role: .destructive) { change(.remove(address: address)) } label: {
                        Label { Text("details.invitees.remove", bundle: .module) } icon: { Image(systemName: "trash") }
                    }
                    .accessibilityIdentifier(TasksIdentifiers.invitedRemove)
                }
            }
    }
}

// MARK: - Subviews
private extension InvitedAttendeeRow {

    @ViewBuilder var content: some View {
        if opensPeople, let personId = attendee.personId {
            Button { send(.openPerson(personId)) } label: {
                AttendeeRow(attendee: attendee).foregroundStyle(Color.primary)
            }
            .listRowButton()
        } else {
            AttendeeRow(attendee: attendee)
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
        confirmationDialog(
            Text("details.invitees.scope", bundle: .module),
            isPresented: Binding(get: { pending.wrappedValue != nil }, set: { if !$0 { pending.wrappedValue = nil } }),
            titleVisibility: .visible,
            presenting: pending.wrappedValue
        ) { change in
            Button { send(change.action(onlyOccurrence: true)) } label: {
                Text("details.attendance.thisEvent", bundle: .module)
            }
            .accessibilityIdentifier(TasksIdentifiers.inviteesThisEvent)
            Button { send(change.action(onlyOccurrence: false)) } label: {
                Text("details.attendance.allEvents", bundle: .module)
            }
            .accessibilityIdentifier(TasksIdentifiers.inviteesAllEvents)
        }
    }
}
