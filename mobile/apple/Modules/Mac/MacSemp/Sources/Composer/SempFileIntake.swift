import AppKit
import CoreKit
import ImageIO
import UniformTypeIdentifiers

/// A file on its way into a message.
struct SempPickedFile: Sendable, Equatable {

    let name: String
    let mimeType: String
    let data: Data
}

/// Reads what the person picked, dropped or pasted. A HEIC photo leaves as a JPEG, which the server can show.
enum SempFileIntake {

    static let fallbackType = "application/octet-stream"

    /// One byte past what a chat takes: a larger file is read no further and still refused as too large.
    static let readLimit = 100 * 1024 * 1024 + 1

    /// The file at `url`; a folder is not a file.
    static func read(_ url: URL) throws -> SempPickedFile {
        let isScoped = url.startAccessingSecurityScopedResource()
        defer { if isScoped { url.stopAccessingSecurityScopedResource() } }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let data = try handle.read(upToCount: readLimit) ?? Data()
        let type = UTType(filenameExtension: url.pathExtension)
        return try file(data, name: url.lastPathComponent, type: type)
    }

    /// A picture that has no file: of the pasteboard, the photo library or a camera. `name` is without an extension.
    static func image(_ data: Data, name: String, type: UTType) throws -> SempPickedFile {
        // A TIFF of the pasteboard is as large as the screen; a PNG keeps all of it in a fraction.
        if type.conforms(to: .tiff) {
            return try file(convert(data, to: .png), name: "\(name).png", type: .png)
        }
        let suffix = type.preferredFilenameExtension.map { ".\($0)" } ?? ""
        return try file(data, name: name + suffix, type: type)
    }

    /// The name of a picture without one of its own, different for each moment it was taken.
    static func pictureName(at date: Date = Date()) -> String {
        "photo-" + date.formatted(.iso8601.year().month().day().time(includingFractionalSeconds: false))
            .filter { $0.isNumber || $0 == "T" }
    }

    // MARK: - Private
    private static func file(_ data: Data, name: String, type: UTType?) throws -> SempPickedFile {
        guard let type, type.conforms(to: .heic) || type.conforms(to: .heif) else {
            return SempPickedFile(name: name, mimeType: type?.preferredMIMEType ?? fallbackType, data: data)
        }
        let base = (name as NSString).deletingPathExtension
        return SempPickedFile(name: "\(base).jpg", mimeType: "image/jpeg", data: try convert(data, to: .jpeg))
    }

    private static func convert(_ data: Data, to type: UTType) throws -> Data {
        let result = NSMutableData()
        guard
            let source = CGImageSourceCreateWithData(data as CFData, nil),
            let destination = CGImageDestinationCreateWithData(result, type.identifier as CFString, 1, nil)
        else { throw CocoaError(.fileReadCorruptFile) }
        CGImageDestinationAddImageFromSource(destination, source, 0, nil)
        guard CGImageDestinationFinalize(destination) else { throw CocoaError(.fileReadCorruptFile) }
        return result as Data
    }
}

// MARK: - Pasteboard
extension SempFileIntake {

    /// Whether `pasteboard` holds files or a picture rather than text.
    static func holdsFiles(_ pasteboard: NSPasteboard) -> Bool {
        if !fileURLs(pasteboard).isEmpty { return true }
        return pasteboard.string(forType: .string) == nil && pictureType(pasteboard) != nil
    }

    /// The files of `pasteboard`, or its picture.
    static func read(_ pasteboard: NSPasteboard) throws -> [SempPickedFile] {
        let urls = fileURLs(pasteboard)
        if !urls.isEmpty { return try urls.filter { !$0.hasDirectoryPath }.map(read) }
        guard let type = pictureType(pasteboard), let data = pasteboard.data(forType: type.pasteboard) else {
            return []
        }
        return [try image(data, name: pictureName(), type: type.uniform)]
    }

    private static func fileURLs(_ pasteboard: NSPasteboard) -> [URL] {
        let options: [NSPasteboard.ReadingOptionKey: Any] = [.urlReadingFileURLsOnly: true]
        return pasteboard.readObjects(forClasses: [NSURL.self], options: options) as? [URL] ?? []
    }

    private static func pictureType(
        _ pasteboard: NSPasteboard
    ) -> (pasteboard: NSPasteboard.PasteboardType, uniform: UTType)? {
        let types = pasteboard.types ?? []
        for type in types {
            guard let uniform = UTType(type.rawValue), uniform.conforms(to: .image) || uniform.conforms(to: .pdf)
            else { continue }
            return (type, uniform)
        }
        return nil
    }
}
