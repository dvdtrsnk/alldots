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
                Text(verbatim: item.title).font(.system(size: 14, weight: .semibold))
                if let target = item.target {
                    Text(verbatim: target).font(MacTypography.body).foregroundStyle(.secondary)
                }
                if showsSource {
                    Text(verbatim: source).font(MacTypography.caption).foregroundStyle(.tertiary).padding(.top, 1)
                }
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
                .font(.system(size: 10, weight: .semibold))
                .kerning(0.5)
                .foregroundStyle(.secondary)
            Spacer()
            Text(verbatim: item.riskLabel)
                .font(.system(size: 11, weight: .medium))
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .foregroundStyle(item.risk.color)
                .background(item.risk.color.opacity(0.13), in: .rect(cornerRadius: 5))
        }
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
                        .buttonStyle(.macPrimary)
                        .accessibilityIdentifier(MacSempIdentifiers.approve)
                    Button { decide(false) } label: { Text("semp.approval.reject", bundle: .module) }
                        .buttonStyle(.sempOutline)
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

/// A line that says what did not work.
struct SempProblemLabel: View {

    // MARK: - Dependencies
    private let text: String

    // MARK: - Init
    init(_ text: String) {
        self.text = text
    }

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Image(systemName: "exclamationmark.circle")
            Text(verbatim: text).fixedSize(horizontal: false, vertical: true)
        }
        .font(MacTypography.body)
        .foregroundStyle(Theme.Colors.destructive)
        .accessibilityElement(children: .combine)
    }
}
