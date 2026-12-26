import CoreKit
import DesignSystem
import SwiftUI

/// The project on its way to its shared form or back: what happens, and how far the files are.
struct SharingTransferView: View {

    // MARK: - Dependencies
    let title: LocalizedStringKey
    let message: LocalizedStringKey
    let progress: ProjectTransferProgress?
    /// The name of the shared project, when the sheet is one of its subprojects.
    let partOf: String?

    // MARK: - Body
    var body: some View {
        ScrollView {
            VStack(spacing: Theme.Spacing.medium) {
                if let partOf {
                    Text("sharing.partOf \(partOf)", bundle: .module)
                        .accessibilityIdentifier(SharingIdentifiers.partOf)
                }
                if let progress, progress.bytesTotal > 0 {
                    ProgressView(value: Double(min(progress.bytesDone, progress.bytesTotal)),
                                 total: Double(progress.bytesTotal))
                        .accessibilityIdentifier(SharingIdentifiers.progress)
                    Text(
                        "sharing.progress \(Self.size(progress.bytesDone)) \(Self.size(progress.bytesTotal))",
                        bundle: .module
                    )
                    .font(.footnote)
                    .foregroundStyle(Theme.Colors.secondaryText)
                } else {
                    ProgressView()
                }
                Text(title, bundle: .module).font(.headline)
                Text(message, bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(Theme.Spacing.large)
        }
        .clearsFloatingControls()
    }
}

// MARK: - Subviews
private extension SharingTransferView {

    static func size(_ bytes: Int64) -> String {
        bytes.formatted(.byteCount(style: .file))
    }
}
