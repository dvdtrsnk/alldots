import SwiftUI
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// Hands a `.shortcut` file to the Shortcuts app, which asks the person to add it.
@MainActor
enum ShortcutImporter {

    static func open(_ url: URL) {
        #if os(iOS)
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
        #else
        NSWorkspace.shared.open(url)
        #endif
    }
}
