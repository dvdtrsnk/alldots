import CoreKit
import DesignSystem
import MacKit
import SwiftUI
import UniformTypeIdentifiers

/// The file of an item of Files, shown on its page as the system previews it, with a larger look and a copy to
/// another place a click away. A file larger than `automaticLimit` is downloaded only when the person asks.
struct FilePanel: View {

    // MARK: - Dependencies
    @ObservedObject var store: ItemStore

    // MARK: - State
    @State private var url: URL?
    @State private var enlarged: URL?
    @State private var isSaving = false
    /// The file was downloaded and could not be written for the preview.
    @State private var isUnwritable = false
    private static let automaticLimit: Int64 = 25_000_000

    // MARK: - Body
    var body: some View {
        if let file {
            VStack(spacing: 0) {
                preview
                    .frame(maxWidth: .infinity)
                    .frame(height: 380)
                Divider()
                bar(file)
            }
            .background(Color.primary.opacity(0.03))
            .clipShape(.rect(cornerRadius: MacMetrics.Radius.medium))
            .overlay {
                RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                    .strokeBorder(Color.primary.opacity(0.09), lineWidth: 1)
            }
            .quickLookPreview($enlarged)
            .fileExporter(
                isPresented: $isSaving,
                document: url.map(SavedFile.init),
                contentType: .data,
                defaultFilename: file.name
            ) { result in
                guard case .failure(let error) = result else { return }
                Task { await MacAlert(title: file.name, message: error.localizedDescription).present(over: nil) }
            }
            .task(id: file.blobId) { if file.byteSize <= Self.automaticLimit { load(file) } }
            .onChange(of: store.state.preview?.status, initial: true) { _, status in
                guard status == .ready, let preview = store.state.preview else { return }
                if let url { TemporaryFile.remove(url) }
                url = TemporaryFile.write(preview)
                isUnwritable = url == nil
            }
            .onDisappear {
                if let url { TemporaryFile.remove(url) }
                url = nil
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacCollectionsIdentifiers.filePanel)
        }
    }
}

// MARK: - File
private extension FilePanel {

    struct Held {

        let propertyKey: String
        let blobId: String
        let name: String
        let byteSize: Int64
    }

    var file: Held? {
        for field in store.state.fields {
            if case .blob(let blobId, let filename, let mimeType, let byteSize) = field.content {
                return Held(
                    propertyKey: field.propertyKey,
                    blobId: blobId,
                    name: filename ?? mimeType,
                    byteSize: byteSize
                )
            }
        }
        return nil
    }

    func load(_ file: Held) {
        isUnwritable = false
        store.send(.preview(.load(propertyKey: file.propertyKey)))
    }
}

// MARK: - Subviews
private extension FilePanel {

    @ViewBuilder var preview: some View {
        if let url {
            QuickLookView(url: url)
        } else if store.state.preview?.status == .error || isUnwritable {
            MacStatusView(.failure(store.state.preview?.failure) { if let file { load(file) } })
        } else if store.state.preview?.status == .loading {
            MacStatusView(.loading)
        } else if let file {
            MacStatusView(.empty(
                title: Text("preview.large", bundle: .module),
                symbol: "doc",
                action: .init(Text("preview.load", bundle: .module)) { load(file) }
            ))
        }
    }

    func bar(_ file: Held) -> some View {
        HStack(spacing: 6) {
            Text(verbatim: file.name).lineLimit(1).truncationMode(.middle).help(file.name)
            Text(verbatim: FieldFormat().fileSize(file.byteSize)).foregroundStyle(.secondary).fixedSize()
            Spacer(minLength: 8)
            if let url {
                Button { enlarged = url } label: { Image(systemName: "arrow.up.left.and.arrow.down.right") }
                    .macHelp(Text("collection.quickLook", bundle: .module))
                    .accessibilityIdentifier(MacCollectionsIdentifiers.fileEnlarge)
                Button { isSaving = true } label: { Image(systemName: "square.and.arrow.down") }
                    .macHelp(Text("preview.saveAs", bundle: .module))
                    .accessibilityIdentifier(MacCollectionsIdentifiers.fileSave)
                ShareLink(item: url) { Image(systemName: "square.and.arrow.up") }
                    .macHelp(Text("preview.share", bundle: .module))
            }
        }
        .buttonStyle(.macIcon)
        .font(MacTypography.body)
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .frame(height: 36)
    }
}

/// The downloaded file as it is copied to the place the person names.
private struct SavedFile: FileDocument {

    static let readableContentTypes = [UTType.data]
    let url: URL

    init(url: URL) { self.url = url }

    /// It is only written, never opened.
    init(configuration: ReadConfiguration) throws { throw CocoaError(.featureUnsupported) }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { try FileWrapper(url: url) }
}
