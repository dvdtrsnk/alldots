import MacKit
import SwiftUI

/// The line of an answer that every member of the named shared projects reads too.
struct MailSeenInLine: View {

    let projects: [String]

    var body: some View {
        if !projects.isEmpty {
            Label { Text(verbatim: Self.text(projects)) } icon: { Image(systemName: "person.2") }
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(MacMailIdentifiers.seenIn)
        }
    }

    static func text(_ projects: [String]) -> String {
        mailText(
            projects.count > 1 ? "compose.seenIn.several %@" : "compose.seenIn %@",
            ListFormatter.localizedString(byJoining: projects)
        )
    }
}
