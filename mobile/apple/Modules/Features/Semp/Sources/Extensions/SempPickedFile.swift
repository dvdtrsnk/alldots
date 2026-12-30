import Foundation
import ImageIO
import UniformTypeIdentifiers

/// A file the person picked, ready to be attached: a HEIC photo is turned into a JPEG, which every reader takes.
struct SempPickedFile: Equatable, Sendable {

    let name: String
    let mimeType: String
    let data: Data

    static let jpegType = "image/jpeg"

    /// One byte past what a chat takes: a larger file is read no further and still refused as too large.
    static let readLimit = 100 * 1024 * 1024 + 1

    /// Reads a file picked in the system's file picker, whose access is granted for the read only.
    static func read(_ url: URL) throws -> SempPickedFile {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let data = try handle.read(upToCount: readLimit) ?? Data()
        let type = UTType(filenameExtension: url.pathExtension)
        return converting(data, type: type, name: url.lastPathComponent)
    }

    /// The file for `data` of `type`; a HEIC or HEIF image that can be read becomes a JPEG under the same name.
    static func converting(_ data: Data, type: UTType?, name: String) -> SempPickedFile {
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
