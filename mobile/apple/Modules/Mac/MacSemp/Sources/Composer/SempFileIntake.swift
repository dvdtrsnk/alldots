import AppKit
import CoreKit
import ImageIO
import UniformTypeIdentifiers

/// Where a file of a message comes from: the Finder, or a picture without a file, of the pasteboard, the photo library
/// or a camera. `name` is without an extension. `unreadable` stands for one the system could not hand over.
enum SempFileSource: Sendable {

    case file(URL)
    case picture(Data, name: String, type: UTType)
    case unreadable
}

/// The files of one drop, paste or pick that could be read, in their order.
struct SempReadFiles: Equatable, Sendable {

    var files: [SempPickedFile] = []
    /// Whether at least one could not be read.
    var hasUnreadable = false
}

/// Reads what the person picked, dropped or pasted.
enum SempFileIntake {

    /// Reads and converts each of `sources` on its own, off the main actor.
    static func read(_ sources: [SempFileSource]) async -> SempReadFiles {
        let reading = Task.detached {
            var result = SempReadFiles()
            for source in sources {
                guard !Task.isCancelled else { break }
                do {
                    switch source {
                    case .file(let url): result.files.append(try SempPickedFile.read(url))
                    case .picture(let data, let name, let type):
                        result.files.append(try image(data, name: name, type: type))
                    case .unreadable: result.hasUnreadable = true
                    }
                } catch {
                    result.hasUnreadable = true
                }
            }
            return result
        }
        // A detached task is not cancelled with the one waiting for it.
        return await withTaskCancellationHandler {
            await reading.value
        } onCancel: {
            reading.cancel()
        }
    }

    /// The name of a picture without one of its own, different for each moment it was taken.
    static func pictureName(at date: Date = Date()) -> String {
        "photo-" + date.formatted(.iso8601.year().month().day().time(includingFractionalSeconds: false))
            .filter { $0.isNumber || $0 == "T" }
    }

    // MARK: - Private
    private static func image(_ data: Data, name: String, type: UTType) throws -> SempPickedFile {
        // A TIFF of the pasteboard is as large as the screen; a PNG keeps all of it in a fraction.
        if type.conforms(to: .tiff) {
            return SempPickedFile.converting(try png(data), type: .png, name: "\(name).png")
        }
        let suffix = type.preferredFilenameExtension.map { ".\($0)" } ?? ""
        return SempPickedFile.converting(data, type: type, name: name + suffix)
    }

    private static func png(_ data: Data) throws -> Data {
        let result = NSMutableData()
        guard
            let source = CGImageSourceCreateWithData(data as CFData, nil),
            let destination = CGImageDestinationCreateWithData(result, UTType.png.identifier as CFString, 1, nil)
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

    /// The files of `pasteboard`, or its picture, taken from it while it holds them; a folder is left out.
    static func sources(_ pasteboard: NSPasteboard) -> [SempFileSource] {
        let urls = fileURLs(pasteboard)
        if !urls.isEmpty { return urls.filter { !$0.hasDirectoryPath }.map(SempFileSource.file) }
        guard let type = pictureType(pasteboard) else { return [] }
        // A picture the pasteboard names and cannot hand over is one that could not be read.
        guard let data = pasteboard.data(forType: type.pasteboard) else { return [.unreadable] }
        return [.picture(data, name: pictureName(), type: type.uniform)]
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
