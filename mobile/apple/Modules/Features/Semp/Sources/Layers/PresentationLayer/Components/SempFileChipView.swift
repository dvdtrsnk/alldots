import CoreKit
import DesignSystem
import SwiftUI

/// A file added to the next message: its upload going on, done or failed, with a retry where one can help.
struct SempFileChipView: View {

    // MARK: - Dependencies
    let file: SempFile
    let retry: () -> Void
    let remove: () -> Void

    // MARK: - Body
    var body: some View {
        HStack(spacing: 6) {
            icon
            VStack(alignment: .leading, spacing: 1) {
                Text(file.name).font(.subheadline).lineLimit(1).truncationMode(.middle)
                if let problem {
                    Text(problem).font(.caption2).foregroundStyle(Theme.Colors.destructive)
                }
            }
            .frame(maxWidth: 180, alignment: .leading)
            if file.phase == .failed(.upload) {
                Button(action: retry) { Image(systemName: "arrow.clockwise").imageScale(.small) }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("semp.file.retry", bundle: .module))
            }
            Button(action: remove) {
                Image(systemName: "xmark").imageScale(.small).foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(removeLabel)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(.quaternary, in: RoundedRectangle(cornerRadius: 16))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SempIdentifiers.filePrefix + file.id)
    }
}

// MARK: - Subviews
private extension SempFileChipView {

    @ViewBuilder var icon: some View {
        switch file.phase {
        case .uploading:
            ProgressView()
                .controlSize(.small)
                .accessibilityLabel(Text("semp.file.uploading", bundle: .module))
        case .ready:
            Image(systemName: file.mimeType.hasPrefix("image/") ? "photo" : "doc")
                .foregroundStyle(Theme.Colors.SempKind.file)
        case .failed:
            Image(systemName: "exclamationmark.circle").foregroundStyle(Theme.Colors.destructive)
        }
    }

    var problem: String? {
        switch file.phase {
        case .uploading, .ready: nil
        case .failed(.tooLarge): String(localized: "semp.file.tooLarge", bundle: .module)
        case .failed(.tooMany): String(localized: "semp.file.tooMany", bundle: .module)
        case .failed(.upload): String(localized: "semp.file.failed", bundle: .module)
        }
    }

    var removeLabel: String {
        String(
            format: String(localized: "semp.chip.remove", bundle: .module),
            locale: .current,
            SempTargetKind.file.name,
            file.name
        )
    }
}

#Preview {
    VStack(alignment: .leading) {
        SempFileChipView(file: SempFile(id: "1", name: "faktura.pdf", mimeType: "application/pdf", phase: .ready),
                         retry: {}, remove: {})
        SempFileChipView(file: SempFile(id: "2", name: "foto.jpg", mimeType: "image/jpeg", phase: .failed(.upload)),
                         retry: {}, remove: {})
    }
    .padding()
}
