import DesignSystem
import MacKit
import SwiftUI

/// A row of the list: the kind of the card as a tinted symbol, what it is called, and under it the kind and when it was
/// captured.
struct InboxRowView: View {

    // MARK: - Dependencies
    let row: InboxRow
    let isSelected: Bool

    // MARK: - Body
    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            InboxSymbol(symbol: row.symbol, tint: row.tint, size: 26)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: row.title)
                    .font(MacTypography.bodyStrong)
                    .lineLimit(1)
                HStack(spacing: 4) {
                    Text(verbatim: row.subtitle).lineLimit(1)
                    if row.hasAttachments {
                        Image(systemName: "paperclip")
                            .font(.system(size: 9.5, weight: .medium))
                            .accessibilityLabel(Text("inbox.attachment", bundle: .module))
                    }
                }
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            if let mark = row.mark { markView(mark) }
        }
        .padding(.horizontal, 8)
        .frame(height: 44)
        .background(isSelected ? Theme.Colors.appAccent.opacity(0.13) : .clear, in: .rect(cornerRadius: 7))
        .macRow(radius: 7)
    }

    // MARK: - Private
    @ViewBuilder
    private func markView(_ mark: InboxRow.Mark) -> some View {
        switch mark {
        case .computing:
            ProgressView().controlSize(.mini).accessibilityLabel(Text("inbox.computing", bundle: .module))
        case .problem:
            Image(systemName: "exclamationmark.circle")
                .font(.system(size: 12))
                .foregroundStyle(Theme.Colors.destructive)
                .accessibilityLabel(Text("inbox.mark.problem", bundle: .module))
        case .missing:
            Image(systemName: "circle.dashed")
                .font(.system(size: 12))
                .foregroundStyle(.orange)
                .help(Text("inbox.mark.missing", bundle: .module))
                .accessibilityLabel(Text("inbox.mark.missing", bundle: .module))
        case .edited:
            InboxEditedDot()
        }
    }
}
