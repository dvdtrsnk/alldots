import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The files of the message being written, each with how far it got.
struct SempFileChips: View {

    // MARK: - Dependencies
    let files: [SempFile]
    let send: (SempThreadAction) -> Void

    // MARK: - Body
    var body: some View {
        SempFlow(spacing: 6) {
            ForEach(files) { file in
                chip(file).accessibilityIdentifier(MacSempIdentifiers.filePrefix + file.id)
            }
        }
    }

    // MARK: - Subviews
    private func chip(_ file: SempFile) -> some View {
        HStack(spacing: 5) {
            symbol(file)
            Text(verbatim: file.name).lineLimit(1).truncationMode(.middle)
            if case .failed(let problem) = file.phase {
                Text(verbatim: Self.message(problem)).foregroundStyle(Theme.Colors.destructive).lineLimit(1)
                if problem == .upload {
                    Button { send(.retryFile(id: file.id)) } label: { Image(systemName: "arrow.clockwise") }
                        .buttonStyle(.plain)
                        .macHelp(Text("semp.file.retry", bundle: .module))
                        .accessibilityIdentifier(MacSempIdentifiers.fileRetryPrefix + file.id)
                }
            }
            Button { send(.dismiss(.file(id: file.id))) } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 8, weight: .bold))
                    .foregroundStyle(.secondary)
                    .frame(width: 14, height: 14)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .macHelp(Text(verbatim: removeLabel(file)))
        }
        .sempHug(maxWidth: 360)
        .macChip()
        .help(file.name)
    }

    @ViewBuilder
    private func symbol(_ file: SempFile) -> some View {
        switch file.phase {
        case .uploading:
            ProgressView()
                .controlSize(.mini)
                .accessibilityLabel(Text("semp.file.uploading", bundle: .module))
        case .ready:
            Image(systemName: file.mimeType.hasPrefix("image/") ? "photo" : "doc").foregroundStyle(.secondary)
        case .failed:
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Theme.Colors.destructive)
        }
    }

    private func removeLabel(_ file: SempFile) -> String {
        String(format: String(localized: "semp.file.remove", bundle: .module), locale: .current, file.name)
    }

    static func message(_ problem: SempFileProblem) -> String {
        switch problem {
        case .tooLarge: String(localized: "semp.file.tooLarge", bundle: .module)
        case .tooMany: String(localized: "semp.file.tooMany", bundle: .module)
        case .upload: String(localized: "semp.file.failed", bundle: .module)
        }
    }
}
