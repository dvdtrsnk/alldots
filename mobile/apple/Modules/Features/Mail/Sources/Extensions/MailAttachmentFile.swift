import Foundation

/// The file the system's preview reads an attachment from, in a folder of its own that goes with it.
enum MailAttachmentFile {

    /// `nil` when the file cannot be written.
    static func write(_ data: Data, named name: String) -> URL? {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("mail-preview-" + UUID().uuidString, isDirectory: true)
        let url = folder.appendingPathComponent(name.replacingOccurrences(of: "/", with: "-"))
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try data.write(to: url, options: [.atomic, .completeFileProtection])
        } catch {
            try? FileManager.default.removeItem(at: folder)
            return nil
        }
        return url
    }

    static func remove(_ url: URL) {
        try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
    }
}
