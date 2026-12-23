import AppKit
import SwiftUI

/// Sees ⌘V before the text field, which would paste the name of a copied file.
struct CapturePasteReader: NSViewRepresentable {

    let isEnabled: Bool
    let onPaste: @MainActor (CapturePaste) -> Void

    func makeNSView(context: Context) -> CapturePasteView { CapturePasteView() }

    func updateNSView(_ view: CapturePasteView, context: Context) { view.onPaste = isEnabled ? onPaste : nil }
}

final class CapturePasteView: NSView {

    // MARK: - Properties
    var onPaste: (@MainActor (CapturePaste) -> Void)?

    // MARK: - NSView
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let flags = event.modifierFlags.intersection([.command, .shift, .option, .control])
        guard let onPaste, flags == .command, event.charactersIgnoringModifiers == "v",
              let paste = CapturePaste(.general) else { return super.performKeyEquivalent(with: event) }
        onPaste(paste)
        return true
    }
}
