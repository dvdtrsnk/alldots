import CoreKit
import Foundation

/// A downloaded file written to the temporary directory under its own name, for Quick Look and for another app.
public enum TemporaryFile {

    /// Each file has a folder of its own, so two of one name never share a file; nil when it cannot be written.
    public static func write(_ preview: PreviewView) -> URL? {
        guard let data = preview.base64.flatMap({ Data(base64Encoded: $0) }) else { return nil }
        return write(data, named: preview.filename ?? preview.blobId)
    }

    public static func write(_ data: Data, named name: String) -> URL? {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let url = folder.appendingPathComponent(name.replacingOccurrences(of: "/", with: "-"))
        guard (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)) != nil,
            (try? data.write(to: url, options: .atomic)) != nil
        else {
            try? FileManager.default.removeItem(at: folder)
            return nil
        }
        return url
    }

    /// Removes the folder `write` made for `url`.
    public static func remove(_ url: URL) {
        try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
    }
}
