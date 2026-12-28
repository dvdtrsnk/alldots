import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// One approval request: what Semp wants to do, how risky it is, and the two answers; once decided, how it came out.
struct SempApprovalCard<Details: View>: View {

    // MARK: - Dependencies
    let item: SempApprovalItem
    /// Whether to say where the request came from, which its own conversation does not have to.
    var showsSource = true
    /// Called with `true` to approve, `false` to reject.
    let decide: (Bool) -> Void
    /// More about the request, under its source.
    @ViewBuilder let details: Details

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            header
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: item.title).font(MacTypography.body.weight(.semibold))
                if let target = item.target {
                    Text(verbatim: target).font(MacTypography.body).foregroundStyle(.secondary)
                }
                if showsSource { origin.padding(.top, 1) }
            }
            .textSelection(.enabled)
            details
            footer
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .sempCard()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSempIdentifiers.approvalPrefix + item.id)
    }
}

// MARK: - Subviews
private extension SempApprovalCard {

    var header: some View {
        HStack {
            Text("semp.approval.wants", bundle: .module)
                .font(MacTypography.groupHeader)
                .foregroundStyle(.secondary)
            Spacer()
            Text(verbatim: item.riskLabel)
                .foregroundStyle(item.risk.color)
                .macChip(tint: item.risk.color)
        }
    }

    /// The shared project the request comes from, with its mark, before what asked for it.
    var origin: some View {
        HStack(spacing: 4) {
            if let project = item.spaceName {
                Text(verbatim: project).lineLimit(1).foregroundStyle(.secondary)
                SharedProjectMark().fixedSize()
                Text(verbatim: "\u{00B7}")
            }
            Text(verbatim: source).lineLimit(1)
        }
        .font(MacTypography.caption)
        .foregroundStyle(.tertiary)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: spokenOrigin))
    }

    var spokenOrigin: String {
        guard let project = item.spaceName else { return source }
        let shared = String(localized: "project.shared", bundle: .module)
        return [project, shared, source].joined(separator: ", ")
    }

    var source: String {
        [item.sourceLabel, SempTime.started(item.requestedAt)].compactMap(\.self).joined(separator: " · ")
    }

    @ViewBuilder var footer: some View {
        if item.decision == .pending {
            VStack(alignment: .leading, spacing: 8) {
                if item.decisionFailed {
                    SempProblemLabel(FailureKind.sempMessage(for: item.decisionFailure))
                }
                HStack(spacing: 8) {
                    Button { decide(true) } label: { Text("semp.approval.approve", bundle: .module) }
                        .macButton(.primary)
                        .accessibilityIdentifier(MacSempIdentifiers.approve)
                    Button { decide(false) } label: { Text("semp.approval.reject", bundle: .module) }
                        .macButton(.second())
                        .accessibilityIdentifier(MacSempIdentifiers.reject)
                }
            }
            .padding(.top, 4)
        } else if let outcome = item.outcomeLabel {
            HStack(spacing: 6) {
                if item.isBeingDecided {
                    ProgressView().controlSize(.mini)
                } else {
                    Image(systemName: item.outcomeSymbol)
                }
                Text(verbatim: outcome).fixedSize(horizontal: false, vertical: true)
            }
            .font(MacTypography.bodyStrong)
            .foregroundStyle(item.outcomeColor)
            .padding(.top, 2)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(MacSempIdentifiers.approvalOutcome)
        }
    }
}

// MARK: - Without details
extension SempApprovalCard where Details == EmptyView {

    init(item: SempApprovalItem, showsSource: Bool = true, decide: @escaping (Bool) -> Void) {
        self.init(item: item, showsSource: showsSource, decide: decide) { EmptyView() }
    }
}

// MARK: - Risk
extension SempRisk {

    var color: Color {
        switch self {
        case .irreversible: Theme.Colors.destructive
        case .outbound: Theme.Colors.sempWaiting
        case .breaksLink: Theme.Colors.appAccent
        case .write: Theme.Colors.secondaryText
        }
    }
}

// MARK: - Outcome
extension SempApprovalItem {

    /// Whether the answer or what it allowed is still on its way.
    var isBeingDecided: Bool {
        switch decision {
        case .approving, .rejecting, .queued: true
        case .pending, .executed, .rejected, .conflict: false
        }
    }

    /// Whether the answer has not reached the server yet.
    var isSendingDecision: Bool { decision == .approving || decision == .rejecting }

    var outcomeColor: Color {
        switch decision {
        case .executed: Theme.Colors.sempSuccess
        case .conflict: Theme.Colors.sempWaiting
        case .approving, .rejecting, .queued, .rejected, .pending: Theme.Colors.secondaryText
        }
    }

    var outcomeSymbol: String {
        switch decision {
        case .executed: "checkmark.circle.fill"
        case .conflict: "exclamationmark.triangle.fill"
        case .rejected: "xmark.circle.fill"
        case .approving, .rejecting, .queued, .pending: "circle"
        }
    }
}
