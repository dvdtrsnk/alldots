import CoreKit
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// A file the person picked to capture, read into the form the shared ViewModel takes: its name, its media type and
/// its bytes as Base64 text.
struct CaptureFile: Equatable, Sendable {

    // MARK: - Properties
    let filename: String
    let mimeType: String
    let base64: String

    // MARK: - Types
    /// The files an Inbox item takes, and pictures of any type, which are attached as JPEG when the server keeps none
    /// like them.
    static var acceptedTypes: [UTType] {
        InboxCaptureAttachment.acceptedMimeTypes.compactMap { UTType(mimeType: $0) } + [.image]
    }

    // MARK: - Methods
    /// Reads the file at `url`, which may be outside the app's sandbox and then needs its security scope.
    static func read(_ url: URL) throws -> CaptureFile {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let data = try Data(contentsOf: url)
        let type = UTType(filenameExtension: url.pathExtension)
        if let type, type.conforms(to: .image) {
            return try photo(data, type: type, named: url.deletingPathExtension().lastPathComponent)
        }
        return CaptureFile(
            filename: url.lastPathComponent,
            mimeType: type?.preferredMIMEType ?? "application/octet-stream",
            base64: data.base64EncodedString()
        )
    }

    /// A picture's bytes under `name`. One of a type the server does not keep, as the HEIC of a photo taken here,
    /// or of an unknown type, becomes a JPEG; it throws when that picture cannot be read.
    static func photo(_ data: Data, type: UTType?, named name: String) throws -> CaptureFile {
        if let type, let mimeType = type.preferredMIMEType,
           InboxCaptureAttachment.acceptedMimeTypes.contains(mimeType) {
            let suffix = type.preferredFilenameExtension.map { ".\($0)" } ?? ""
            return CaptureFile(filename: name + suffix, mimeType: mimeType, base64: data.base64EncodedString())
        }
        guard let jpeg = jpeg(of: data) else { throw CocoaError(.fileReadCorruptFile) }
        return CaptureFile(filename: name + ".jpeg", mimeType: "image/jpeg", base64: jpeg.base64EncodedString())
    }

    /// The picture in `data` as a JPEG with its orientation; nil when it cannot be read.
    private static func jpeg(of data: Data) -> Data? {
        let jpeg = NSMutableData()
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0,
              let writer = CGImageDestinationCreateWithData(jpeg, UTType.jpeg.identifier as CFString, 1, nil)
        else { return nil }
        let quality = [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary
        CGImageDestinationAddImageFromSource(writer, source, CGImageSourceGetPrimaryImageIndex(source), quality)
        return CGImageDestinationFinalize(writer) ? jpeg as Data : nil
    }
}
