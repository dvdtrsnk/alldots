import AppKit
import CoreKit
import Foundation
import UniformTypeIdentifiers

/// A file the person picked, dropped or pasted, read into the form the shared ViewModel takes: its name, its media type
/// and its bytes as Base64 text.
struct CaptureFile: Equatable, Sendable {

    // MARK: - Properties
    let filename: String
    let mimeType: String
    let base64: String
    let source: InboxCaptureSource

    // MARK: - Reading
    /// Reads the file at `url`, which may be outside the app's sandbox and then needs its security scope, away from
    /// the main thread.
    @concurrent
    static func read(_ url: URL) async throws -> CaptureFile {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let type = UTType(filenameExtension: url.pathExtension)
        return CaptureFile(
            filename: url.lastPathComponent,
            mimeType: type?.preferredMIMEType ?? "application/octet-stream",
            base64: try Data(contentsOf: url).base64EncodedString(),
            source: .files
        )
    }

    /// A picture without a file: from the photo library, dragged from a page or pasted. It is named for the moment
    /// `time` (`HH:mm`), as the type its data has says.
    static func picture(_ data: Data, type: UTType?, time: String, source: InboxCaptureSource) -> CaptureFile {
        let type = type ?? .jpeg
        let name = String(format: String(localized: "journal.capture.photoName", bundle: .module), time)
        let suffix = type.preferredFilenameExtension.map { ".\($0)" } ?? ""
        return CaptureFile(
            filename: name + suffix,
            mimeType: type.preferredMIMEType ?? "image/jpeg",
            base64: data.base64EncodedString(),
            source: source
        )
    }
}

// MARK: - Drag and drop
extension CaptureFile {

    /// What a drop has to hold to be attached.
    static let droppedTypes: [UTType] = [.fileURL, .image]

    /// The file of a dropped item; nil when it cannot be read.
    @MainActor
    static func read(_ provider: NSItemProvider) async -> CaptureFile? {
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            guard let url = await provider.fileURL() else { return nil }
            return try? await read(url)
        }
        let identifier = provider.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .image) == true }
        guard let identifier, let data = await provider.data(of: identifier) else { return nil }
        return picture(data, type: UTType(identifier), time: ClockTime.string(from: .now), source: .files)
    }
}

// MARK: - Item provider
@MainActor
private extension NSItemProvider {

    func fileURL() async -> URL? {
        await withCheckedContinuation { continuation in
            _ = loadObject(ofClass: URL.self) { url, _ in continuation.resume(returning: url) }
        }
    }

    func data(of identifier: String) async -> Data? {
        await withCheckedContinuation { continuation in
            loadDataRepresentation(forTypeIdentifier: identifier) { data, _ in continuation.resume(returning: data) }
        }
    }
}

/// What a paste into the capture row can attach: files copied in the Finder, or a picture.
enum CapturePaste {

    case files([URL])
    case picture(Data, UTType)

    /// What `pasteboard` holds to attach; nil when it holds text, which a paste writes.
    @MainActor
    init?(_ pasteboard: NSPasteboard) {
        let urls = pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])
        if let urls = urls as? [URL], !urls.isEmpty {
            self = .files(urls)
            return
        }
        guard pasteboard.string(forType: .string) == nil else { return nil }
        for type in [UTType.png, .jpeg, .heic, .tiff] {
            if let data = pasteboard.data(forType: NSPasteboard.PasteboardType(type.identifier)) {
                self = .picture(data, type)
                return
            }
        }
        return nil
    }
}
