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
                    tag(approval.risk.title)
                        .foregroundStyle(approval.risk.tint)
                        .background(approval.risk.tint.opacity(0.14), in: .capsule)
                    tag(approval.operation)
                        .fontDesign(.monospaced)
                        .textSelection(.enabled)
                        .background(Color.primary.opacity(0.07), in: .capsule)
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
            .buttonStyle(.inboxOutline)
            .accessibilityIdentifier(MacInboxIdentifiers.showInSemp)
        }
    }

    private func tag(_ text: String) -> some View {
        Text(verbatim: text)
            .font(.system(size: 11.5, weight: .semibold))
            .lineLimit(1)
            .padding(.horizontal, 8)
            .frame(height: 21)
    }
}
