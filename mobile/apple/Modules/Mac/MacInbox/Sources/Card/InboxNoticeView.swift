import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// What there is to say about the card that is not a field: Semp still computes it, its computation failed, it cannot
/// be used, or it needs the person to say what it is.
struct InboxNoticeView: View {

    // MARK: - Dependencies
    let card: InboxCard
    let recompute: () -> Void

    // MARK: - Body
    var body: some View {
        switch card.approvable {
        case .computing:
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                quiet(Text("inbox.computing", bundle: .module))
            }
            .padding(.leading, 2)
        case .computeFailed: failed
        case .unsupported: quiet(Text("inbox.unsupported", bundle: .module))
        case .invalid, .ready, .missingFields: invalidOrHint
        }
    }
}

// MARK: - Subviews
private extension InboxNoticeView {

    @ViewBuilder var invalidOrHint: some View {
        if let text = card.invalidText {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "exclamationmark.triangle").accessibilityHidden(true)
                Text(verbatim: text).fixedSize(horizontal: false, vertical: true)
            }
            .font(MacTypography.body)
            .foregroundStyle(Theme.Colors.destructive)
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.Colors.destructive.opacity(0.08), in: .rect(cornerRadius: MacMetrics.Radius.medium))
            .accessibilityElement(children: .combine)
        } else if card.type == .clarify {
            quiet(Text("inbox.clarify.hint", bundle: .module))
        } else if let reason = card.reason {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Image(systemName: "sparkles").foregroundStyle(.tertiary).accessibilityHidden(true)
                quiet(Text(verbatim: reason))
            }
            .padding(.leading, 2)
        }
    }

    var failed: some View {
        HStack(alignment: .center, spacing: 12) {
            Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange).accessibilityHidden(true)
            quiet(Text("inbox.computeFailed", bundle: .module))
            Spacer(minLength: 0)
            Button(action: recompute) {
                Label { Text("inbox.recompute", bundle: .module) } icon: { Image(systemName: "arrow.clockwise") }
            }
            .buttonStyle(.inboxOutline)
            .accessibilityIdentifier(MacInboxIdentifiers.recompute)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(Color.orange.opacity(0.08), in: .rect(cornerRadius: MacMetrics.Radius.medium))
    }

    func quiet(_ text: Text) -> some View {
        text
            .font(MacTypography.body)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}
