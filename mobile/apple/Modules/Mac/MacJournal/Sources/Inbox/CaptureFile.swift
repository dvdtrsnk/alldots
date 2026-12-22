import AppKit
import CoreKit
import Foundation
import UniformTypeIdentifiers

/// Why a file cannot be attached to an Inbox item.
enum CaptureFileProblem: Error, Equatable {

    case unreadable
    /// The server keeps no files of this type. It would refuse the whole capture, which would then wait on the device
    /// for good.
    case unsupported
}

/// A file the person picked, dropped or pasted, read into the form the shared ViewModel takes: its name, its media type
/// and its bytes as Base64 text.
struct CaptureFile: Equatable, Sendable {

    // MARK: - Properties
    let filename: String
    let mimeType: String
    let base64: String
    let source: InboxCaptureSource

    // MARK: - Types
    /// The pictures the server keeps as they are; any other one is attached as a PNG.
    private static let keptPictures: [UTType] = [.png, .jpeg, .heic]
    /// What the server keeps (`fileTypeDetection.ts`).
    static let acceptedTypes: [UTType] = [.pdf, .image, .audio] + ["docx", "xlsx"].compactMap {
        UTType(filenameExtension: $0)
    }

    // MARK: - Reading
    /// Reads the file at `url`, which may be outside the app's sandbox and then needs its security scope, away from
    /// the main thread.
    @concurrent
    static func read(_ url: URL) async throws(CaptureFileProblem) -> CaptureFile {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let type = UTType(filenameExtension: url.pathExtension), acceptedTypes.contains(where: type.conforms)
        else { throw .unsupported }
        guard let data = try? Data(contentsOf: url) else { throw .unreadable }
        if type.conforms(to: .image) {
            return try picture(data, type: type, named: url.deletingPathExtension().lastPathComponent, source: .files)
        }
        return CaptureFile(
            filename: url.lastPathComponent,
            mimeType: type.preferredMIMEType ?? "application/octet-stream",
            base64: data.base64EncodedString(),
            source: .files
        )
    }

    /// A picture's bytes under `name`, as the type its data has says.
    static func picture(
        _ data: Data,
        type: UTType,
        named name: String,
        source: InboxCaptureSource
    ) throws(CaptureFileProblem) -> CaptureFile {
        guard let kept = keptPictures.first(where: type.conforms) else {
            guard let png = NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:]) else {
                throw .unreadable
            }
            return try picture(png, type: .png, named: name, source: source)
        }
        return CaptureFile(
            filename: "\(name).\(kept.preferredFilenameExtension ?? "")",
            mimeType: kept.preferredMIMEType ?? "",
            base64: data.base64EncodedString(),
            source: source
        )
    }

    /// The name of a picture without a file, for the moment it is attached: `Fotka 18:02`.
    static var pictureName: String {
        String(format: String(localized: "journal.capture.photoName", bundle: .module), ClockTime.string(from: .now))
    }
}

// MARK: - Drag and drop
extension CaptureFile {

    /// What a drop has to hold to be looked at.
    static let droppedTypes: [UTType] = [.fileURL, .image]

    /// The file of a dropped item: one from the Finder, or a picture dragged from a page.
    @MainActor
    static func read(_ provider: NSItemProvider) async throws(CaptureFileProblem) -> CaptureFile {
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            guard let url = await provider.fileURL() else { throw .unreadable }
            return try await read(url)
        }
        let type = provider.registeredTypeIdentifiers.compactMap { UTType($0) }.first { $0.conforms(to: .image) }
        guard let type, let data = await provider.data(of: type.identifier) else { throw .unreadable }
        return try picture(data, type: type, named: pictureName, source: .files)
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

    // MARK: - Init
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
