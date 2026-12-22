import AppKit
import CoreKit
import UniformTypeIdentifiers

/// Reads the files a person drops, pastes or picks.
@MainActor
enum MailFileReader {

    // MARK: - Files
    /// The files at `urls`, without folders and what cannot be read.
    static func files(at urls: [URL]) -> [MailComposeFile] {
        urls.filter(\.isFileURL).compactMap { url in
            let isScoped = url.startAccessingSecurityScopedResource()
            defer { if isScoped { url.stopAccessingSecurityScopedResource() } }
            let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .contentTypeKey])
            guard values?.isDirectory != true, let content = try? Data(contentsOf: url) else { return nil }
            let type = values?.contentType?.preferredMIMEType ?? "application/octet-stream"
            return MailComposeFile(filename: url.lastPathComponent, mimeType: type, content: content)
        }
    }

    // MARK: - Pasteboard
    static func hasFiles(_ pasteboard: NSPasteboard) -> Bool {
        !fileURLs(pasteboard).isEmpty || holdsOnlyAnImage(pasteboard)
    }

    /// The files on `pasteboard`, or the picture on it, such as a screenshot, as a file of its own.
    static func files(in pasteboard: NSPasteboard) -> [MailComposeFile] {
        let urls = fileURLs(pasteboard)
        if !urls.isEmpty { return files(at: urls) }
        guard holdsOnlyAnImage(pasteboard), let png = png(pasteboard) else { return [] }
        let filename = mailText("mail.compose.picture") + ".png"
        return [MailComposeFile(filename: filename, mimeType: "image/png", content: png)]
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
