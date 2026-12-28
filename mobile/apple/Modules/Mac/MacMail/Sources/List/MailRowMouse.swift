import AppKit
import CoreKit
import MacKit
import SwiftUI
import UniformTypeIdentifiers

/// The mouse of a row, the way a Mac list has it: the row reacts as the button goes down, with the modifier keys of the
/// click; a second click opens; dragging one of several selected rows takes them all along. SwiftUI's gestures report a
/// click only as the button goes up, and a view that can be dragged gives them none at all.
struct MailRowMouse: NSViewRepresentable {

    // MARK: - Dependencies
    /// Whether the row is one of several selected ones.
    let isInSelection: Bool
    /// What the pointer says of the row when it rests on it.
    let tooltip: String
    let onClick: (NSEvent.ModifierFlags) -> Void
    let onDoubleClick: () -> Void
    /// The threads a drag that starts on the row takes along.
    let dragged: () -> [SempTarget]

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> MailRowMouseView { MailRowMouseView() }

    func updateNSView(_ view: MailRowMouseView, context: Context) {
        view.mouse = self
        view.toolTip = tooltip
    }
}

final class MailRowMouseView: NSView {

    // MARK: - Properties
    var mouse: MailRowMouse?
    private var start: NSPoint?
    /// A click on one of several selected rows selects it alone only if no drag comes of it.
    private var selectsOnRelease = false

    // MARK: - NSView
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        // Typing in the search ends when the person turns to the list, so that the keys act on it.
        window?.makeFirstResponder(nil)
        start = event.locationInWindow
        selectsOnRelease = false
        guard let mouse else { return }
        let modifiers = event.modifierFlags.intersection([.command, .shift])
        if event.clickCount == 2 && modifiers.isEmpty {
            mouse.onDoubleClick()
        } else if mouse.isInSelection && modifiers.isEmpty {
            selectsOnRelease = true
        } else {
            mouse.onClick(modifiers)
        }
    }

    override func mouseUp(with event: NSEvent) {
        if selectsOnRelease { mouse?.onClick([]) }
        start = nil
        selectsOnRelease = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard let start, let mouse else { return }
        let point = event.locationInWindow
        guard hypot(point.x - start.x, point.y - start.y) > 4 else { return }
        self.start = nil
        selectsOnRelease = false
        let items = mouse.dragged().enumerated().compactMap { index, target in item(target, index: index, at: point) }
        guard !items.isEmpty else { return }
        beginDraggingSession(with: items, event: event, source: self)
    }

    // MARK: - Dragging
    private func item(_ target: SempTarget, index: Int, at point: NSPoint) -> NSDraggingItem? {
        guard let data = try? JSONEncoder().encode(MacSempDrag(target: target)) else { return nil }
        let content = NSPasteboardItem()
        content.setData(data, forType: NSPasteboard.PasteboardType(UTType.sempTarget.identifier))
        content.setString(target.title, forType: .string)
        let item = NSDraggingItem(pasteboardWriter: content)
        let image = ImageRenderer(content: MailDragPreview(title: target.title)).nsImage ?? NSImage()
        let place = convert(point, from: nil)
        let offset = CGFloat(min(index, 3)) * 5
        item.setDraggingFrame(
            NSRect(origin: NSPoint(x: place.x + 8 + offset, y: place.y - offset), size: image.size), contents: image
        )
        return item
    }
}

// MARK: - NSDraggingSource
extension MailRowMouseView: NSDraggingSource {

    func draggingSession(
        _ session: NSDraggingSession,
        sourceOperationMaskFor context: NSDraggingContext
    ) -> NSDragOperation {
        [.copy, .move, .generic]
    }
}

/// The conversation under the pointer while it is dragged.
private struct MailDragPreview: View {

    let title: String

    var body: some View {
        Label { Text(verbatim: title).lineLimit(1) } icon: { Image(systemName: "envelope.fill") }
            .font(MacTypography.bodyStrong)
            .foregroundStyle(.white)
            .padding(.horizontal, 10)
            .frame(maxWidth: 240)
            .frame(height: 28)
            .background(Color(white: 0.25), in: .capsule)
    }
}
