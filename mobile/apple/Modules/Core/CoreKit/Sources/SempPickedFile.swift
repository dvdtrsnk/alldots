import Foundation
import ImageIO
import UniformTypeIdentifiers

/// A file the person picked, dropped or pasted, on its way into a message: a HEIC photo is turned into a JPEG, which
/// every reader takes.
public struct SempPickedFile: Equatable, Sendable {

    public let name: String
    public let mimeType: String
    public let data: Data

    public static let jpegType = "image/jpeg"

    public init(name: String, mimeType: String, data: Data) {
        self.name = name
        self.mimeType = mimeType
        self.data = data
    }

    /// Reads the file at `url`, whose access is granted for the read only; a folder is not a file. A file too large for
    /// a chat is read only so far that it is still refused as too large.
    public static func read(_ url: URL) throws -> SempPickedFile {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let data = try handle.read(upToCount: SempFileLimits.readLimit) ?? Data()
        let type = UTType(filenameExtension: url.pathExtension)
        return converting(data, type: type, name: url.lastPathComponent)
    }

    /// The file for `data` of `type`. A HEIC or HEIF photo becomes a JPEG under the same name; one that cannot be
    /// converted keeps its own bytes, name and type.
    public static func converting(_ data: Data, type: UTType?, name: String) -> SempPickedFile {
        if let type, type.conforms(to: .heic) || type.conforms(to: .heif), let jpeg = jpeg(data) {
            let base = (name as NSString).deletingPathExtension
            return SempPickedFile(name: "\(base).jpg", mimeType: jpegType, data: jpeg)
        }
        return SempPickedFile(name: name, mimeType: type?.preferredMIMEType ?? "application/octet-stream", data: data)
    }

    private static func jpeg(_ data: Data) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              CGImageSourceGetCount(source) > 0
        else { return nil }
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImageFromSource(
            destination, source, 0, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary
        )
        return CGImageDestinationFinalize(destination) ? output as Data : nil
    }
}
