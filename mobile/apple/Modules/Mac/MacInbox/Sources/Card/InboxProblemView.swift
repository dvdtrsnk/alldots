import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A decision or a write that did not go through, over the card.
struct InboxProblemView: View {

    // MARK: - Dependencies
    let problem: InboxProblem
    let failure: FailureKind?
    let dismiss: () -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(Theme.Colors.destructive)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: problem.title).font(MacTypography.bodyStrong)
                Text(verbatim: failure.macMessage)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            Button(action: dismiss) { Image(systemName: "xmark") }
                .buttonStyle(.macIcon)
                .macHelp(Text("inbox.dismiss", bundle: .module))
                .accessibilityIdentifier(MacInboxIdentifiers.problemDismiss)
        }
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .padding(.vertical, 7)
        .inboxFloating()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacInboxIdentifiers.problem)
    }
}
