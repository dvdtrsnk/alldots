import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// Takes files dropped on the capture field before the text in it does, which would write their paths. Clicks go
/// through.
struct CaptureDropCatcher: NSViewRepresentable {

    @Binding var isTargeted: Bool
    let onDrop: @MainActor (CapturePaste) -> Void

    func makeNSView(context: Context) -> CaptureDropView {
        let view = CaptureDropView()
        view.registerForDraggedTypes([.fileURL, .png, .tiff])
        return view
    }

    func updateNSView(_ view: CaptureDropView, context: Context) {
        view.onTarget = { isTargeted = $0 }
        view.onDrop = onDrop
    }
}

final class CaptureDropView: NSView {

    // MARK: - Properties
    var onTarget: @MainActor (Bool) -> Void = { _ in }
    var onDrop: @MainActor (CapturePaste) -> Void = { _ in }

    // MARK: - NSView
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation {
        guard CapturePaste(sender.draggingPasteboard) != nil else { return [] }
        onTarget(true)
        return .copy
    }

    override func draggingExited(_ sender: (any NSDraggingInfo)?) { onTarget(false) }

    override func draggingEnded(_ sender: any NSDraggingInfo) { onTarget(false) }

    override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
        guard let dropped = CapturePaste(sender.draggingPasteboard) else { return false }
        onDrop(dropped)
        return true
    }
}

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
