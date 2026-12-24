import AppKit
import CoreKit
import UniformTypeIdentifiers

/// Why something the person gave is not attached.
enum MailFileProblem: Error, Equatable {

    /// It could not be read, a folder included.
    case unreadable
    /// It would not fit into what the server takes, so it was not read at all.
    case tooLarge
}

/// What was read of the files a person gave.
struct MailReadFiles: Equatable, Sendable {

    var files: [MailComposeFile] = []
    /// Why some of them are missing.
    var problem: MailFileProblem?
}

/// Reads the files a person drops, pastes or picks, away from the main thread.
enum MailFileReader {

    /// Reads `source`. The files together may have `limit` bytes; the size of each is looked at before it is read, and
    /// one that does not fit beside those before it is left out.
    @concurrent
    static func read(
        _ source: MailFileSource,
        limit: Int = MailComposeFile.maximumTotalByteSize
    ) async -> MailReadFiles {
        switch source {
        case .files(let urls): files(at: urls, limit: limit)
        case .picture(let data, let isPNG): picture(data, isPNG: isPNG, limit: limit)
        case .unreadable: MailReadFiles(problem: .unreadable)
        }
    }

    // MARK: - Private
    private static func files(at urls: [URL], limit: Int) -> MailReadFiles {
        var read = MailReadFiles()
        var room = limit
        for url in urls {
            do throws(MailFileProblem) {
                let file = try file(at: url, room: room)
                room -= file.content.count
                read.files.append(file)
            } catch {
                // That a file is too large says more than that another one could not be read.
                if read.problem != .tooLarge { read.problem = error }
            }
        }
        return read
    }

    private static func file(at url: URL, room: Int) throws(MailFileProblem) -> MailComposeFile {
        guard url.isFileURL else { throw .unreadable }
        let isScoped = url.startAccessingSecurityScopedResource()
        defer { if isScoped { url.stopAccessingSecurityScopedResource() } }
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .fileSizeKey, .contentTypeKey]
        // A link has a size and a type of its own.
        guard let values = try? url.resolvingSymlinksInPath().resourceValues(forKeys: keys),
              values.isRegularFile == true, let size = values.fileSize else { throw .unreadable }
        guard size <= room else { throw .tooLarge }
        guard let content = try? Data(contentsOf: url) else { throw .unreadable }
        let type = values.contentType?.preferredMIMEType ?? "application/octet-stream"
        return MailComposeFile(filename: url.lastPathComponent, mimeType: type, content: content)
    }

    private static func picture(_ data: Data, isPNG: Bool, limit: Int) -> MailReadFiles {
        let png = isPNG ? data : NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:])
        guard let png else { return MailReadFiles(problem: .unreadable) }
        guard png.count <= limit else { return MailReadFiles(problem: .tooLarge) }
        let filename = mailText("mail.compose.picture") + ".png"
        return MailReadFiles(files: [MailComposeFile(filename: filename, mimeType: "image/png", content: png)])
    }
}
