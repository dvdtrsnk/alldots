import DesignSystem
import SwiftUI

/// Says whose eyes an answer meets besides its recipients': everybody in the projects that hold the conversation.
/// It is read out when it changes.
struct MailSeenInLine: View {

    // MARK: - Dependencies
    let projects: [String]

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let line = ProjectMailText.seenIn(projects) {
                Label { Text(verbatim: line) } icon: { Image(systemName: "person.2") }
                    .font(.footnote)
                    .foregroundStyle(Theme.Colors.secondaryText)
                    .padding(.vertical, Theme.Spacing.small)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier(MailIdentifiers.seenIn)
            }
        }
        .onChange(of: projects) { _, changed in
            if let line = ProjectMailText.seenIn(changed) {
                AccessibilityNotification.Announcement(line).post()
            }
        }
    }
}
