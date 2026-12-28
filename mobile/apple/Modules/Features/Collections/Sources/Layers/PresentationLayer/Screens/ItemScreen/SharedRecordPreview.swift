import CoreKit
import DesignSystem
import QuickLook
import SwiftUI

/// The documents and photos of a shared health record open in the system's preview, from a temporary file that goes
/// when the preview closes. A file that cannot be written is said so and its preview closed.
struct SharedRecordPreview: ViewModifier {

    // MARK: - Dependencies
    let preview: PreviewView?
    let isShared: Bool
    let close: () -> Void

    // MARK: - State
    @State private var url: URL?
    @State private var isUnwritable = false

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .task(id: isShared ? preview?.status : nil) {
                remove()
                guard isShared, let preview, preview.status == .ready else { return }
                url = Self.temporaryFile(of: preview)
                isUnwritable = url == nil
            }
            .quickLookPreview(
                Binding(get: { url }, set: { if $0 == nil { remove(); close() } })
            )
            .alert(Text("collection.writeFailed", bundle: .module), isPresented: $isUnwritable) {
                Button(role: .cancel) { close() } label: { Text("collection.writeFailed.ok", bundle: .module) }
            } message: {
                Text(FailureKind.message(for: nil))
            }
            .onDisappear { remove() }
    }

    /// The content of `preview` as a temporary file; nil when it cannot be decoded or written.
    static func temporaryFile(of preview: PreviewView) -> URL? {
        guard let data = preview.base64.flatMap({ Data(base64Encoded: $0) }) else { return nil }
        let name = (preview.filename ?? preview.blobId).replacingOccurrences(of: "/", with: "-")
        return FilePreviewSheet.writeTemporaryFile(data, named: name)
    }

    private func remove() {
        guard let shown = url else { return }
        FilePreviewSheet.removeTemporaryFile(shown)
        url = nil
    }
}
