import CoreKit
import MacKit
import SwiftUI

/// The project on its way into or out of the sharing.
struct SharingTransfer: View {

    // MARK: - Dependencies
    let isEnding: Bool
    let progress: ProjectTransferProgress?

    // MARK: - Body
    var body: some View {
        VStack(spacing: MacMetrics.Spacing.medium) {
            Text(isEnding ? "sharing.ending" : "sharing.preparing", bundle: .module)
                .font(MacTypography.bodyStrong)
            bar
            Text(isEnding ? "sharing.ending.detail" : "sharing.preparing.detail", bundle: .module)
                .foregroundStyle(.secondary)
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, MacMetrics.Spacing.large)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(MacSharingIdentifiers.progress)
    }
}

// MARK: - Subviews
private extension SharingTransfer {

    @ViewBuilder var bar: some View {
        if let progress, progress.bytesTotal > 0 {
            VStack(spacing: MacMetrics.Spacing.tiny) {
                ProgressView(value: Double(progress.bytesDone), total: Double(progress.bytesTotal))
                Text(String(
                    format: String(localized: "sharing.progress", bundle: .module),
                    progress.bytesDone.formatted(.byteCount(style: .file)),
                    progress.bytesTotal.formatted(.byteCount(style: .file))
                ))
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .monospacedDigit()
            }
        } else {
            ProgressView().controlSize(.small)
        }
    }
}
