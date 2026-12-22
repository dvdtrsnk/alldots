import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A request in the list of chats: what it would do and to what, with the two answers at its end. A click opens all
/// requests.
struct SempApprovalRow: View {

    // MARK: - Dependencies
    let item: SempApprovalItem
    let openAll: () -> Void
    let decide: (Bool) -> Void

    // MARK: - Body
    var body: some View {
        HStack(spacing: 2) {
            Button(action: openAll) {
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 5) {
                        Circle().fill(item.risk.color).frame(width: 6, height: 6)
                        Text(verbatim: item.title).font(MacTypography.bodyStrong)
                    }
                    Text(verbatim: detail)
                        .font(MacTypography.caption)
                        .foregroundStyle(item.decisionFailed ? Theme.Colors.destructive : .secondary)
                }
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            if item.decision == .pending {
                Button { decide(true) } label: {
                    Image(systemName: "checkmark").foregroundStyle(Theme.Colors.sempSuccess)
                }
                .buttonStyle(.macIcon)
                .macHelp(Text("semp.approval.approve", bundle: .module))
                .accessibilityIdentifier(MacSempIdentifiers.approve)
                Button { decide(false) } label: { Image(systemName: "xmark") }
                    .buttonStyle(.macIcon)
                    .macHelp(Text("semp.approval.reject", bundle: .module))
                    .accessibilityIdentifier(MacSempIdentifiers.reject)
            } else if item.isBeingDecided {
                ProgressView().controlSize(.mini).frame(width: 26)
            }
        }
        .padding(.leading, 8)
        .padding(.trailing, 2)
        .padding(.vertical, 5)
        .macRow()
        .help(help)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSempIdentifiers.approvalPrefix + item.id)
    }

    // MARK: - Text
    private var detail: String {
        if item.decisionFailed { return FailureKind.sempMessage(for: item.decisionFailure) }
        return item.outcomeLabel ?? item.target ?? item.sourceLabel
    }

    private var help: String {
        [item.title, item.target, item.riskLabel].compactMap(\.self).joined(separator: " · ")
    }
}
