import AccountFeature
import Foundation

/// The signed Apple Shortcuts of App blocking bundled with the app. Shortcuts takes only files Apple signed and a
/// changed byte breaks the signature, so the file is copied as it is, under the name Shortcuts shows after the import.
enum AppBlockingShortcutFile {

    private static let fileExtension = "shortcut"

    /// The URL of a copy of the shortcut of `kind` named after what it does; nil when the bundle holds none or the copy
    /// cannot be made.
    static func staged(_ kind: AppBlockingShortcutKind, bundle: Bundle = .main) -> URL? {
        let resource = kind.resource
        guard let source = bundle.url(forResource: resource, withExtension: fileExtension) else { return nil }
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("app-blocking-shortcuts", isDirectory: true)
            .appendingPathComponent(resource, isDirectory: true)
        let target = folder.appendingPathComponent(kind.name).appendingPathExtension(fileExtension)
        do {
            try? FileManager.default.removeItem(at: folder)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try FileManager.default.copyItem(at: source, to: target)
            return target
        } catch {
            return nil
        }
    }
}

// MARK: - Kind
extension AppBlockingShortcutKind {

    /// The name of the bundled file.
    fileprivate var resource: String {
        switch self {
        case .automatic: "AppBlockingAutomatic"
        case .manual: "AppBlockingManual"
        }
    }

    /// What Shortcuts calls the shortcut after the import.
    fileprivate var name: String {
        switch self {
        case .automatic: String(localized: "appBlocking.shortcut.name.automatic")
        case .manual: String(localized: "appBlocking.shortcut.name.manual")
        }
    }
}
