import CoreKit
import DesignSystem
import SwiftUI

/// The bar under an event the person is invited to: Accept, Maybe and Decline, the current answer marked. For a
/// recurring event a tap first asks whether the answer is for this event only or for all events.
struct AttendanceAnswerBar: View {

    // MARK: - Dependencies
    let attendance: ItemAttendance
    let send: (ItemDetailsAction) -> Void

    // MARK: - State
    /// The answer waiting for the choice between this event and all events.
    @State private var asking: AttendanceReply?

    // MARK: - Body
    var body: some View {
        HStack(spacing: Theme.Spacing.small) {
            ForEach(AttendanceReply.allCases, id: \.self) { reply in
                button(reply)
            }
        }
        .controlSize(.large)
        .padding(.horizontal, Theme.Spacing.medium)
        .padding(.bottom, Theme.Spacing.small)
        .hidesFloatingControls()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TasksIdentifiers.attendanceBar)
        .confirmationDialog(
            Text("details.attendance.scope", bundle: .module),
            isPresented: askingShown,
            titleVisibility: .visible,
            presenting: asking
        ) { reply in
            Button { send(.answerAttendance(reply, onlyOccurrence: true)) } label: {
                Text("details.attendance.thisEvent", bundle: .module)
            }
            .accessibilityIdentifier(TasksIdentifiers.attendanceThisEvent)
            Button { send(.answerAttendance(reply, onlyOccurrence: false)) } label: {
                Text("details.attendance.allEvents", bundle: .module)
            }
            .accessibilityIdentifier(TasksIdentifiers.attendanceAllEvents)
        }
        .holdsScreen(asking != nil)
    }

    // MARK: - Methods
    /// What a tap on `reply` sends at once; `nil` when the event is recurring and the bar asks first.
    static func immediateAction(for reply: AttendanceReply, in attendance: ItemAttendance) -> ItemDetailsAction? {
        attendance.recurring ? nil : .answerAttendance(reply, onlyOccurrence: false)
    }

    /// The identifier of the button of `reply`.
    static func identifier(_ reply: AttendanceReply) -> String {
        switch reply {
        case .accept: TasksIdentifiers.attendanceAccept
        case .tentative: TasksIdentifiers.attendanceTentative
        case .decline: TasksIdentifiers.attendanceDecline
        }
    }
}

// MARK: - Subviews
private extension AttendanceAnswerBar {

    @ViewBuilder
    func button(_ reply: AttendanceReply) -> some View {
        let marked = attendance.answer == reply
        let button = Button { tap(reply) } label: {
            Text(AttendanceFormatting.replyTitle(reply))
                .lineLimit(1)
                .frame(maxWidth: .infinity)
        }
        Group {
            if marked {
                button.buttonStyle(.glassProminent).tint(Theme.Colors.appAccent)
            } else {
                button.buttonStyle(.glass)
            }
        }
        .accessibilityAddTraits(marked ? .isSelected : [])
        .accessibilityIdentifier(Self.identifier(reply))
    }
}

// MARK: - Private
private extension AttendanceAnswerBar {

    var askingShown: Binding<Bool> {
        Binding(get: { asking != nil }, set: { if !$0 { asking = nil } })
    }

    func tap(_ reply: AttendanceReply) {
        if let action = Self.immediateAction(for: reply, in: attendance) {
            send(action)
        } else {
            asking = reply
        }
    }
}

// MARK: - Preview
#Preview {
    VStack {
        Spacer()
        AttendanceAnswerBar(attendance: ItemDetailsState.previewMeeting.attendance ?? ItemAttendance(
            organizer: nil,
            attendees: []
        )) { _ in }
    }
}
