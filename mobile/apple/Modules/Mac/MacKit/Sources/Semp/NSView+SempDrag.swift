import AppKit
import CoreKit
import SwiftUI
import UniformTypeIdentifiers

// MARK: - Drag
extension NSView {

    /// Turns the drag the pointer is in, `event`, into one of the whole app that carries `target`, for a view that
    /// moves its own things under the pointer until it leaves the view: from there on the thing is on its way to Semp.
    public func beginSempDrag(_ target: SempTarget, event: NSEvent) {
        guard let data = try? JSONEncoder().encode(MacSempDrag(target: target)) else { return }
        let content = NSPasteboardItem()
        content.setData(data, forType: NSPasteboard.PasteboardType(UTType.sempTarget.identifier))
        content.setString(target.title, forType: .string)
        let item = NSDraggingItem(pasteboardWriter: content)
        let image = ImageRenderer(content: SempDragLabel(title: target.title)).nsImage ?? NSImage()
        let place = convert(event.locationInWindow, from: nil)
        item.setDraggingFrame(
            NSRect(origin: NSPoint(x: place.x + 8, y: place.y - 12), size: image.size), contents: image
        )
        beginDraggingSession(with: [item], event: event, source: SempDragSource.shared)
    }
}

@MainActor
private final class SempDragSource: NSObject, NSDraggingSource {

    static let shared = SempDragSource()

    func draggingSession(
        _ session: NSDraggingSession,
        sourceOperationMaskFor context: NSDraggingContext
    ) -> NSDragOperation {
        [.copy, .move, .generic]
    }
}

/// What hangs on the pointer: the name of the thing.
private struct SempDragLabel: View {

    let title: String

    var body: some View {
        Text(verbatim: title)
            .font(MacTypography.bodyStrong)
            .lineLimit(1)
            .padding(.horizontal, 9)
            .frame(height: 26)
            .frame(maxWidth: 260, alignment: .leading)
            .background(MacColors.floating, in: .rect(cornerRadius: MacMetrics.Radius.small))
            .overlay {
                RoundedRectangle(cornerRadius: MacMetrics.Radius.small).strokeBorder(Color.primary.opacity(0.15))
            }
    }
}
