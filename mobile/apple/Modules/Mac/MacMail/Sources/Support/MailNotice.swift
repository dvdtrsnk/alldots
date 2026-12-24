import MacKit
import SwiftUI

/// A line over a list or a message that says what went wrong or what the person can decide, with one action.
struct MailNotice: View {

    // MARK: - Dependencies
    let symbol: String
    var tint = Color.orange
    let text: String
    var detail: String?
    var action: Text?
    var actionIdentifier = MacMailIdentifiers.notice
    var perform: () -> Void = {}
    var dismiss: (() -> Void)?

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: MacMetrics.Spacing.small) {
            Image(systemName: symbol).foregroundStyle(tint).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: text).font(MacTypography.caption.weight(.medium))
                if let detail {
                    Text(verbatim: detail).font(MacTypography.caption).foregroundStyle(.secondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let action {
                Button(action: perform) { action }
                    .controlSize(.small)
                    .accessibilityIdentifier(actionIdentifier)
            }
            if let dismiss {
                Button(action: dismiss) { Image(systemName: "xmark").font(.system(size: 9, weight: .bold)) }
                    .buttonStyle(.plain)
                    .foregroundStyle(.secondary)
                    .macHelp(Text("mail.notice.dismiss", bundle: .module))
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(tint.opacity(0.11), in: .rect(cornerRadius: MacMetrics.Radius.medium))
    }
}
