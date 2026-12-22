import AppKit
import SwiftUI

/// Tells `creation` whether its panel holds something the person typed: they wrote in it, and a field in it is not
/// empty now. It lies under the content of the panel, whose fields it finds by their place in the window.
struct MacDraftProbe: NSViewRepresentable {

    // MARK: - Dependencies
    let creation: MacCreateNavigation

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> ProbeView { ProbeView() }

    func updateNSView(_ view: ProbeView, context: Context) {
        creation.hasDraft = { [weak view] in view?.hasDraft ?? false }
    }

    final class ProbeView: NSView {

        // MARK: - Properties
        private var isWatching = false
        private var wasTyped = false
        var hasDraft: Bool { wasTyped && holdsText }

        // MARK: - NSView
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            guard window != nil, !isWatching else { return }
            isWatching = true
            for name in [NSControl.textDidChangeNotification, NSText.didChangeNotification] {
                NotificationCenter.default.addObserver(self, selector: #selector(typed), name: name, object: nil)
            }
        }

        // MARK: - Private
        @objc
        private func typed(_ change: Notification) {
            if let view = change.object as? NSView, isUnderPanel(view) { wasTyped = true }
        }

        private var holdsText: Bool {
            var views = window?.contentView.map { [$0] } ?? []
            while let view = views.popLast() {
                if Self.text(of: view)?.isEmpty == false, isUnderPanel(view) { return true }
                views += view.subviews
            }
            return false
        }

        private func isUnderPanel(_ view: NSView) -> Bool {
            guard view.window === window, !view.isHiddenOrHasHiddenAncestor else { return false }
            let center = NSPoint(x: view.bounds.midX, y: view.bounds.midY)
            return convert(bounds, to: nil).contains(view.convert(center, to: nil))
        }

        private static func text(of view: NSView) -> String? {
            switch view {
            case let field as NSTextField: field.isEditable ? field.stringValue : nil
            case let text as NSTextView: text.isEditable ? text.string : nil
            default: nil
            }
        }
    }
}
