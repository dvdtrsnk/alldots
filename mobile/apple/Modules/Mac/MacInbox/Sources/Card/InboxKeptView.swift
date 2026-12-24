import DesignSystem
import MacKit
import SwiftUI

/// The items that taking a decision back left in a space, until the person dismisses it.
struct InboxKeptView: View {

    // MARK: - Dependencies
    let names: [String]
    let dismiss: () -> Void

    // MARK: - Body
    var body: some View {
        MacFloatingBar {
            Image(systemName: "person.2.fill")
                .foregroundStyle(Theme.Colors.appAccent)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text("inbox.kept.title", bundle: .module).font(MacTypography.bodyStrong)
                Text(verbatim: InboxSpaceUndoText.kept(names))
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            Button(action: dismiss) { Image(systemName: "xmark") }
                .macButton(.rowIcon)
                .macHelp(Text("inbox.dismiss", bundle: .module))
                .accessibilityIdentifier(MacInboxIdentifiers.keptDismiss)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacInboxIdentifiers.kept)
    }
}
