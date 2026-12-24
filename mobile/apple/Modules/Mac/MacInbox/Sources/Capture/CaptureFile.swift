import AppKit
import CoreKit
import Foundation
import ImageIO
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

    /// The size of the file itself, whose every three bytes are four characters of the text.
    var byteSize: Int { base64.utf8.count / 4 * 3 - base64.utf8.suffix(2).count { $0 == UInt8(ascii: "=") } }

    // MARK: - Types
    /// The files an Inbox item takes, and pictures of any type, which are attached as one the server keeps.
    static let acceptedTypes: [UTType] = InboxCaptureAttachment.acceptedMimeTypes
        .compactMap { UTType(mimeType: $0) } + [.image]

    // MARK: - Reading
    /// Reads the file at `url`, which may be outside the app's sandbox and then needs its security scope, away from
    /// the main thread.
    @concurrent
    static func read(_ url: URL) async throws(CaptureFileProblem) -> CaptureFile {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let type = UTType(filenameExtension: url.pathExtension)
        if type?.conforms(to: .image) == true {
            guard let data = try? Data(contentsOf: url) else { throw .unreadable }
            return try picture(data, named: url.deletingPathExtension().lastPathComponent, source: .files)
        }
        guard let mimeType = type?.preferredMIMEType, InboxCaptureAttachment.acceptedMimeTypes.contains(mimeType)
        else { throw .unsupported }
        guard let data = try? Data(contentsOf: url) else { throw .unreadable }
        return CaptureFile(
            filename: url.lastPathComponent,
            mimeType: mimeType,
            base64: data.base64EncodedString(),
            source: .files
        )
    }

    /// The picture `data` holds, converted away from the main thread.
    @concurrent
    static func read(
        _ data: Data,
        named name: String,
        source: InboxCaptureSource
    ) async throws(CaptureFileProblem) -> CaptureFile {
        try picture(data, named: name, source: source)
    }

    /// The picture `data` holds, under `name`. The server keeps PNG and JPEG; a photo of the iPhone (HEIC) becomes a
    /// JPEG and any other picture a PNG. What `data` is, its bytes say.
    static func picture(
        _ data: Data,
        named name: String,
        source: InboxCaptureSource
    ) throws(CaptureFileProblem) -> CaptureFile {
        let type = CGImageSourceCreateWithData(data as CFData, nil)
            .flatMap(CGImageSourceGetType)
            .flatMap { UTType($0 as String) }
        guard let type else { throw .unreadable }
        let isPhoto = type.conforms(to: .jpeg) || type.conforms(to: .heic)
        var kept = data
        if type != .png, type != .jpeg {
            let converted = NSBitmapImageRep(data: data)?.representation(
                using: isPhoto ? .jpeg : .png,
                properties: isPhoto ? [.compressionFactor: 0.9] : [:]
            )
            guard let converted else { throw .unreadable }
            kept = converted
        }
        return CaptureFile(
            filename: "\(name).\(isPhoto ? "jpg" : "png")",
            mimeType: isPhoto ? "image/jpeg" : "image/png",
            base64: kept.base64EncodedString(),
            source: source
        )
    }

    /// The name of a picture without a file, for the moment it is attached: `Photo 18:02`.
    static var pictureName: String {
        inboxText("inbox.capture.photoName", ClockTime.string(from: .now))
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
        return try await read(data, named: pictureName, source: .files)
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
    case picture(Data)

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
                self = .picture(data)
                return
            }
        }
        return nil
    }
}
