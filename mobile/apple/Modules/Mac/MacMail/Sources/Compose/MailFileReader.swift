import AppKit
import CoreKit
import UniformTypeIdentifiers

/// What was read of the files a person gave.
struct MailReadFiles: Equatable {

    let files: [MailComposeFile]
    /// Whether some of them could not be read, a folder included.
    var missesFile = false
}

/// Reads the files a person drops, pastes or picks.
@MainActor
enum MailFileReader {

    // MARK: - Files
    static func files(at urls: [URL]) -> MailReadFiles {
        let files = urls.filter(\.isFileURL).compactMap { (url: URL) -> MailComposeFile? in
            let isScoped = url.startAccessingSecurityScopedResource()
            defer { if isScoped { url.stopAccessingSecurityScopedResource() } }
            let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .contentTypeKey])
            guard values?.isDirectory != true, let content = try? Data(contentsOf: url) else { return nil }
            let type = values?.contentType?.preferredMIMEType ?? "application/octet-stream"
            return MailComposeFile(filename: url.lastPathComponent, mimeType: type, content: content)
        }
        return MailReadFiles(files: files, missesFile: files.count < urls.count)
    }

    // MARK: - Pasteboard
    static func hasFiles(_ pasteboard: NSPasteboard) -> Bool {
        !fileURLs(pasteboard).isEmpty || holdsOnlyAnImage(pasteboard)
    }

    /// The files on `pasteboard`, or the picture on it, such as a screenshot, as a file of its own; nil when it
    /// holds neither.
    static func files(in pasteboard: NSPasteboard) -> MailReadFiles? {
        let urls = fileURLs(pasteboard)
        if !urls.isEmpty { return files(at: urls) }
        guard holdsOnlyAnImage(pasteboard) else { return nil }
        guard let png = png(pasteboard) else { return MailReadFiles(files: [], missesFile: true) }
        let filename = mailText("mail.compose.picture") + ".png"
        return MailReadFiles(files: [MailComposeFile(filename: filename, mimeType: "image/png", content: png)])
    }

    private static func fileURLs(_ pasteboard: NSPasteboard) -> [URL] {
        let options: [NSPasteboard.ReadingOptionKey: Any] = [.urlReadingFileURLsOnly: true]
        return pasteboard.readObjects(forClasses: [NSURL.self], options: options) as? [URL] ?? []
    }

    private static func holdsOnlyAnImage(_ pasteboard: NSPasteboard) -> Bool {
        pasteboard.availableType(from: [.png, .tiff]) != nil && pasteboard.availableType(from: [.string]) == nil
    }

    private static func png(_ pasteboard: NSPasteboard) -> Data? {
        if let png = pasteboard.data(forType: .png) { return png }
        let picture = pasteboard.data(forType: .tiff).flatMap(NSBitmapImageRep.init)
        return picture?.representation(using: .png, properties: [:])
    }
}
