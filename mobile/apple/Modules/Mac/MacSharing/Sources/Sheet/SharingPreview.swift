import CoreKit
import MacKit
import SwiftUI

/// "Before you share the project": who is invited, what goes along and what stays, or why it cannot be shared now.
struct SharingPreview: View {

    // MARK: - Dependencies
    @ObservedObject var session: SharingSession
    let open: (BlockingEvent) -> Void

    // MARK: - Body
    var body: some View {
        let state = session.state
        Form {
            if let blocked = state.blocked {
                Section {
                    SharingNotice(Text(verbatim: blocked.macMessage))
                    SharingBlockedEvents(events: state.blockedEvents, open: open)
                }
            } else {
                invitees
                if let contents = state.contents {
                    ForEach(SharingContentsWords().groups(contents)) { group($0) }
                }
                if state.calendarWriteThrough != nil {
                    Section { SharingCalendarSwitch(session: session) }
                }
                Section { wrapped(Text("sharing.limits", bundle: .module)) }
            }
        }
        .formStyle(.grouped)
        .accessibilityIdentifier(MacSharingIdentifiers.contents)
    }
}

// MARK: - Subviews
private extension SharingPreview {

    var invitees: some View {
        Section {
            ForEach(session.state.invitees, id: \.email) { invitee in
                LabeledContent {
                    Text(verbatim: invitee.role.sharingTitle)
                } label: {
                    Text(verbatim: invitee.email).lineLimit(1).truncationMode(.middle)
                }
            }
        }
    }

    func group(_ group: SharingContentsWords.Group) -> some View {
        Section {
            ForEach(group.lines, id: \.self) { wrapped(Text(verbatim: $0)) }
        } header: {
            if let heading = group.heading { Text(verbatim: heading) }
        }
    }

    func wrapped(_ text: Text) -> some View {
        text.fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The owner's switch for members' changes of events in a connected calendar.
struct SharingCalendarSwitch: View {

    // MARK: - Dependencies
    @ObservedObject var session: SharingSession

    // MARK: - Body
    var body: some View {
        Toggle(isOn: Binding(
            get: { session.state.calendarWriteThrough ?? false },
            set: { session.send(.setCalendarWriteThrough($0)) }
        )) {
            VStack(alignment: .leading, spacing: 2) {
                Text("sharing.calendar", bundle: .module)
                Text("sharing.calendar.detail", bundle: .module)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityIdentifier(MacSharingIdentifiers.calendar)
    }
}
