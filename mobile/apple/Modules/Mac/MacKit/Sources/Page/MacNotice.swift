import SwiftUI

// MARK: - Notice
extension View {

    /// Shows `text` in a bar at the bottom of the page until the person closes it, for a change that was not saved. It
    /// never blocks the page, so what the person was doing goes on.
    public func macNotice(_ text: String?, dismiss: @escaping @MainActor () -> Void) -> some View {
        overlay(alignment: .bottom) {
            if let text {
                MacNoticeBar(text: text, dismiss: dismiss).padding(16).transition(.opacity)
            }
        }
        .animation(MacMetrics.animation, value: text)
    }
}

private struct MacNoticeBar: View {

    // MARK: - Dependencies
    let text: String
    let dismiss: @MainActor () -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange).accessibilityHidden(true)
            Text(verbatim: text)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(MacKitIdentifiers.notice)
            Button(action: dismiss) { Text("notice.dismiss", bundle: .module) }
                .buttonStyle(.macQuiet)
                .accessibilityIdentifier(MacKitIdentifiers.noticeDismiss)
        }
        .font(MacTypography.body)
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .padding(.vertical, 5)
        .background(MacColors.floating, in: .rect(cornerRadius: MacMetrics.Radius.medium))
        .overlay {
            RoundedRectangle(cornerRadius: MacMetrics.Radius.medium).strokeBorder(MacColors.separator, lineWidth: 1)
        }
        .shadow(color: .black.opacity(0.14), radius: 12, y: 4)
        .frame(maxWidth: 520)
    }
}
