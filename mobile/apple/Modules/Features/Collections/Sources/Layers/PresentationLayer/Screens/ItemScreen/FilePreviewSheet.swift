import CoreKit
import DesignSystem
import SwiftUI

/// A file of an item downloaded in full: an image or the first page of a PDF, else what is known about the file,
/// and a way to hand it to another app.
struct FilePreviewSheet: View {

    // MARK: - Dependencies
    let preview: PreviewView
    let fields: [FieldView]
    let format: FieldFormat
    let send: (ItemAction) -> Void

    // MARK: - State
    @State private var shareURL: URL?

    // MARK: - Body
    var body: some View {
        NavigationStack {
            content
                .navigationTitle(preview.filename ?? preview.mimeType)
                .inlineNavigationTitle()
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button { send(.preview(.close)) } label: { Text("preview.done", bundle: .module) }
                    }
                    if let shareURL {
                        PlainToolbarItem(placement: .primaryAction) { ShareLink(item: shareURL) }
                    }
                }
        }
        .task(id: preview.status) {
            removeShareFile()
            shareURL = temporaryFile
        }
        .onDisappear { removeShareFile() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(CollectionsIdentifiers.previewSheet)
    }
}

// MARK: - Subviews
private extension FilePreviewSheet {

    @ViewBuilder var content: some View {
        switch preview.status {
        case .loading:
            StatusView(.loading)
        case .error:
            StatusView(.failure(message: Text(FailureKind.message(for: preview.failure)), retry: {
                if let propertyKey = Self.propertyKey(of: preview.blobId, in: fields) {
                    send(.preview(.load(propertyKey: propertyKey)))
                }
            }))
        case .ready:
            if let image = decoded {
                ScrollView([.horizontal, .vertical]) {
                    Image(decorative: image, scale: 1).resizable().scaledToFit().padding(Theme.Spacing.medium)
                }
            } else {
                StatusView(.empty(message: Text("preview.unsupported", bundle: .module), systemImage: "doc"))
            }
        }
    }

    var data: Data? {
        preview.base64.flatMap { Data(base64Encoded: $0) }
    }

    var decoded: CGImage? {
        data.flatMap { PreviewImage.image(from: $0, mimeType: preview.mimeType) }
    }

    /// The file written to the temporary directory under its own name, so another app receives a named file.
    var temporaryFile: URL? {
        guard preview.status == .ready, let data else { return nil }
        let name = (preview.filename ?? preview.blobId).replacingOccurrences(of: "/", with: "-")
        return Self.writeTemporaryFile(data, named: name)
    }

    func removeShareFile() {
        guard let shareURL else { return }
        Self.removeTemporaryFile(shareURL)
        self.shareURL = nil
    }
}

// MARK: - Temporary file
extension FilePreviewSheet {

    /// Writes `data` as `name` into a folder of its own in the temporary directory, so two previews of equal names
    /// never share a file; nil when it cannot be written.
    static func writeTemporaryFile(_ data: Data, named name: String) -> URL? {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let url = folder.appendingPathComponent(name)
        guard (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)) != nil,
            (try? data.write(to: url, options: .atomic)) != nil
        else {
            try? FileManager.default.removeItem(at: folder)
            return nil
        }
        return url
    }

    /// Removes the folder `writeTemporaryFile` made for `url`.
    static func removeTemporaryFile(_ url: URL) {
        try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
    }
}

// MARK: - Retry
extension FilePreviewSheet {

    /// The key of the file property that holds the blob `blobId`, which is what loading a preview is asked by.
    static func propertyKey(of blobId: String, in fields: [FieldView]) -> String? {
        fields.first { field in
            guard case .blob(let id, _, _, _) = field.content else { return false }
            return id == blobId
        }?.propertyKey
    }
}
