import SwiftUI

/// Hands a `.shortcut` file to the Shortcuts app, which asks the person to add it. On iOS, when the system will not
/// open the file itself, the share sheet offers Shortcuts instead. SwiftUI can open a URL but cannot present a share
/// sheet from the answer of a failed open (`ShareLink` needs a tap), so that sheet is a UIKit view controller, reached
/// through `import SwiftUI` and wrapped in `#if os(iOS)`.
@MainActor
public enum ShortcutImporter {

    /// Copies the shortcut file `source` into a temporary folder named `folder` under the name `name`, as Shortcuts
    /// names an imported shortcut after its file. Nil when the copy failed.
    public nonisolated static func stage(_ source: URL, as name: String, in folder: String) -> URL? {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(folder, isDirectory: true)
        let target = directory.appendingPathComponent(name).appendingPathExtension(source.pathExtension)
        do {
            try? FileManager.default.removeItem(at: directory)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try FileManager.default.copyItem(at: source, to: target)
            return target
        } catch {
            return nil
        }
    }

    public static func open(_ url: URL, using openURL: OpenURLAction) {
        openURL(url) { opened in
            #if os(iOS)
            if !opened { share(url) }
            #endif
        }
    }

    #if os(iOS)
    private static func share(_ url: URL) {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let window = scenes.first { $0.activationState == .foregroundActive }?.keyWindow
        guard var top = window?.rootViewController else { return }
        while let presented = top.presentedViewController { top = presented }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = top.view
        sheet.popoverPresentationController?.sourceRect = CGRect(
            x: top.view.bounds.midX,
            y: top.view.bounds.maxY - 80,
            width: 1,
            height: 1
        )
        top.present(sheet, animated: true)
    }
    #endif
}
