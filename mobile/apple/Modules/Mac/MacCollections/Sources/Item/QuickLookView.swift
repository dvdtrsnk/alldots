import QuickLookUI
import SwiftUI

/// The system's preview of a file inside the page.
struct QuickLookView: NSViewRepresentable {

    let url: URL

    func makeNSView(context: Context) -> QLPreviewView { Self.make(url) }

    static func make(_ url: URL) -> QLPreviewView {
        let view = QLPreviewView(frame: .zero, style: .compact) ?? QLPreviewView()
        view.shouldCloseWithWindow = false
        view.autostarts = false
        view.previewItem = url as NSURL
        return view
    }

    func updateNSView(_ view: QLPreviewView, context: Context) {
        if (view.previewItem as? NSURL) != url as NSURL { view.previewItem = url as NSURL }
    }

    static func dismantleNSView(_ view: QLPreviewView, coordinator: ()) { end(view) }

    /// Quick Look ends the app when a preview is closed after it left its window, which has stopped it already. SwiftUI
    /// may let go of the view that late, as when a share menu still holds the page.
    static func end(_ view: QLPreviewView) {
        if view.window != nil { view.close() }
    }
}
