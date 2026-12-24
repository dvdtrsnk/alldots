import CoreKit
import MacKit
import SwiftUI

/// What a request of Semp asks for: how risky it is, the operation and why the agent asked, with the way to its details
/// in Semp.
struct InboxApprovalView: View {

    // MARK: - Dependencies
    let card: InboxCard
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let approval = card.approval {
                HStack(spacing: 6) {
                    Text(verbatim: approval.risk.title)
                        .fontWeight(.semibold)
                        .macChip(tint: approval.risk.tint)
                    Text(verbatim: approval.operation)
                        .fontDesign(.monospaced)
                        .textSelection(.enabled)
                        .macChip()
                }
                if let reason = approval.reason {
                    Text(verbatim: reason)
                        .font(.system(size: 14))
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else {
                Text("inbox.approval.unknown", bundle: .module)
                    .font(MacTypography.body)
                    .foregroundStyle(.secondary)
            }
            Button { navigator.showSemp(.approvals) } label: {
                Label { Text("inbox.approval.show", bundle: .module) } icon: { Image(systemName: "sparkles") }
            }
            .macButton(.second())
            .accessibilityIdentifier(MacInboxIdentifiers.showInSemp)
        }
    }
}
